// Makes the elevation model fit for streets: every street level from side to
// side, hills and cliffs in place but without bumps or saw teeth. Works on a
// square of heights, row by row, with a margin that comes out unreliable.

/** Lower than this, in meters, is water: the sea and Mälaren, which stands a little higher. */
const WATER_BELOW = 1.2;
const MALAREN = 1;
/** Slussen's locks and the rapids on both sides of Helgeandsholmen are between them. */
const levelOf = (height: number): number => (height > 0.7 ? MALAREN : 0);
/** Land beside water stands at least this far above it, and rises at most this many meters a sample from there. */
const BANK = 0.8;
const CLIFF = 10;
/** Land within this many samples from water counts as beside it. */
const BESIDE = 4;
/** Boats, jetties and banks take the height of water within this many samples; streams further up keep their own. */
const SURFACE_REACH = 8;
/** Water lower than this and within this many samples of the sea is part of it: the heights are from before some basins were dug. */
const BASIN = 4;
const BASIN_REACH = 12;
/** Fewer samples of land than this with water all around are boats and jetties. */
const ISLET = 12;
/** Water smaller than this is a hollow in the ground, filled to this height in meters. */
const POOL = 60;
const POOL_FILL = 2;
/** This many samples at the very same height are a lake. */
const LAKE = 400;
/** Samples around a square that the leveling needs to see. */
export const MARGIN = 24;
/** The same for the finer ground, in its own samples. */
export const GROUND_MARGIN = 16;

const REACH = 3;
const PASSES = 4;
const SPREAD = 2.5;
/** Neighbors that differ by more meters than about this belong to another level. */
const STEP_M = 4;

/** Evens out small bumps by averaging each height with neighbors on the same level (a bilateral filter). */
function terrace(heights: Float32Array, size: number): Float32Array {
  const offsets: number[] = [];
  const weights: number[] = [];
  for (let y = -REACH; y <= REACH; y++) {
    for (let x = -REACH; x <= REACH; x++) {
      offsets.push(y * size + x);
      weights.push(Math.exp(-(x * x + y * y) / (2 * SPREAD * SPREAD)));
    }
  }
  const count = offsets.length;
  let from = heights;
  for (let pass = 0; pass < PASSES; pass++) {
    const to = Float32Array.from(from);
    for (let row = REACH; row < size - REACH; row++) {
      for (let column = REACH; column < size - REACH; column++) {
        const i = row * size + column;
        const here = from[i]!;
        let sum = 0;
        let total = 0;
        for (let k = 0; k < count; k++) {
          const height = from[i + offsets[k]!]!;
          const apart = (height - here) / STEP_M;
          const near = 1 / (1 + apart * apart);
          const weight = weights[k]! * near * near;
          sum += height * weight;
          total += weight;
        }
        to[i] = sum / total;
      }
    }
    from = to;
  }
  return from;
}

/** Groups of neighboring samples that `same` holds for, as lists of indexes. */
function groups(size: number, belongs: (i: number) => boolean, same: (i: number, j: number) => boolean): number[][] {
  const seen = new Uint8Array(size * size);
  const found: number[][] = [];
  for (let first = 0; first < seen.length; first++) {
    if (seen[first] || !belongs(first)) continue;
    const group = [first];
    seen[first] = 1;
    for (const i of group) {
      const column = i % size;
      for (const j of [column ? i - 1 : -1, column < size - 1 ? i + 1 : -1, i - size, i + size]) {
        if (j < 0 || j >= seen.length || seen[j] || !belongs(j) || !same(i, j)) continue;
        seen[j] = 1;
        group.push(j);
      }
    }
    found.push(group);
  }
  return found;
}

