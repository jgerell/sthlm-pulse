import type { Mode, Network, Shape, Trip } from "./api";
import type { Boarding } from "./boarding";
import { layOnBridges, type PathPoint } from "./bridges";
import { DEEP, inTerminal, isDeep, TERMINAL_UP, terminalMouth, trackInTunnel } from "./tunnels";
import { colorKey, type ColorKey } from "./palette";

const MAX_STRAIGHT_M = 90;
/** A line moved onto a bridge takes this many times the distance to get there. */
const BEND = 7;
/** Its sideways moves are evened out over this distance either way. */
const EVEN_M = 80;
/** How far past a bridge a line sinks to the ground, how gently (drop = distance² / this), and its points. */
const EASE_M = 200;
const EASE_BEND_M = 1500;
const EASE_STEP_M = 20;
/** Gaps between tunnels shorter than this are part of them, and tunnels shorter than this are left out. */
const TUNNEL_GAP_M = 60;
const TUNNEL_MIN_M = 120;
/** Meters without distance that are noticed, and the way they're spread over. */
const STALL_M = 5;
const STALL_OVER_M = 300;
/** A detour at a station up to this long isn't one the train makes. */
const SPIKE_M = 150;
/** Corners are rounded over this distance on each side, with points this close. */
const CORNER_M = 45;
const CURVE_STEP_M = 9;
/** Points this close to a straight line aren't needed. */
const UNSEEN_M = 0.25;
/** Heights below this are in a tunnel. */
const DEEP_BELOW = -500;

export interface AnimatedTrip {
  id: number;
  route: number;
  shape: number;
  mode: Mode;
  colorKey: ColorKey;
  start: number;
  end: number;
  path: PathPoint[];
  /** Times along the path, including the delay. */
  timestamps: number[];
  /** Meters along the route's shape at each point of the timetable's path. */
  dist: number[];
  /** Set on buses that cross on a road ferry (see boarding.ts). */
  boarding?: Boarding;
  /** Seconds late according to realtime data; 0 when there is none. */
  delay: number;
}

/** Heights along a shape, by index in dist, where it's on a bridge or in a tunnel. */
const decks = new WeakMap<Shape, Map<number, number>>();

/**
 * Lays a route on its bridges, and puts in points where it runs straight for
 * long, so lines and trails can follow the ground.
 */
export function layShape(shape: Shape, mode: Mode): void {
  const onRails = mode !== "bus" && mode !== "ferry";
  // The metro's and the commuter trains' lines are their real tracks already.
  if (mode === "tram") {
    spreadStalls(shape);
    dropSpikes(shape);
  }
  const { coords, dist } = shape;
  const out: Pick<Shape, "coords" | "dist"> = { coords: coords.slice(0, 2), dist: dist.slice(0, 1) };
  const heights = new Map<number, number>();
  const shifts = new Map<number, [number, number]>();
  for (let i = 1; i < dist.length; i++) {
    const [ax, ay, bx, by] = coords.slice(i * 2 - 2, i * 2 + 2) as [number, number, number, number];
    const [from, to] = [dist[i - 1]!, dist[i]!];
    let share = 0;
    for (const laid of layOnBridges([ax, ay], [bx, by], mode)) {
      const pieces = Math.max(1, Math.ceil(((to - from) * (laid.share - share)) / MAX_STRAIGHT_M));
      for (let n = 1; n < pieces; n++) {
        const between = share + ((laid.share - share) * n) / pieces;
        out.coords.push(ax + (bx - ax) * between, ay + (by - ay) * between);
        out.dist.push(from + (to - from) * between);
      }
      share = laid.share;
      if (laid.point.length === 3) heights.set(out.dist.length, laid.point[2]);
      if (laid.shift) shifts.set(out.dist.length, laid.shift);
      out.coords.push(laid.point[0], laid.point[1]);
      out.dist.push(from + (to - from) * share);
    }
  }
  // Where the bridge lies beside the line, the line bends toward it on the way there and back.
  const bends = new Map<number, { share: number; shift: [number, number] }>();
  for (const [i, shift] of shifts) {
    const reach = Math.hypot(shift[0] * 56_800, shift[1] * 111_320) * BEND;
    for (const step of [-1, 1]) {
      for (let k = i + step; k >= 0 && k < out.dist.length && !shifts.has(k); k += step) {
        const near = 1 - Math.abs(out.dist[k]! - out.dist[i]!) / reach;
        if (near <= 0) break;
        const share = near * near * (3 - 2 * near);
        // Between two bridges, the nearer one decides.
        if (share > (bends.get(k)?.share ?? 0)) bends.set(k, { share, shift });
      }
    }
  }
  // A line can be nearest to one track here and the next one there: evened out, it runs smoothly across.
  const moved = new Map<number, [number, number]>(shifts);
  for (const [k, { share, shift }] of bends) moved.set(k, [shift[0] * share, shift[1] * share]);
  for (const k of moved.keys()) {
    let [east, north, weights] = [0, 0, 0];
    for (const step of [-1, 1]) {
      for (let n = step < 0 ? k : k + 1; n >= 0 && n < out.dist.length; n += step) {
        const weight = 1 - Math.abs(out.dist[n]! - out.dist[k]!) / EVEN_M;
        if (weight <= 0) break;
        const [x, y] = moved.get(n) ?? [0, 0];
        east += x * weight;
        north += y * weight;
        weights += weight;
      }
    }
    // Points on a bridge are there already.
    const [x, y] = shifts.get(k) ?? [0, 0];
    out.coords[k * 2]! += east / weights - x;
    out.coords[k * 2 + 1]! += north / weights - y;
  }
  Object.assign(shape, out);
  easeOffBridges(shape, heights);
  layInTunnels(shape, mode);
  if (mode === "bus") layInTerminal(shape);
  if (onRails) roundCorners(shape);
}

