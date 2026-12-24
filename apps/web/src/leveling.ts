// Makes the elevation model fit for streets: every street level from side to
// side, hills and cliffs in place but without bumps or saw teeth. Works on a
// square of heights, row by row, with a margin that comes out unreliable.

/** Lower than this, in meters, is water: the sea and Mälaren. */
const WATER_BELOW = 1.2;
/** From here up the land has its real height; below, it eases down to the water at 0. */
const SHORE_TOP = 3;
/** A cliff by the water rises at most this many meters a sample, or it would pull the water up with it. */
const SHORE_CLIFF = 7;
/** The water is never drawn higher than this. */
const WATER_TOP = 0.3;
/** Fewer samples of land than this with water all around are boats and jetties. */
const ISLET = 12;
/** Water smaller than this is a hollow in the ground, filled to this height in meters. */
const POOL = 60;
const POOL_FILL = 2;
/** This many samples at the very same height are a lake. */
const LAKE = 400;
/** Samples around a square that the leveling needs to see. */
export const MARGIN = 24;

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
        // Water is level as it is.
        if (heights[i]! < WATER_BELOW) continue;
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

/** Lets the land meet the water in a slope, not in a step at a height that wavers; `away` is samples from the water. */
function easeShores(ground: Float32Array, away: Float32Array): void {
  for (let i = 0; i < ground.length; i++) {
    let height = ground[i]!;
    if (height < SHORE_TOP) height = Math.max(0, ((height - WATER_BELOW) * SHORE_TOP) / (SHORE_TOP - WATER_BELOW));
    ground[i] = Math.min(height, away[i]! * SHORE_CLIFF);
  }
}