/** The elevation model with boats taken out of the water, and hollows on land that would pass for water filled. */
function clearWater(raw: Float32Array, size: number): Float32Array {
  const clear = Float32Array.from(raw);
  const land = groups(size, (i) => raw[i]! >= WATER_BELOW, () => true);
  for (const group of land) if (group.length < ISLET) for (const i of group) clear[i] = 0;
  const atEdge = (i: number) => i < size || i >= size * (size - 1) || i % size === 0 || i % size === size - 1;
  for (const pool of groups(size, (i) => clear[i]! < WATER_BELOW, () => true)) {
    if (pool.length < POOL && !pool.some(atEdge)) for (const i of pool) clear[i] = POOL_FILL;
  }
  return clear;
}

/** Lakes above the sea: large areas at one height, a sample in from the shore. */
function findLakes(heights: Float32Array, size: number): number[][] {
  const level = (i: number) => {
    const height = heights[i]!;
    return height >= WATER_BELOW && heights[i - 1] === height && heights[i + 1] === height
      && heights[i - size] === height && heights[i + size] === height;
  };
  return groups(size, level, (i, j) => heights[i] === heights[j]).filter((lake) => lake.length >= LAKE);
}

/** For every sample, how many samples it is to the nearest one marked, and which that is (-1 if there is none). */
function nearest(size: number, marked: Uint8Array): { away: Float32Array; at: Int32Array } {
  const away = Float32Array.from(marked, (mark) => (mark ? 0 : 1e6));
  const at = Int32Array.from(marked, (mark, i) => (mark ? i : -1));
  for (const direction of [1, -1]) {
    // The outermost samples are in the margin, and stay as they are.
    for (let n = size + 1; n < away.length - size - 1; n++) {
      const i = direction > 0 ? n : away.length - 1 - n;
      let best = away[i]!;
      if (best === 0) continue;
      let from = i;
      const beside = i - direction;
      const above = i - size * direction;
      let length = away[beside]! + 1;
      if (length < best) [best, from] = [length, beside];
      length = away[above + direction]! + Math.SQRT2;
      if (length < best) [best, from] = [length, above + direction];
      length = away[above]! + 1;
      if (length < best) [best, from] = [length, above];
      length = away[above - direction]! + Math.SQRT2;
      if (length < best) [best, from] = [length, above - direction];
      if (from === i) continue;
      at[i] = at[from]!;
      away[i] = best;
    }
  }
  return { away, at };
}

/** How high the water stands, for every sample that is as low as water. */
function waterLevels(heights: Float32Array, size: number, low: Uint8Array): Float32Array {
  const apart = (i: number, step: number) => Math.abs((heights[i + step] ?? heights[i]!) - heights[i]!);
  const isSurface = (i: number) => heights[i]! < WATER_BELOW || Math.max(apart(i, 1), apart(i, -1), apart(i, size), apart(i, -size)) < 0.02;
  const surface = nearest(size, low.map((mark, i) => (mark && isSurface(i) ? 1 : 0)));
  const sea = nearest(size, low.map((mark, i) => (mark && heights[i]! < WATER_BELOW ? 1 : 0)));
  return heights.map((height, i) => {
    if (!low[i]) return 0;
    if (surface.away[i]! <= SURFACE_REACH) height = heights[surface.at[i]!]!;
    else for (const step of [1, size, size + 1, size - 1]) height = Math.min(height, heights[i + step] ?? height, heights[i - step] ?? height);
    if (height < WATER_BELOW) return levelOf(height);
    return height < BASIN && sea.away[i]! <= BASIN_REACH ? levelOf(heights[sea.at[i]!]!) : height;
  });
}

/** Rounds edges off, or cliffs that cross the grid at an angle become saw teeth. */
function soften(heights: Float32Array, size: number, spread: number): Float32Array {
  const reach = Math.ceil(spread * 2.5);
  const weights = Array.from({ length: reach * 2 + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * spread * spread)));
  const total = weights.reduce((a, b) => a + b);
  let from = heights;
  for (const step of [1, size]) {
    const to = Float32Array.from(from);
    for (let row = reach; row < size - reach; row++) {
      for (let column = reach; column < size - reach; column++) {
        const i = row * size + column;
        let sum = 0;
        for (let k = -reach; k <= reach; k++) sum += from[i + k * step]! * weights[k + reach]!;
        to[i] = sum / total;
      }
    }
    from = to;
  }
  return from;
}