/** Meters from a to b. */
const metersBetween = (a: readonly number[], b: readonly number[]): [number, number] => [(b[0]! - a[0]!) * 56_800, (b[1]! - a[1]!) * 111_320];

/** How much a line turns from one direction to the next, in degrees. */
function turnBetween([ax, ay]: [number, number], [bx, by]: [number, number]): number {
  return (Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180) / Math.PI;
}

/**
 * Where a line goes on for some meters without SL's distance growing, at a few stations,
 * a train would leap ahead: the way there takes up those meters instead.
 */
function spreadStalls(shape: Shape): void {
  const { coords, dist } = shape;
  const along = [0];
  for (let i = 1; i < dist.length; i++) {
    const [a, b] = [coords.slice(i * 2 - 2, i * 2), coords.slice(i * 2, i * 2 + 2)];
    along.push(along[i - 1]! + Math.hypot(...metersBetween(a, b)));
  }
  const spread = [...dist];
  for (let first = 0; first < dist.length; first++) {
    let last = first;
    while (last + 1 < dist.length && dist[last + 1]! - dist[first]! < 0.5) last++;
    if (along[last]! - along[first]! > STALL_M) {
      let start = first;
      while (start > 0 && along[last]! - along[start]! < STALL_OVER_M) start--;
      const [from, to] = [spread[start]!, dist[last]!];
      for (let k = start; k < last; k++) spread[k] = from + ((to - from) * (along[k]! - along[start]!)) / (along[last]! - along[start]!);
    }
    first = last;
  }
  shape.dist = spread;
}

/** SL's lines sometimes run past a station, back and on again: the detour goes, a train that really turns around stays. */
function dropSpikes(shape: Shape): void {
  const { coords, dist } = shape;
  const points = dist.map((d, i) => ({ d, at: [coords[i * 2]!, coords[i * 2 + 1]!] as const }));
  const turn = (i: number) => turnBetween(metersBetween(points[i - 1]!.at, points[i]!.at), metersBetween(points[i]!.at, points[i + 1]!.at));
  const awayFrom = (i: number, step: 1 | -1) => {
    let k = i;
    while (points[k + step] && Math.abs(points[k]!.d - points[i]!.d) < SPIKE_M * 2) k += step;
    return points[k]!.at;
  };
  for (let i = 1; i < points.length - 1; i++) {
    if (turn(i) < 110) continue;
    const { at } = points[i]!;
    const goesOn = turnBetween(metersBetween(awayFrom(i, -1), at), metersBetween(at, awayFrom(i, 1))) < 100;
    if (!goesOn || points[i + 1]!.d - points[i - 1]!.d > SPIKE_M * 2) continue;
    points.splice(i, 1);
    i = Math.max(0, i - 2);
  }
  if (points.length === dist.length) return;
  shape.dist = points.map(({ d }) => d);
  shape.coords = points.flatMap(({ at }) => at);
}