/** How many samples it is to the sea, up to a few. */
function awayFromWater(heights: Float32Array, size: number): Float32Array {
  const away = Float32Array.from(heights, (height) => (height < WATER_BELOW ? 0 : 99));
  const reach = [[1, 1], [size, 1], [size + 1, Math.SQRT2], [size - 1, Math.SQRT2]] as const;
  for (const direction of [1, -1]) {
    for (let n = size + 1; n < away.length - size - 1; n++) {
      const i = direction > 0 ? n : away.length - 1 - n;
      for (const [step, length] of reach) away[i] = Math.min(away[i]!, away[i - step * direction]! + length);
    }
  }
  return away;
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

/** Spread, in samples, of the rounding of the land, and of the last one, which takes the streets too. */
const SOFT = 1.3;
const SOFT_LAST = 1;

/** The ground as drawn: `streets` and `cut` (x, y, height) are placed relative to the square by `left` and `top`. */
export function levelGround(raw: Float32Array, size: number, streets: Street[], cut: number[], left: number, top: number): Float32Array {
  const clear = clearWater(raw, size);
  const lakes = findLakes(clear, size);
  const levels = terrace(clear, size);
  let ground: Float32Array = Float32Array.from(levels);
  const away = awayFromWater(clear, size);
  easeShores(ground, away);
  ground = soften(ground, size, SOFT);
  const paved = layStreets(ground, levels, size, streets, left, top);
  cutGround(ground, size, cut, left, top);
  const rounded = soften(ground, size, SOFT_LAST);
  // Less so the streets themselves, or a cliff beside one would tilt it.
  for (let i = 0; i < ground.length; i++) ground[i] = ground[i]! * paved[i]! + rounded[i]! * (1 - paved[i]!);
  cutGround(ground, size, cut, left, top);
  for (let i = 0; i < ground.length; i++) if (away[i] === 0) ground[i] = Math.min(ground[i]!, WATER_TOP);
  for (const lake of lakes) for (const i of lake) ground[i] = clear[i]!;
  return ground;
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

/** Points along a street, one sample apart, as x, y pairs; only those from `start` to `end` are laid. */
export interface Street {
  points: Float32Array;
  start: number;
  end: number;
}
/** Points on either side that a street's height is averaged over. */
export const STREET_REACH = 8;
const STREET_HALF = 1.6;
const STREET_FADE = 3;
/** How sharply the ground goes from one street's height to the next one's. */
const STREET_RULE = 1;
/** How much of a street is left out of the last rounding: all of it, and the edges of cliffs beside streets are saw teeth again. */
const STREET_KEPT = 0.5;

/** Streets climb at most this many meters a sample: what's steeper is the wall or rock beside them. */
const STREET_CLIMB = 1.3;

/** The height at each of a street's points, from the leveled land, without the walls it runs along; Infinity over water and outside the square. */
function streetProfile(levels: Float32Array, size: number, points: Float32Array, left: number, top: number): Float32Array {
  const inside = (value: number) => value >= 0 && value < size - 1;
  const profile = new Float32Array(points.length / 2);
  for (let p = 0; p < profile.length; p++) {
    const [x, y] = [points[p * 2]! - left, points[p * 2 + 1]! - top];
    const height = inside(x) && inside(y) ? sample(levels, size, x, y) : 0;
    profile[p] = height < WATER_BELOW ? Infinity : height;
  }
  for (let p = 1; p < profile.length; p++) if (profile[p] !== Infinity) profile[p] = Math.min(profile[p]!, profile[p - 1]! + STREET_CLIMB);
  for (let p = profile.length - 2; p >= 0; p--) if (profile[p] !== Infinity) profile[p] = Math.min(profile[p]!, profile[p + 1]! + STREET_CLIMB);
  return profile;
}

/** Lays streets into the leveled ground, flat across and even along. Gives how much each sample is kept as a street. */
function layStreets(ground: Float32Array, levels: Float32Array, size: number, streets: Street[], left: number, top: number): Float32Array {
  const paved = new Float32Array(ground.length);
  const share = new Float32Array(ground.length);
  const sums = new Float32Array(ground.length);
  const totals = new Float32Array(ground.length);
  const reach = STREET_HALF + STREET_FADE;
  for (const { points, start, end } of streets) {
    const profile = streetProfile(levels, size, points, left, top);
    for (let p = start; p < end; p++) {
      const [x, y] = [points[p * 2]! - left, points[p * 2 + 1]! - top];
      // Over water it's a bridge.
      if (profile[p] === Infinity) continue;
      let sum = 0;
      let total = 0;
      for (let k = Math.max(0, p - STREET_REACH); k <= p + STREET_REACH && k < profile.length; k++) {
        if (profile[k] === Infinity) continue;
        const weight = Math.exp(-((k - p) ** 2) / 32);
        sum += profile[k]! * weight;
        total += weight;
      }
      const height = sum / total;
      for (let row = Math.max(0, Math.ceil(y - reach)); row <= Math.min(size - 1, y + reach); row++) {
        for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(size - 1, x + reach); column++) {
          const away = Math.hypot(column - x, row - y);
          const close = Math.min(1, 1 - (away - STREET_HALF) / STREET_FADE);
          const i = row * size + column;
          if (close <= 0 || levels[i]! < WATER_BELOW) continue;
          // The nearest street decides: another one close by can lie far below.
          const weight = Math.exp(-STREET_RULE * away * away) + 1e-12;
          sums[i]! += height * weight;
          totals[i]! += weight;
          paved[i] = Math.max(paved[i]!, Math.min(STREET_KEPT, 1.9 - away));
          share[i] = Math.max(share[i]!, close * close * (3 - 2 * close));
        }
      }
    }
  }
  for (let i = 0; i < ground.length; i++) {
    if (totals[i]) ground[i] = ground[i]! * (1 - share[i]!) + (sums[i]! / totals[i]!) * share[i]!;
  }
  return paved;
}

/** The ground is cut down this many samples on either side of a line, and slopes up from there by this many meters each. */
const CUT_HALF = 2.4;
const CUT_SLOPE = 5;

/** Takes away ground above a line (x, y, height): where tracks run on a bed of their own. */
function cutGround(ground: Float32Array, size: number, line: number[], left: number, top: number): void {
  const reach = CUT_HALF + 4;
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

/** The closest elevation tiles used, with a height every 10 m. */
export const GROUND_ZOOM = 12;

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