/** Spread, in samples, of the rounding of the land, and of the last one, on the finer ground with streets. */
const SOFT = 1.3;
const SOFT_LAST = 1;

/** A square of leveled land, before the streets. */
export interface Land {
  size: number;
  /** The land, which goes on out under the water. */
  ground: Float32Array;
  /** The same with its edges still sharp, for the streets' heights. */
  levels: Float32Array;
  /** Which samples are water, and how high it stands there. */
  low: Uint8Array;
  water: Float32Array;
  /** Samples from land. */
  out: Float32Array;
  /** The nearest sample that is water; -1 if there is none. */
  shore: Int32Array;
}

/**
 * Levels a square of land. `shores` tells which samples are as low as the water, by the shorelines on the
 * map; without it the heights have to do. The land keeps its height all the way out to a steep edge.
 */
export function levelLand(raw: Float32Array, size: number, shores?: Uint8Array): Land {
  const clear = shores ? raw : clearWater(raw, size);
  const low = shores ?? Uint8Array.from(clear, (height) => (height < WATER_BELOW ? 1 : 0));
  if (!shores) for (const lake of findLakes(clear, size)) for (const i of lake) low[i] = 1;
  const water = waterLevels(clear, size, low);
  const shore = nearest(size, low);
  const land = nearest(size, low.map((mark) => 1 - mark));
  const bank = (i: number) => {
    const level = shore.at[i]! < 0 ? 0 : water[shore.at[i]!]!;
    const height = Math.max(clear[i]!, shore.away[i]! < BESIDE ? level + BANK : BANK);
    return Math.min(height, level + shore.away[i]! * CLIFF);
  };
  // The land goes on out under the water, so it isn't pulled down when it's evened out.
  const whole = clear.map((_, i) => (land.at[i]! < 0 ? 0 : bank(land.at[i]!)));
  const levels = terrace(whole, size);
  return { size, ground: soften(levels, size, SOFT), levels, low, water, out: land.away, shore: shore.at };
}

/** Land without streets, for the map from far off. */
export const withWater = ({ ground, low, water }: Land): Float32Array => ground.map((height, i) => (low[i] ? water[i]! : height));

/** A square of ground with its streets. */
export interface Ground {
  /** The land, which goes on out under the water. */
  dry: Float32Array;
  /** How high the nearest water stands. */
  level: Float32Array;
  /** How much of a sample is water, from 0 to 1. */
  wet: Float32Array;
}

/**
 * The ground as drawn close up: twice as fine as the land, since a street and the next one up the hill
 * can lie three of its samples apart. `column` and `row` are where on the land the square begins;
 * `streets`, `cut` (x, y, height) and `under`, what lies below the bridges (x, y, height, half the width),
 * are placed relative to it by `left` and `top`. `shores` tells which of these finer samples are as low
 * as the water, where that's known.
 */