/** Turns the corners of a railway's line into curves, or the trains jerk through them. */
function roundCorners(shape: Shape): void {
  const { coords, dist } = shape;
  const heights = decks.get(shape);
  const point = (i: number) => [coords[i * 2]!, coords[i * 2 + 1]!] as const;
  // Real meters: SL's own distances jump in places.
  const along = [0];
  for (let i = 1; i < dist.length; i++) along.push(along[i - 1]! + Math.hypot(...metersBetween(point(i - 1), point(i))));
  const corners: number[] = [];
  let last = 0;
  for (let i = 1; i < dist.length - 1; i++) {
    const before = metersBetween(point(last), point(i));
    if (Math.hypot(...before) < 0.5) continue;
    last = i;
    let next = i + 1;
    while (next < dist.length - 1 && Math.hypot(...metersBetween(point(i), point(next))) < 0.5) next++;
    if (turnBetween(before, metersBetween(point(i), point(next))) > 3) corners.push(along[i]!);
  }
  if (!corners.length) return;
  const near = (d: number) => {
    let [low, high] = [0, corners.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (corners[middle]! < d) low = middle + 1;
      else high = middle;
    }
    return Math.min(Math.abs((corners[low] ?? Infinity) - d), Math.abs((corners[low - 1] ?? -Infinity) - d)) <= CORNER_M;
  };
  const spots: { lon: number; lat: number; d: number; at: number; height?: number; own: boolean }[] = [];
  for (let i = 0; i < dist.length; i++) {
    const [lon, lat] = point(i);
    const [from, to] = [dist[Math.max(0, i - 1)]!, dist[i]!];
    const [start, end] = [along[Math.max(0, i - 1)]!, along[i]!];
    const [ax, ay] = point(Math.max(0, i - 1));
    const [a, b] = [heights?.get(i - 1), heights?.get(i)];
    // Between a tunnel and the open there is no height in between.
    const both = a !== undefined && b !== undefined && a < DEEP_BELOW === b < DEEP_BELOW;
    const pieces = i ? Math.max(1, Math.ceil((end - start) / CURVE_STEP_M)) : 1;
    for (let n = 1; n <= pieces; n++) {
      const f = n / pieces;
      spots.push({ lon: ax + (lon - ax) * f, lat: ay + (lat - ay) * f, d: from + (to - from) * f, at: start + (end - start) * f, own: n === pieces, height: n === pieces ? b : both ? a + (b - a) * f : undefined });
    }
  }
  const out: Pick<Shape, "coords" | "dist"> = { coords: [], dist: [] };
  const kept = new Map<number, number>();
  spots.forEach((spot, i) => {
    const curved = near(spot.at);
    if (!spot.own && !curved) return;
    let { lon, lat } = spot;
    // The ends stay where they are.
    const room = Math.min(CORNER_M, spot.at, spots[spots.length - 1]!.at - spot.at);
    if (curved && room > 1) {
      let [east, north, weights] = [0, 0, 0];
      for (const step of [-1, 1]) {
        for (let k = step < 0 ? i : i + 1; spots[k]; k += step) {
          const weight = 1 - Math.abs(spots[k]!.at - spot.at) / room;
          if (weight <= 0) break;
          east += spots[k]!.lon * weight;
          north += spots[k]!.lat * weight;
          weights += weight;
        }
      }
      [lon, lat] = [east / weights, north / weights];
    }
    if (spot.height !== undefined) kept.set(out.dist.length, spot.height);
    out.coords.push(lon, lat);
    out.dist.push(spot.d);
  });
  // Without the points that make no difference: every one is drawn in every frame.
  const slim: Pick<Shape, "coords" | "dist"> = { coords: [], dist: [] };
  const heightsLeft = new Map<number, number>();
  const at = (i: number) => [out.coords[i * 2]!, out.coords[i * 2 + 1]!] as const;
  let from = 0;
  for (let i = 0; i < out.dist.length; i++) {
    const needed = i === 0 || i === out.dist.length - 1 || !straightBetween(from, i + 1);
    if (!needed) continue;
    from = i;
    if (kept.has(i)) heightsLeft.set(slim.dist.length, kept.get(i)!);
    slim.coords.push(...at(i));
    slim.dist.push(out.dist[i]!);
  }
  /** Whether all points between two are where a straight line would have them, in place, distance and height. */
  function straightBetween(a: number, b: number): boolean {
    const [east, north] = metersBetween(at(a), at(b));
    const length = Math.hypot(east, north);
    if (length > MAX_STRAIGHT_M) return false;
    for (let k = a + 1; k < b; k++) {
      const [x, y] = metersBetween(at(a), at(k));
      const f = (out.dist[k]! - out.dist[a]!) / (out.dist[b]! - out.dist[a]! || 1);
      if (Math.hypot(x - east * f, y - north * f) > UNSEEN_M) return false;
      const [low, here, high] = [kept.get(a), kept.get(k), kept.get(b)];
      if (low === undefined && here === undefined && high === undefined) continue;
      if (low === undefined || here === undefined || high === undefined || Math.abs(low + (high - low) * f - here) > UNSEEN_M) return false;
    }
    return true;
  }
  Object.assign(shape, slim);
  if (heightsLeft.size) decks.set(shape, heightsLeft);
}

