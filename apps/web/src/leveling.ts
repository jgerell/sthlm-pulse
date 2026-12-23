// Makes the elevation model fit for streets: every street level from side to
// side, but the cliffs and walls between them left standing. Works on a square
// of heights, row by row, with a margin that comes out unreliable.

/** Lower than this, in meters, is water: the sea and Mälaren. */
export const WATER_BELOW = 1.2;
/** Samples around a square that the leveling needs to see. */
export const MARGIN = 24;

const REACH = 3;
const PASSES = 4;
const SPREAD = 2.5;
/** Neighbors that differ by more meters than about this belong to another level. */
const STEP_M = 4;

/** Evens out small bumps by averaging each height with neighbors on the same level (a bilateral filter). */
export function terrace(heights: Float32Array, size: number): Float32Array {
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
  for (let i = 0; i < from.length; i++) if (heights[i]! < WATER_BELOW) from[i] = 0;
  return from;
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
const STREET_HALF = 1.3;
const STREET_FADE = 1.4;

/** Lays streets into the leveled ground, flat across and even along. The streets' points are relative to the square. */
export function layStreets(ground: Float32Array, raw: Float32Array, size: number, streets: Street[], left: number, top: number): void {
  const share = new Float32Array(ground.length);
  const sums = new Float32Array(ground.length);
  const totals = new Float32Array(ground.length);
  const inside = (value: number) => value >= 0 && value < size - 1;
  const reach = STREET_HALF + STREET_FADE;
  for (const { points, start, end } of streets) {
    for (let p = start; p < end; p++) {
      const [x, y] = [points[p * 2]! - left, points[p * 2 + 1]! - top];
      // Over water it's a bridge.
      if (!inside(x) || !inside(y) || sample(raw, size, x, y) < WATER_BELOW) continue;
      let sum = 0;
      let total = 0;
      for (let k = Math.max(0, p - STREET_REACH); k <= p + STREET_REACH && k * 2 < points.length; k++) {
        const [u, v] = [points[k * 2]! - left, points[k * 2 + 1]! - top];
        if (!inside(u) || !inside(v)) continue;
        const weight = Math.exp(-((k - p) ** 2) / 32);
        sum += sample(raw, size, u, v) * weight;
        total += weight;
      }
      const height = sum / total;
      for (let row = Math.max(0, Math.ceil(y - reach)); row <= Math.min(size - 1, y + reach); row++) {
        for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(size - 1, x + reach); column++) {
          const near = Math.min(1, 1 - (Math.hypot(column - x, row - y) - STREET_HALF) / STREET_FADE);
          const i = row * size + column;
          if (near <= 0 || raw[i]! < WATER_BELOW) continue;
          const weight = near ** 4 + 1e-4;
          sums[i]! += height * weight;
          totals[i]! += weight;
          share[i] = Math.max(share[i]!, near);
        }
      }
    }
  }
  for (let i = 0; i < ground.length; i++) {
    if (totals[i]) ground[i] = ground[i]! * (1 - share[i]!) + (sums[i]! / totals[i]!) * share[i]!;
  }
}