export function layGround(land: Land, column: number, row: number, size: number, streets: Street[], cut: number[], under: number[], left: number, top: number, shores?: Uint8Array): Ground {
  let dry: Float32Array = new Float32Array(size * size);
  const wet = new Float32Array(size * size);
  const level = new Float32Array(size * size);
  const { ground, low, water, shore } = land;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      // Every other one lies between two of the land's samples.
      const i = (row + (r >> 1)) * land.size + column + (c >> 1);
      const right = i + (c & 1);
      const down = r & 1 ? land.size : 0;
      const at = r * size + c;
      dry[at] = (ground[i]! + ground[right]! + ground[i + down]! + ground[right + down]!) / 4;
      const lows = low[i]! + low[right]! + low[i + down]! + low[right + down]!;
      const from = low[i] ? i : low[right] ? right : low[i + down] ? i + down : low[right + down] ? right + down : Math.max(0, shore[i]!);
      level[at] = water[from]!;
      wet[at] = (shores ? shores[at] && lows : lows > 2) ? 1 : 0;
    }
  }
  const beside = [true, false].map((minor) => layStreets(dry, land, column, row, size, streets.filter((street) => street.minor === minor), left, top));
  cutGround(dry, size, cut, left, top);
  dry = soften(dry, size, SOFT_LAST);
  for (const each of beside) keepStreets(dry, each);
  // What's between the streets is rounded once more, so that walls have no teeth.
  const rounded = soften(dry, size, SOFT_LAST);
  dry = dry.map((height, i) => {
    const away = Math.min(beside[0]!.away[i]!, beside[1]!.away[i]!);
    const share = Math.min(1, Math.max(0, away - STREET_CORE));
    return height + (rounded[i]! - height) * share;
  });
  cutGround(dry, size, cut, left, top);
  clearBridges(dry, size, under, left, top);
  // The shoreline is coarser than this: a street along the quay keeps its width, with the edge right outside.
  for (let i = 0; i < wet.length; i++) {
    if (wet[i]) wet[i] = Math.min(1, Math.max(0, Math.min(beside[0]!.ashore[i]!, beside[1]!.ashore[i]!) - STREET_QUAY));
  }
  return { dry, level, wet };
}

/** The ground with its water, which lies dead flat. */
export const flood = ({ dry, level, wet }: Ground): Float32Array => dry.map((height, i) => height + (level[i]! - height) * wet[i]!);

/** A place whose ground has been worked out by itself (scripts/rebuilt.py), in samples of CLOSE_ZOOM. */
export interface Rebuilt {
  left: number;
  top: number;
  columns: number;
  rows: number;
  /** NaN outside it. */
  heights: Float32Array;
  /** West of the line between these samples (x, y, x, y) the water is Mälaren's, east of it the sea's. All zeros where the only water is a fountain. */
  sea: number[];
}
/** A fountain has its water in its own model, so the ground's lies this far below the edge. */
const BASIN_M = 0.6;
/** It takes over from the ground around it within this many samples. */
const REBUILT_FADE = 4;
/** On the coarser ground its levels reach this many samples out from their edge, so that traffic along a wall doesn't sink into it. */
const REBUILT_REACH = 2;
/** What counts as a wall, and not a street going up. */
const REBUILT_DROP_M = 2;
/** But not this near the tracks at Gamla stan, in the coarse ground's samples: they run between walls. */
const REBUILT_BED = 2.6;

/** How much of the rebuilt ground counts at each of its samples: less and less toward its edge. */
function fadeOf({ heights, columns, rows }: Rebuilt): Float32Array {
  const share = Float32Array.from(heights, (height, i) => {
    const column = i % columns;
    const edge = Math.min(column, columns - 1 - column, Math.floor(i / columns), rows - 1 - Math.floor(i / columns));
    return Number.isNaN(height) ? 0 : edge + 1;
  });
  for (const direction of [1, -1]) {
    for (let n = 0; n < share.length; n++) {
      const i = direction > 0 ? n : share.length - 1 - n;
      if (share[i]! <= 1) continue;
      share[i] = Math.min(share[i]!, share[i - direction]! + 1, share[i - columns * direction]! + 1);
    }
  }
  return share.map((away) => Math.min(1, away / REBUILT_FADE));
}
const fades = new WeakMap<Rebuilt, Float32Array>();