/** Lays the parts of a line that run in tunnels on the real tracks, at their real height. */
function layInTunnels(shape: Shape, mode: Mode): void {
  if (mode === "bus" || mode === "ferry") return;
  const { coords, dist } = shape;
  const onTrack = mode === "metro" || mode === "rail";
  const decksThere = decks.get(shape);
  interface Spot { lon: number; lat: number; d: number; height?: number; own: boolean; shift?: [number, number]; deep?: number }
  const spots: Spot[] = [];
  let before: number | undefined;
  for (let i = 0; i < dist.length; i++) {
    const [lon, lat] = [coords[i * 2]!, coords[i * 2 + 1]!];
    const from = Math.max(0, i - 1);
    const [ax, ay] = [coords[from * 2]!, coords[from * 2 + 1]!];
    const heading: [number, number] = [(lon - ax) * 56_800, (lat - ay) * 111_320];
    const pieces = i ? Math.max(1, Math.ceil(Math.hypot(...heading) / EASE_STEP_M)) : 1;
    for (let n = 1; n <= pieces; n++) {
      const f = n / pieces;
      const [x, y] = [ax + (lon - ax) * f, ay + (lat - ay) * f];
      // A bridge's height goes on past its end, but the real tracks' tunnels begin where they do.
      const track = i && (onTrack || !decksThere?.has(i)) ? trackInTunnel([x, y], mode, heading, before) : null;
      before = track?.[2];
      spots.push({
        lon: x, lat: y, d: dist[from]! + (dist[i]! - dist[from]!) * f, own: n === pieces,
        height: n === pieces ? decksThere?.get(i) : undefined,
        ...(track && { shift: onTrack ? [0, 0] : [track[0] - x, track[1] - y], deep: track[2] }),
      });
    }
  }

  // Stretches in tunnels: over small gaps in one go, and without the shortest.
  const runs: [number, number][] = [];
  spots.forEach((spot, i) => {
    if (spot.deep === undefined) return;
    const last = runs[runs.length - 1];
    if (last && spot.d - spots[last[1]]!.d < TUNNEL_GAP_M) last[1] = i;
    else runs.push([i, i]);
  });
  const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
  /** The average around a spot, nearest first. */
  const around = (i: number, first: number, last: number, reach: number, value: (k: number) => number[]): number[] => {
    const sums: number[] = [];
    let weights = 0;
    for (const step of [-1, 1]) {
      for (let k = step < 0 ? i : i + 1; k >= first && k <= last; k += step) {
        const weight = 1 - Math.abs(spots[k]!.d - spots[i]!.d) / reach;
        if (weight <= 0) break;
        value(k).forEach((v, n) => (sums[n] = (sums[n] ?? 0) + v * weight));
        weights += weight;
      }
    }
    return sums.map((sum) => sum / weights);
  };
  const deep = new Map<number, number>();
  for (const [first, last] of runs) {
    if (spots[last]!.d - spots[first]!.d < TUNNEL_MIN_M) continue;
    for (let i = first; i <= last; i++) {
      const [here, previous] = [spots[i]!, spots[i - 1]];
      if (here.deep === undefined) [here.deep, here.shift] = [previous!.deep, previous!.shift];
    }
    const evened = Array.from({ length: last - first + 1 }, (_, n) =>
      around(first + n, first, last, EVEN_M, (k) => [...spots[k]!.shift!, spots[k]!.deep!]));
    const fade = (i: number) => smooth(Math.min(spots[i]!.d - spots[first]!.d, spots[last]!.d - spots[i]!.d) / EVEN_M);
    evened.forEach(([east, north, height], n) => {
      const spot = spots[first + n]!;
      spot.lon += east! * fade(first + n);
      spot.lat += north! * fade(first + n);
      deep.set(first + n, height!);
    });
    if (onTrack) continue;
    // The timetable's lines turn in corners; tracks don't.
    const rounded = evened.map((_, n) => around(first + n, 0, spots.length - 1, EVEN_M, (k) => [spots[k]!.lon, spots[k]!.lat]));
    rounded.forEach(([lon, lat], n) => {
      const spot = spots[first + n]!;
      spot.lon += (lon! - spot.lon) * fade(first + n);
      spot.lat += (lat! - spot.lat) * fade(first + n);
    });
  }
  if (!deep.size) return;

  const out: Pick<Shape, "coords" | "dist"> = { coords: [], dist: [] };
  const heights = new Map<number, number>();
  spots.forEach((spot, i) => {
    const height = deep.has(i) ? deep.get(i)! - DEEP : spot.height;
    if (!spot.own && !deep.has(i)) return;
    if (height !== undefined) heights.set(out.dist.length, height);
    out.coords.push(spot.lon, spot.lat);
    out.dist.push(spot.d);
  });
  Object.assign(shape, out);
  decks.set(shape, heights);
}

