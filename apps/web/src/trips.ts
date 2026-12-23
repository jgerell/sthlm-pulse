import type { Mode, Network, Trip } from "./api";
import type { Boarding } from "./boarding";
import { colorKey, type ColorKey } from "./palette";

export interface AnimatedTrip {
  id: number;
  route: number;
  shape: number;
  mode: Mode;
  colorKey: ColorKey;
  start: number;
  end: number;
  path: [number, number][];
  /** Times along the path, including the delay. */
  timestamps: number[];
  /** Meters along the route's shape at each point of the timetable's path. */
  dist: number[];
  /** Set on buses that cross on a road ferry (see boarding.ts). */
  boarding?: Boarding;
  /** Seconds late according to realtime data; 0 when there is none. */
  delay: number;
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

  const { coords, dist } = shape;
  const stops = withDwell(trip.stops, DWELL_S[route.mode]);
  const path: [number, number][] = [];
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
          path.push([coords[v * 2]!, coords[v * 2 + 1]!]);
          timestamps.push(prevT + f * (t - prevT));
          along.push(dist[v]!);
        }
        v++;
      }
    } else {
      while (v < dist.length && dist[v]! <= d) v++;
    }

    path.push(pointAtDistance(coords, dist, d));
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

function pointAtDistance(coords: number[], dist: number[], d: number): [number, number] {
  const last = dist.length - 1;
  if (d <= dist[0]!) return [coords[0]!, coords[1]!];
  if (d >= dist[last]!) return [coords[last * 2]!, coords[last * 2 + 1]!];

  const i = upperBound(dist, d); // dist[i - 1] <= d < dist[i]
  const f = (d - dist[i - 1]!) / (dist[i]! - dist[i - 1]! || 1);
  return [
    coords[(i - 1) * 2]! + f * (coords[i * 2]! - coords[(i - 1) * 2]!),
    coords[(i - 1) * 2 + 1]! + f * (coords[i * 2 + 1]! - coords[(i - 1) * 2 + 1]!),
  ];
}

/** Anything that moves along a path with a time at every point. */
export type Travel = Pick<AnimatedTrip, "start" | "end" | "path" | "timestamps">;

/** Where on its path a trip is at time t (between points index - 1 and index), or null if it isn't running. */
export function locate(trip: Travel, t: number): { index: number; point: [number, number] } | null {
  if (t < trip.start || t > trip.end || trip.path.length < 2) return null;
  const ts = trip.timestamps;
  const i = Math.max(1, Math.min(ts.length - 1, upperBound(ts, t)));
  const a = trip.path[i - 1]!;
  const b = trip.path[i]!;
  const f = (t - ts[i - 1]!) / (ts[i]! - ts[i - 1]! || 1);
  return { index: i, point: [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])] };
}

/** Current position of a trip at time t, or null if it isn't running. */
export function positionAt(trip: Travel, t: number): [number, number] | null {
  return locate(trip, t)?.point ?? null;
}

/**
 * The point some meters further along a path (or back, if negative). Past
 * either end it goes on in the direction the path had there.
 */
export function walk(
  path: [number, number][],
  from: { index: number; point: [number, number] },
  meters: number,
): [number, number] {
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
    if (length >= left) return [here[0] + (heading[0] * left) / kx, here[1] + (heading[1] * left) / ky];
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