/** Puts the rebuilt ground in a square that begins at `left` and `top`, with `step` of its samples between two. `bed` is the tracks through it, as in layGround. */
export function putRebuilt({ dry, level }: Ground, rebuilt: Rebuilt, left: number, top: number, size: number, step: number, bed: number[] = []): void {
  const { heights, columns, rows, sea: [ax, ay, bx, by] } = rebuilt;
  const [firstColumn, firstRow] = [Math.ceil((rebuilt.left - left) / step), Math.ceil((rebuilt.top - top) / step)];
  const [lastColumn, lastRow] = [(rebuilt.left + columns - left) / step, (rebuilt.top + rows - top) / step];
  if (lastColumn <= 0 || lastRow <= 0 || firstColumn >= size || firstRow >= size) return;
  if (!fades.has(rebuilt)) fades.set(rebuilt, fadeOf(rebuilt));
  const fade = fades.get(rebuilt)!;
  const hasSea = rebuilt.sea.some(Boolean);
  const onBed = (x: number, y: number) => bed.some((at, i) => i % 3 === 0 && Math.hypot(at - x, bed[i + 1]! - y) < REBUILT_BED);
  for (let row = Math.max(0, firstRow); row < Math.min(size, lastRow); row++) {
    for (let column = Math.max(0, firstColumn); column < Math.min(size, lastColumn); column++) {
      const [x, y] = [left + column * step - rebuilt.left, top + row * step - rebuilt.top];
      const share = fade[y * columns + x]!;
      if (!share) continue;
      const own = heights[y * columns + x]!;
      const reach = step > 1 && !onBed(left / step + column, top / step + row) ? REBUILT_REACH : 0;
      let height = own;
      for (let v = Math.max(0, y - reach); v <= Math.min(rows - 1, y + reach); v++) {
        for (let u = Math.max(0, x - reach); u <= Math.min(columns - 1, x + reach); u++) {
          const there = heights[v * columns + u]!;
          if (there > height && there > own + REBUILT_DROP_M) height = there;
        }
      }
      const i = row * size + column;
      dry[i] = dry[i]! + (height - dry[i]!) * share;
      level[i] = !hasSea ? height - BASIN_M : (x - ax!) * (by! - ay!) - (y - ay!) * (bx! - ax!) > 0 ? MALAREN : 0;
    }
  }
}

/**
 * A part of the ground drawn `finer` times as fine, from `column` and `row` on: the land evenly between
 * its samples, but with the water's edge where `shores` has it.
 */
export function refine({ dry, level, wet }: Ground, from: number, column: number, row: number, size: number, finer: number, shores: Uint8Array): Ground {
  const out: Ground = { dry: new Float32Array(size * size), level: new Float32Array(size * size), wet: Float32Array.from(shores) };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const [x, y] = [column + c / finer, row + r / finer];
      out.dry[r * size + c] = sample(dry, from, x, y);
      out.level[r * size + c] = level[Math.floor(y) * from + Math.floor(x)]!;
    }
  }
  return out;
}

/** The height between samples. */
export function sample(heights: Float32Array, size: number, x: number, y: number): number {
  const [column, row] = [Math.floor(x), Math.floor(y)];
  if (column < 0 || row < 0 || column >= size - 1 || row >= size - 1) return 0;
  const i = row * size + column;
  const [s, t] = [x - column, y - row];
  return (heights[i]! * (1 - s) + heights[i + 1]! * s) * (1 - t)
    + (heights[i + size]! * (1 - s) + heights[i + size + 1]! * s) * t;
}

/** Points along a street, one sample of the finer ground apart, as x, y pairs; only those from `start` to `end` are laid. */
export interface Street {
  points: Float64Array;
  start: number;
  end: number;
  /** Makes way for the other streets: a walk or a service road. */
  minor: boolean;
  /** The height at each point, if it's known; otherwise the ground has to tell. */
  heights?: Float32Array;
}
/** Points on either side that a street's height is averaged over. */
export const STREET_REACH = 16;
const STREET_HALF = 3.2;
const STREET_FADE = 4;
/** Half a street's own width and what is needed to draw it level, in samples. */
const STREET_CORE = 1.8;
/** The water begins this many samples from the middle of a street, at the closest. */
const STREET_QUAY = 1.4;
/** Between two streets close together the wall is halfway, over half this many samples. */
const STREET_WALL = 2;
/** How sharply the ground goes from one street's height to the next one's. */
const STREET_RULE = 0.5;
/** Beside a street the ground goes up or down by at most this many meters a sample. */
const STREET_BANK = 12;