/** Takes a bus line that starts or ends in Slussen's terminal into the rock there. */
function layInTerminal(shape: Shape): void {
  for (const starts of [true, false]) {
    const { coords, dist } = shape;
    const count = dist.length;
    if (count < 2 || !inTerminal(starts ? coords.slice(0, 2) : coords.slice(-2))) continue;
    const mouth = terminalMouth(starts);
    const step = starts ? 1 : -1;
    // The first point outside, from the terminal's end of the line.
    let out = starts ? 0 : count - 1;
    while (out >= 0 && out < count && coords[out * 2]! < mouth) out += step;
    if (out < 0 || out >= count) continue;
    const inside = out - step;
    const at = (f: number) => [coords[inside * 2]! + (coords[out * 2]! - coords[inside * 2]!) * f, coords[inside * 2 + 1]! + (coords[out * 2 + 1]! - coords[inside * 2 + 1]!) * f] as const;
    const share = (mouth - coords[inside * 2]!) / (coords[out * 2]! - coords[inside * 2]!);
    const before = decks.get(shape);
    const heights = new Map<number, number>();
    // Two points at the mouth, a hair apart: one in the rock and one in the open.
    const gap = starts ? [share * 0.98, share] : [share, share * 0.98];
    const first = Math.max(inside, out);
    const laid: Pick<Shape, "coords" | "dist"> = { coords: coords.slice(0, first * 2), dist: dist.slice(0, first) };
    for (const f of gap) {
      laid.coords.push(...at(f));
      laid.dist.push(dist[inside]! + (dist[out]! - dist[inside]!) * f);
    }
    laid.coords.push(...coords.slice(first * 2));
    laid.dist.push(...dist.slice(first));
    laid.dist.forEach((_, i) => {
      const old = i < first ? before?.get(i) : i >= first + 2 ? before?.get(i - 2) : undefined;
      if (starts ? i <= first : i > first) heights.set(i, TERMINAL_UP - DEEP);
      else if (old !== undefined) heights.set(i, old);
    });
    Object.assign(shape, laid);
    decks.set(shape, heights);
  }
}

/**
 * Past the end of a bridge a line sinks gradually until the ground takes over,
 * and hardly at all between two bridges, instead of dropping off the edge.
 */