/** Streets climb at most this many meters a sample: what's steeper is the wall or rock beside them. */
const STREET_CLIMB = 0.65;

/** The height at each of a street's points, from the leveled land, without the walls it runs along; Infinity over open water and outside the land. */
function streetProfile({ levels, size, out }: Land, column: number, row: number, points: Float64Array, left: number, top: number): Float32Array {
  const inside = (value: number) => value >= 0 && value < size - 1;
  const profile = new Float32Array(points.length / 2);
  for (let p = 0; p < profile.length; p++) {
    const [x, y] = [column + (points[p * 2]! - left) / 2, row + (points[p * 2 + 1]! - top) / 2];
    profile[p] = inside(x) && inside(y) && out[Math.round(y) * size + Math.round(x)]! < 2 ? sample(levels, size, x, y) : Infinity;
  }
  for (let p = 1; p < profile.length; p++) if (profile[p] !== Infinity) profile[p] = Math.min(profile[p]!, profile[p - 1]! + STREET_CLIMB);
  for (let p = profile.length - 2; p >= 0; p--) if (profile[p] !== Infinity) profile[p] = Math.min(profile[p]!, profile[p + 1]! + STREET_CLIMB);
  return profile;
}

/** For every sample, the street nearby that lets the ground rise the least and the one that lets it sink the least: height and distance. */
interface Beside {
  ceiling: Float32Array;
  ceilingAway: Float32Array;
  floor: Float32Array;
  floorAway: Float32Array;
  /** Distance to the nearest street, and to the nearest one known to be on land and not on a bridge. */
  away: Float32Array;
  ashore: Float32Array;
}

/** How much a street's points count in its height, by how far along it they are. */
const ALONG = Float64Array.from({ length: STREET_REACH + 1 }, (_, k) => Math.exp(-(k ** 2) / 128));

/** How much a street counts by the square of the distance to it, in steps: working it out for each sample takes most of a second. */
const WEIGHT_STEPS = 256;
const WEIGHTS = Float64Array.from({ length: Math.ceil((STREET_HALF + STREET_FADE) ** 2 * WEIGHT_STEPS) + 2 }, (_, k) => Math.exp((-STREET_RULE * k) / WEIGHT_STEPS) + 1e-12);

const bankAt = (away: number) => STREET_BANK * Math.max(0, away - STREET_HALF);