function easeOffBridges(shape: Shape, onBridge: Map<number, number>): void {
  const { coords, dist } = shape;
  if (!onBridge.size) return;
  const ends = [...onBridge].filter(([i]) => !onBridge.has(i - 1) || !onBridge.has(i + 1)).map(([i, z]) => ({ d: dist[i]!, z }));
  const heightAlong = (d: number): number | undefined => {
    let height: number | undefined;
    for (const end of ends) {
      const away = Math.abs(d - end.d);
      if (away < EASE_M) height = Math.max(height ?? -Infinity, end.z - away ** 2 / EASE_BEND_M);
    }
    return height;
  };
  const out: Pick<Shape, "coords" | "dist"> = { coords: [], dist: [] };
  const heights = new Map<number, number>();
  const add = (lon: number, lat: number, d: number, height: number | undefined) => {
    if (height !== undefined) heights.set(out.dist.length, height);
    out.coords.push(lon, lat);
    out.dist.push(d);
  };
  dist.forEach((d, i) => {
    if (i > 0 && !(onBridge.has(i - 1) && onBridge.has(i))) {
      const from = dist[i - 1]!;
      const pieces = Math.ceil((d - from) / EASE_STEP_M);
      for (let n = 1; n < pieces; n++) {
        const f = n / pieces;
        const height = heightAlong(from + (d - from) * f);
        if (height === undefined) continue;
        add(coords[i * 2 - 2]! + (coords[i * 2]! - coords[i * 2 - 2]!) * f, coords[i * 2 - 1]! + (coords[i * 2 + 1]! - coords[i * 2 - 1]!) * f, from + (d - from) * f, height);
      }
    }
    add(coords[i * 2]!, coords[i * 2 + 1]!, d, onBridge.get(i) ?? heightAlong(d));
  });
  Object.assign(shape, out);
  decks.set(shape, heights);
}