/** Lays streets into the leveled ground, flat across and even along. */
function layStreets(ground: Float32Array, land: Land, column: number, row: number, size: number, streets: Street[], left: number, top: number): Beside {
  const share = new Float32Array(ground.length);
  const sums = new Float32Array(ground.length);
  const totals = new Float32Array(ground.length);
  const beside: Beside = {
    ceiling: new Float32Array(ground.length).fill(Infinity),
    ceilingAway: new Float32Array(ground.length),
    floor: new Float32Array(ground.length).fill(-Infinity),
    floorAway: new Float32Array(ground.length),
    away: new Float32Array(ground.length).fill(Infinity),
    ashore: new Float32Array(ground.length).fill(Infinity),
  };
  const { ceiling, ceilingAway, floor, floorAway, away: nearby, ashore } = beside;
  const reach = STREET_HALF + STREET_FADE;
  for (const { points, start, end, heights } of streets) {
    const profile = heights ?? streetProfile(land, column, row, points, left, top);
    const heightAt = (p: number): number => {
      if (heights) return heights[p]!;
      // Over water it's a bridge.
      if (profile[p] === Infinity) return Infinity;
      let sum = 0;
      let total = 0;
      for (let k = Math.max(0, p - STREET_REACH); k <= p + STREET_REACH && k < profile.length; k++) {
        if (profile[k] === Infinity) continue;
        const weight = ALONG[Math.abs(k - p)]!;
        sum += profile[k]! * weight;
        total += weight;
      }
      return sum / total;
    };
    // Not worked out yet.
    let next = NaN;
    for (let p = start; p < end; p++) {
      const x = points[p * 2]! - left;
      const y = points[p * 2 + 1]! - top;
      if (x < -reach || y < -reach || x > size - 1 + reach || y > size - 1 + reach) {
        next = NaN;
        continue;
      }
      const here = Number.isNaN(next) ? heightAt(p) : next;
      const last = p + 1 >= profile.length;
      next = last ? here : heightAt(p + 1);
      if (here === Infinity) continue;
      // The stretch to the next point, for the distance to the street and not to its points.
      const goesOn = !last && next !== Infinity;
      const dx = goesOn ? points[p * 2 + 2]! - left - x : 0;
      const dy = goesOn ? points[p * 2 + 3]! - top - y : 0;
      const length = dx * dx + dy * dy || 1;
      for (let row = Math.max(0, Math.ceil(y - reach)); row <= Math.min(size - 1, y + reach); row++) {
        for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(size - 1, x + reach); column++) {
          const along = Math.min(1, Math.max(0, ((column - x) * dx + (row - y) * dy) / length));
          const east = column - x - dx * along;
          const south = row - y - dy * along;
          const square = east * east + south * south;
          if (square >= reach * reach) continue;
          const away = Math.sqrt(square);
          const close = Math.min(1, 1 - (away - STREET_HALF) / STREET_FADE);
          const i = row * size + column;
          const height = goesOn ? here + (next - here) * along : here;
          // The nearest street decides: another one close by can lie far below.
          const step = Math.floor(square * WEIGHT_STEPS);
          const weight = WEIGHTS[step]! + (WEIGHTS[step + 1]! - WEIGHTS[step]!) * (square * WEIGHT_STEPS - step);
          sums[i]! += height * weight;
          totals[i]! += weight;
          share[i] = Math.max(share[i]!, close * close * (3 - 2 * close));
          if (away < nearby[i]!) nearby[i] = away;
          if (heights && away < ashore[i]!) ashore[i] = away;
          const bank = bankAt(away);
          // A meter for each sample away: of a street's many points the nearest is to count.
          if (height + bank + away < ceiling[i]! + ceilingAway[i]!) {
            ceiling[i] = height + bank;
            ceilingAway[i] = away;
          }
          if (height - bank - away > floor[i]! - floorAway[i]!) {
            floor[i] = height - bank;
            floorAway[i] = away;
          }
        }
      }
    }
  }
  for (let i = 0; i < ground.length; i++) {
    if (totals[i]) ground[i] = ground[i]! * (1 - share[i]!) + (sums[i]! / totals[i]!) * share[i]!;
  }
  return beside;
}

/**
 * Streets come out of the last rounding as flat as they were laid: a cliff begins beside a street and
 * follows it, or it would tilt the street's edge. Between two streets too close for that, there is a wall.
 */
function keepStreets(ground: Float32Array, { ceiling, ceilingAway, floor, floorAway }: Beside): void {
  for (let i = 0; i < ground.length; i++) {
    if (ceiling[i] === Infinity) continue;
    if (floor[i]! <= ceiling[i]!) {
      ground[i] = Math.min(ceiling[i]!, Math.max(floor[i]!, ground[i]!));
      continue;
    }
    const [lower, upper] = [ceiling[i]! - bankAt(ceilingAway[i]!), floor[i]! + bankAt(floorAway[i]!)];
    const share = Math.min(1, Math.max(0, 0.5 + (ceilingAway[i]! - floorAway[i]!) / STREET_WALL));
    ground[i] = lower + (upper - lower) * share;
  }
}

/** The ground is cut down this many samples on either side of a line, and slopes up from there by this many meters each. */
const CUT_HALF = 4.8;
const CUT_SLOPE = 2.5;

/** Takes away ground above a line (x, y, height): where tracks run on a bed of their own. */
function cutGround(ground: Float32Array, size: number, line: number[], left: number, top: number): void {
  const reach = CUT_HALF + 8;
  for (let i = 0; i < line.length; i += 3) {
    const [x, y, height] = [line[i]! - left, line[i + 1]! - top, line[i + 2]!];
    for (let row = Math.max(0, Math.ceil(y - reach)); row <= Math.min(size - 1, y + reach); row++) {
      for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(size - 1, x + reach); column++) {
        const away = Math.max(0, Math.hypot(column - x, row - y) - CUT_HALF);
        ground[row * size + column] = Math.min(ground[row * size + column]!, height + away * CUT_SLOPE);
      }
    }
  }
}

/** Beside a bridge the ground may rise by this many meters a sample. */
const BESIDE_BRIDGE = 6;
/** Ground this many meters above a deck isn't in its way: the bridge comes out of a hill there. */
const ABOVE_DECK = 5;
const DUG_OUT = 14;

/** Keeps the ground from coming up through the bridges. With a negative width it is dug out of the rock. */
function clearBridges(ground: Float32Array, size: number, under: number[], left: number, top: number): void {
  for (let i = 0; i < under.length; i += 4) {
    const [x, y, height, half] = [under[i]! - left, under[i + 1]! - top, under[i + 2]!, Math.abs(under[i + 3]!)];
    const most = height + (under[i + 3]! < 0 ? DUG_OUT : ABOVE_DECK);
    const reach = half + 1;
    if (x < -reach || y < -reach || x > size + reach || y > size + reach) continue;
    for (let row = Math.max(0, Math.ceil(y - reach)); row <= Math.min(size - 1, y + reach); row++) {
      for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(size - 1, x + reach); column++) {
        const away = Math.max(0, Math.hypot(column - x, row - y) - half);
        const at = row * size + column;
        if (away <= 1 && ground[at]! < most) ground[at] = Math.min(ground[at]!, height + away * BESIDE_BRIDGE);
      }
    }
  }
}

/** The closest elevation tiles fetched, with a height every 10 m. */
export const LAND_ZOOM = 12;
/** The closest ones made of them, with a height every 5 m. */
export const GROUND_ZOOM = LAND_ZOOM + 1;
/**
 * The closest ones the map draws, with a height every 2.4 m: only the water's edge and Slussen are finer in them.
 * Any finer, and Mapbox finds no ground for its landmarks, whose tiles are of this zoom level: they'd stand at the sea's.
 */
export const CLOSE_ZOOM = GROUND_ZOOM + 1;

/** Which of the workers makes a tile: always the same one for tiles made of the same land. */
export function makerOf(z: number, x: number, y: number, workers: number): number {
  const closer = Math.max(0, z - LAND_ZOOM);
  return ((x >> closer) + 2 * (y >> closer)) % workers;
}

/** What Mapbox's workers ask ground.worker.ts for, and get back. */
export type ChannelRequest = { id: string; z: number; x: number; y: number };
export type ChannelReply = { id: string; heights?: Float32Array; error?: string };

/** A tile of heights in colors, the way maps read them (terrarium). */
export function toImage(heights: Float32Array): Promise<ImageBitmap> {
  const size = Math.sqrt(heights.length);
  const image = new ImageData(size, size);
  for (let i = 0; i < heights.length; i++) {
    const value = Math.round((heights[i]! + 32768) * 256);
    image.data[i * 4] = value >> 16;
    image.data[i * 4 + 1] = (value >> 8) & 255;
    image.data[i * 4 + 2] = value & 255;
    image.data[i * 4 + 3] = 255;
  }
  return createImageBitmap(image, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}