/** The point a share of the way from a to b, with a height where both have one. */
function between(a: Readonly<PathPoint>, b: Readonly<PathPoint>, f: number): PathPoint {
  const [lon, lat] = [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
  return a.length === 3 && b.length === 3 && isDeep(a) === isDeep(b) ? [lon, lat, a[2] + f * (b[2] - a[2])] : [lon, lat];
}

/** A shape's points, with heights on bridges and in tunnels. */
export function shapePath(shape: Shape): PathPoint[] {
  return shape.dist.map((_, i) => shapePoint(shape, i));
}

/** The stretches of a shape that run on the ground, neither on a bridge nor in a tunnel, as lon, lat pairs. */
export function onGround(shape: Shape): Float32Array[] {
  const stretches: number[][] = [[]];
  for (const [lon, lat, height] of shapePath(shape)) {
    if (height === undefined) stretches.at(-1)!.push(lon, lat);
    else if (stretches.at(-1)!.length) stretches.push([]);
  }
  return stretches.filter((s) => s.length > 2).map((s) => Float32Array.from(s));
}

function shapePoint(shape: Shape, i: number): PathPoint {
  const [lon, lat, deck] = [shape.coords[i * 2]!, shape.coords[i * 2 + 1]!, decks.get(shape)?.get(i)];
  return deck === undefined ? [lon, lat] : [lon, lat, deck];
}

/**
 * Turns a trip's (distance, time) stop pairs into a path that follows the
 * route shape, with a timestamp for every point. Shape points between two
 * stops get times interpolated by distance, so vehicles move along curves.
 */
export function buildAnimatedTrip(trip: Trip, network: Network): AnimatedTrip | null {
  const shape = network.shapes[trip.shape];
  const route = network.routes[trip.route];
  if (!shape || !route) return null;

  const { dist } = shape;
  const stops = withDwell(trip.stops, DWELL_S[route.mode]);
  const path: PathPoint[] = [];
  const timestamps: number[] = [];
  const along: number[] = [];

  let v = 0; // next shape point to consider
  for (let k = 0; k < stops.length; k += 2) {
    const d = stops[k]!;
    const t = stops[k + 1]!;

    if (k > 0) {
      const prevD = stops[k - 2]!;
      const prevT = stops[k - 1]!;
      while (v < dist.length && dist[v]! < d) {
        if (dist[v]! > prevD) {
          const f = (dist[v]! - prevD) / (d - prevD);
          path.push(shapePoint(shape, v));
          timestamps.push(prevT + f * (t - prevT));
          along.push(dist[v]!);
        }
        v++;
      }
    } else {
      while (v < dist.length && dist[v]! <= d) v++;
    }

    path.push(pointAtDistance(shape, d));
    timestamps.push(t);
    along.push(d);
  }

  return {
    id: trip.id,
    route: trip.route,
    shape: trip.shape,
    mode: route.mode,
    colorKey: colorKey(route),
    start: trip.start,
    end: trip.end,
    path,
    timestamps,
    dist: along,
    delay: 0,
  };
}

/** The part of a trip between two times, for its trail: all of the day's routes are millions of triangles. */
export function partOf({ path, timestamps }: Travel, from: number, to: number): { path: PathPoint[]; timestamps: number[] } | null {
  const n = timestamps.length;
  if (n < 2 || timestamps[n - 1]! < from || timestamps[0]! > to) return null;
  // The last point before, and the first after.
  let start = firstFrom(timestamps, from) - 1;
  let end = firstFrom(timestamps, to);
  start = Math.max(0, start);
  end = Math.min(n - 1, end);
  return end > start ? { path: path.slice(start, end + 1), timestamps: timestamps.slice(start, end + 1) } : null;
}

/** Index of the first time that is no earlier than this one. */
function firstFrom(timestamps: ArrayLike<number>, t: number): number {
  let [low, high] = [0, timestamps.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (timestamps[middle]! < t) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * A line without the points that move it less than a tolerance in meters, to the side or in height.
 * Some are left on long straights, where the line follows the ground.
 */
export function thin(path: PathPoint[], tolerance: number, longest: number): PathPoint[] {
  const [kx, ky] = [111_320 * Math.cos((path[0]![1] * Math.PI) / 180), 111_320];
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  // Where it gets a height of its own, or loses it.
  for (let i = 1; i < path.length; i++) if ((path[i]![2] === undefined) !== (path[i - 1]![2] === undefined)) keep[i] = keep[i - 1] = 1;
  const parts: [number, number][] = [];
  for (let i = 1, from = 0; i < path.length; i++) {
    if (!keep[i]) continue;
    parts.push([from, i]);
    from = i;
  }
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [from, to] = part;
    if (to - from < 2) continue;
    const [a, b] = [path[from]!, path[to]!];
    const [ax, ay, az] = [a[0], a[1], a[2] ?? 0];
    const [dx, dy, dz] = [(b[0] - ax) * kx, (b[1] - ay) * ky, (b[2] ?? 0) - az];
    const length = dx * dx + dy * dy;
    let worst = (from + to) >> 1;
    let off = -1;
    // Plain numbers and squares: this runs over every point of every line, many times.
    for (let i = from + 1; i < to; i++) {
      const p = path[i]!;
      const x = (p[0] - ax) * kx;
      const y = (p[1] - ay) * ky;
      const f = length ? Math.min(1, Math.max(0, (x * dx + y * dy) / length)) : 0;
      const east = x - dx * f;
      const north = y - dy * f;
      const up = (p[2] ?? 0) - az - dz * f;
      const away = east * east + north * north + up * up;
      if (away > off) {
        worst = i;
        off = away;
      }
    }
    if (off <= tolerance * tolerance) {
      if (length <= longest * longest) continue;
      worst = (from + to) >> 1;
    }
    keep[worst] = 1;
    parts.push([from, worst], [worst, to]);
  }
  return path.filter((_, i) => keep[i]);
}

/** Shifts a trip in time to match its realtime delay. */
export function applyDelay(trip: AnimatedTrip, delay: number): void {
  const shift = delay - trip.delay;
  if (!shift) return;
  for (let i = 0; i < trip.timestamps.length; i++) trip.timestamps[i]! += shift;
  trip.start += shift;
  trip.end += shift;
  trip.delay = delay;
}

/**
 * Seconds a vehicle stands at an intermediate stop. Bus, rail and ferry are
 * measured from SL's GPS positions: the share of vehicles standing still at a
 * stop of their own trip, times the average time between stops (three snapshots,
 * 30 October 2026, evening rush). Metro and tram are not in SL's GPS feed, so
 * theirs are typical values for the network.
 */
const DWELL_S: Record<Mode, number> = { bus: 10, rail: 35, ferry: 50, metro: 25, tram: 20 };

/**
 * Timetables often give one time per stop and no waiting time, so vehicles
 * would roll straight through. This gives every intermediate stop at least the
 * mode's dwell, split around the timetable time, so the trip's total time stays
 * the same. A dwell never takes more than 30% of the travel time on either
 * side, so stops close together still leave time to move. Stops that already
 * wait long enough in the timetable are kept as they are.
 */
function withDwell(stops: number[], dwell: number): number[] {
  // One entry at a distance is a pass-through time; two are arrival and departure.
  const groups: { d: number; arr: number; dep: number }[] = [];
  for (let k = 0; k < stops.length; k += 2) {
    const d = stops[k]!;
    const t = stops[k + 1]!;
    const last = groups[groups.length - 1];
    if (last && last.d === d) last.dep = t;
    else groups.push({ d, arr: t, dep: t });
  }

  const out: number[] = [];
  groups.forEach((g, i) => {
    const missing = dwell - (g.dep - g.arr);
    if (i > 0 && i < groups.length - 1 && missing > 0) {
      g.arr -= Math.min(missing / 2, 0.3 * (g.arr - groups[i - 1]!.dep));
      g.dep += Math.min(missing / 2, 0.3 * (groups[i + 1]!.arr - g.dep));
    }
    out.push(g.d, g.arr);
    if (g.dep !== g.arr) out.push(g.d, g.dep);
  });
  return out;
}

function pointAtDistance(shape: Shape, d: number): PathPoint {
  const { dist } = shape;
  const last = dist.length - 1;
  if (d <= dist[0]!) return shapePoint(shape, 0);
  if (d >= dist[last]!) return shapePoint(shape, last);

  const i = upperBound(dist, d); // dist[i - 1] <= d < dist[i]
  const f = (d - dist[i - 1]!) / (dist[i]! - dist[i - 1]! || 1);
  return between(shapePoint(shape, i - 1), shapePoint(shape, i), f);
}

/** Anything that moves along a path with a time at every point. */
export type Travel = Pick<AnimatedTrip, "start" | "end" | "path" | "timestamps">;

/** Where on its path a trip is at time t (between points index - 1 and index), or null if it isn't running. */
export function locate(trip: Travel, t: number): { index: number; point: PathPoint } | null {
  if (t < trip.start || t > trip.end || trip.path.length < 2) return null;
  const ts = trip.timestamps;
  const i = Math.max(1, Math.min(ts.length - 1, upperBound(ts, t)));
  const a = trip.path[i - 1]!;
  const b = trip.path[i]!;
  const f = (t - ts[i - 1]!) / (ts[i]! - ts[i - 1]! || 1);
  return { index: i, point: between(a, b, f) };
}

/** Current position of a trip at time t, or null if it isn't running. */
export function positionAt(trip: Travel, t: number): PathPoint | null {
  return locate(trip, t)?.point ?? null;
}

/**
 * The point some meters further along a path (or back, if negative). Past
 * either end it goes on in the direction the path had there.
 */
export function walk(
  path: PathPoint[],
  from: { index: number; point: PathPoint },
  meters: number,
): PathPoint {
  const step = meters < 0 ? -1 : 1;
  const kx = 111_320 * Math.cos((from.point[1] * Math.PI) / 180);
  const ky = 111_320;
  let left = Math.abs(meters);
  let here = from.point;
  let heading: [number, number] | null = null;
  for (let i = step > 0 ? from.index : from.index - 1; i >= 0 && i < path.length; i += step) {
    const next = path[i]!;
    const [dx, dy] = [(next[0] - here[0]) * kx, (next[1] - here[1]) * ky];
    const length = Math.hypot(dx, dy);
    // Stops repeat a point (arrival and departure).
    if (length < 0.01) continue;
    heading = [dx / length, dy / length];
    if (length >= left) return between(here, next, left / length);
    left -= length;
    here = next;
  }
  if (!heading) {
    // Standing at either end: go by the nearest stretch the other way.
    for (let i = from.index; i > 0 && i < path.length && !heading; i -= step) {
      const [a, b] = [path[i - 1]!, path[i]!];
      const [dx, dy] = [(b[0] - a[0]) * kx, (b[1] - a[1]) * ky];
      const length = Math.hypot(dx, dy);
      if (length > 0.01) heading = [(step * dx) / length, (step * dy) / length];
    }
  }
  return heading ? [here[0] + (heading[0] * left) / kx, here[1] + (heading[1] * left) / ky] : here;
}

/** First index whose value is greater than x. */
function upperBound(values: number[], x: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
