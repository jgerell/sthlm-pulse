// 3D models of the vehicles, seen when riding along. Built in code, in meters: x
// runs forward, y to the left, z up, with the origin on the ground under the
// vehicle's middle. Shapes and liveries follow photos of the real fleet: SL's
// C20, C30, X60, A32, A35, X15p, C11 and city buses, the regional trains seen in
// Stockholm, Waxholmsbolaget's and the commuter boats, Trafikverket's road
// ferries and the Baltic cruise ferries.
//
// A model is two meshes: the body in its own paint, and the side windows, which
// are dark by day and lit at night.

type RGB = [number, number, number];
type Vec = [number, number, number];

export interface Mesh {
  attributes: {
    POSITION: { value: Float32Array; size: 3 };
    NORMAL: { value: Float32Array; size: 3 };
    COLOR_0: { value: Float32Array; size: 3 };
    TEXCOORD_0: { value: Float32Array; size: 2 };
  };
}

export interface Model {
  body: Mesh;
  glass: Mesh;
}

const WHITE: RGB = [0.95, 0.95, 0.94];
const LIGHT: RGB = [0.82, 0.84, 0.86];
const SILVER: RGB = [0.7, 0.72, 0.74];
const GREY: RGB = [0.48, 0.5, 0.53];
const DARK: RGB = [0.2, 0.21, 0.23];
const BLACK: RGB = [0.08, 0.08, 0.09];
/** Windscreens: dark in every theme, as the cab is unlit. */
const SCREEN: RGB = [0.1, 0.13, 0.17];
const SL_BLUE: RGB = [0.13, 0.45, 0.82];
const SL_RED: RGB = [0.8, 0.11, 0.13];
const NAVY: RGB = [0.08, 0.16, 0.36];
const YELLOW: RGB = [0.98, 0.74, 0.08];
const ORANGE: RGB = [0.95, 0.42, 0.12];
const RED: RGB = [0.78, 0.12, 0.12];
const AMBER: RGB = [1, 0.66, 0.15];
const LAMP: RGB = [1, 0.98, 0.88];
const TAIL: RGB = [0.95, 0.08, 0.06];
const BOOT_RED: RGB = [0.52, 0.14, 0.12];
const DECK_GREEN: RGB = [0.2, 0.42, 0.32];
const TEAK: RGB = [0.62, 0.47, 0.33];
/** Side windows get their color from the theme, so they're modelled in white. */
const GLASS: RGB = [1, 1, 1];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (u: Vec, v: Vec): Vec => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const dot = (u: Vec, v: Vec) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const mix = (a: number, b: number, f: number) => a + (b - a) * f;
function unit(v: Vec): Vec | null {
  const size = Math.hypot(...v);
  return size < 1e-9 ? null : [v[0] / size, v[1] / size, v[2] / size];
}
function middle(points: Vec[]): Vec {
  return [0, 1, 2].map((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length) as Vec;
}

/** Collects triangles. */
class Shape {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];

  /** A flat convex polygon, with one normal or one per corner. */
  face(points: Vec[], normals: Vec | Vec[], color: RGB): this {
    const normal = (i: number) => (Array.isArray(normals[0]) ? (normals as Vec[])[i]! : (normals as Vec));
    for (let i = 1; i < points.length - 1; i++) {
      for (const k of [0, i, i + 1]) {
        this.positions.push(...points[k]!);
        this.normals.push(...normal(k));
        this.colors.push(...color);
      }
    }
    return this;
  }

  /** A solid between two outlines with the same number of corners (a convex loft). */
  loft(bottom: Vec[], top: Vec[], color: RGB): this {
    const inside = middle([...bottom, ...top]);
    const side = (points: Vec[]) => {
      const n = unit(cross(sub(points[2]!, points[0]!), sub(points[points.length - 1]!, points[1]!)));
      if (!n) return;
      const out = dot(n, sub(points[0]!, inside)) < 0 ? -1 : 1;
      this.face(points, [n[0] * out, n[1] * out, n[2] * out], color);
    };
    bottom.forEach((p, i) => {
      const j = (i + 1) % bottom.length;
      side([p, bottom[j]!, top[j]!, top[i]!]);
    });
    side(bottom);
    side(top);
    return this;
  }

  /** A box centered across the vehicle, or on y = `side`. */
  box(x0: number, x1: number, width: number, z0: number, z1: number, color: RGB, side = 0): this {
    return this.frustum([x0, x1, width], [x0, x1, width], z0, z1, color, side);
  }

  /** Like a box, but its top [x0, x1, width] differs from its bottom. */
  frustum(bottom: Vec, top: Vec, z0: number, z1: number, color: RGB, side = 0): this {
    const corners = ([x0, x1, w]: Vec, z: number): Vec[] =>
      [[x0, side - w / 2, z], [x1, side - w / 2, z], [x1, side + w / 2, z], [x0, side + w / 2, z]];
    return this.loft(corners(bottom, z0), corners(top, z1), color);
  }

  /** The same box on both sides, its middle `side` meters out. */
  pair(x0: number, x1: number, width: number, z0: number, z1: number, color: RGB, side: number): this {
    return this.box(x0, x1, width, z0, z1, color, side).box(x0, x1, width, z0, z1, color, -side);
  }

  /** An upright pane facing sideways at y (and its sign), just a surface. */
  pane(x0: number, x1: number, z0: number, z1: number, y: number, color: RGB): this {
    return this.face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, Math.sign(y), 0], color);
  }

  /** An upright pane facing forward (end 1) or back (-1). */
  front(x: number, end: number, y0: number, y1: number, z0: number, z1: number, color: RGB): this {
    return this.face([[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]], [end, 0, 0], color);
  }

  /** A round badge or lamp facing forward (end 1) or back (-1). */
  disc(x: number, end: number, y: number, z: number, r: number, color: RGB): this {
    const ring = Array.from({ length: 14 }, (_, i): Vec => {
      const a = (i / 14) * Math.PI * 2;
      return [x, y + Math.cos(a) * r, z + Math.sin(a) * r];
    });
    return this.face(ring, [end, 0, 0], color);
  }

  /** An upright tube: funnels, masts, tanks. */
  tube(x: number, y: number, r: number, z0: number, z1: number, color: RGB, topR = r, shift = 0): this {
    const ring = (radius: number, z: number, dx: number) => Array.from({ length: 10 }, (_, i): Vec => {
      const a = (i / 10) * Math.PI * 2;
      return [x + dx + Math.cos(a) * radius, y + Math.sin(a) * radius, z];
    });
    return this.loft(ring(r, z0, 0), ring(topR, z1, shift), color);
  }

  /** A wheel on each side: tire, rim and hub. */
  wheels(x: number, side: number, radius: number, rim: RGB = GREY): this {
    for (const out of [1, -1]) {
      const ring = (r: number, y: number) => Array.from({ length: 14 }, (_, i): Vec => {
        const a = (i / 14) * Math.PI * 2;
        return [x + Math.cos(a) * r, out * y, radius + Math.sin(a) * r];
      });
      this.loft(ring(radius, side - 0.3), ring(radius, side), BLACK);
      this.face(ring(radius * 0.62, side + 0.02), [0, out, 0], rim);
      this.face(ring(radius * 0.22, side + 0.04), [0, out, 0], DARK);
    }
    return this;
  }

  /** A railing along x, on both sides, `side` meters out. */
  railing(x0: number, x1: number, side: number, z: number, color: RGB = WHITE, height = 1): this {
    for (let x = x0; x <= x1 + 0.01; x += (x1 - x0) / Math.max(1, Math.round((x1 - x0) / 1.6))) {
      this.pair(x - 0.04, x + 0.04, 0.08, z, z + height, color, side);
    }
    for (const h of [0.5, 1]) this.pair(x0, x1, 0.07, z + height * h - 0.07, z + height * h, color, side);
    return this;
  }

  mesh(): Mesh {
    const value = (numbers: number[]) => new Float32Array(numbers);
    return {
      attributes: {
        POSITION: { value: value(this.positions), size: 3 },
        NORMAL: { value: value(this.normals), size: 3 },
        COLOR_0: { value: value(this.colors), size: 3 },
        TEXCOORD_0: { value: new Float32Array((this.positions.length / 3) * 2), size: 2 },
      },
    };
  }
}

interface Parts {
  body: Shape;
  glass: Shape;
}

function model(draw: (parts: Parts) => void): Model {
  const parts = { body: new Shape(), glass: new Shape() };
  draw(parts);
  return { body: parts.body.mesh(), glass: parts.glass.mesh() };
}

/**
 * A curved surface through rows of points, shaded smoothly except over sharp
 * edges. `paint` colors the patch between points `band` and `band + 1` of rows
 * `row` and `row + 1`.
 */
function skin(shape: Shape, rows: Vec[][], paint: (band: number, row: number) => RGB): void {
  const normals = rows.slice(1).map((row, s) => row.slice(1).map((_, b) => {
    const [p, q, r, t] = [rows[s]![b]!, rows[s]![b + 1]!, row[b + 1]!, row[b]!];
    const n = unit(cross(sub(r, p), sub(t, q)));
    if (!n) return null;
    const out = dot(n, sub(middle([p, q, r, t]), middle([...rows[s]!, ...row]))) < 0 ? -1 : 1;
    return [n[0] * out, n[1] * out, n[2] * out] as Vec;
  }));
  normals.forEach((row, s) => row.forEach((n, b) => {
    if (!n) return;
    const smooth = (i: number, j: number): Vec => {
      const sum: Vec = [0, 0, 0];
      for (const near of [normals[i - 1]?.[j - 1], normals[i - 1]?.[j], normals[i]?.[j - 1], normals[i]?.[j]]) {
        if (near && dot(near, n) > 0.72) near.forEach((v, k) => (sum[k]! += v));
      }
      return unit(sum) ?? n;
    };
    shape.face(
      [rows[s]![b]!, rows[s]![b + 1]!, rows[s + 1]![b + 1]!, rows[s + 1]![b]!],
      [smooth(s, b), smooth(s, b + 1), smooth(s + 1, b + 1), smooth(s + 1, b)],
      paint(b, s),
    );
  }));
}

// --- Bodies of buses, trains and trams -------------------------------------

/** Where on a nose a patch is: the side band it continues (-1 on the roof), the roof strip (0 outermost to 3, -1 on the sides), and 0 at its root to 1 at its tip. */
type NosePaint = (side: number, roof: number, t: number) => RGB;

interface Nose {
  length: number;
  /** Height of the tip's upper edge, and its width as a share of the body's. */
  top: number;
  width: number;
  /** 0 is a straight slope, 1 a quarter ellipse. */
  round: number;
  paint: NosePaint;
  /** The tip's flat face, by side band (and one more for the top). */
  cap: (side: number) => RGB;
  /** How far along the nose the lit destination sign sits. */
  sign?: number;
}

interface Hull {
  /** Ends of the straight part. */
  x0: number;
  x1: number;
  width: number;
  height: number;
  floor: number;
  /** Side colors from the floor up, each reaching a height; the last ends where the roof curves in. */
  bands: [number, RGB][];
  /** The roof, and its outermost strip. */
  roof: RGB;
  edge?: RGB;
  front?: Nose;
  rear?: Nose;
}

const ROOF_STEPS = 4;
const NOSE_STEPS = 9;

function shell({ body }: Parts, hull: Hull): void {
  const { x0, x1, width, height, floor, bands, roof, edge = roof, front, rear } = hull;
  const levels = [floor, ...bands.map(([z]) => z)];
  const shoulder = levels[levels.length - 1]!;
  const n = bands.length;
  /** The outline across the vehicle, from the right side's foot over the roof to the left's. */
  const ring = (x: number, half: number, top: number): Vec[] => {
    const k = (top - floor) / (height - floor);
    const at = (z: number) => floor + (z - floor) * k;
    const side = levels.map((z, i): [number, number] => [i === 0 ? half * 0.96 : half, at(z)]);
    for (let i = 1; i < ROOF_STEPS; i++) {
      const a = (i / ROOF_STEPS) * (Math.PI / 2);
      side.push([half * Math.cos(a) ** 0.6, at(shoulder + (height - shoulder) * Math.sin(a))]);
    }
    return [
      ...side.map(([y, z]): Vec => [x, -y, z]),
      [x, 0, top],
      ...side.reverse().map(([y, z]): Vec => [x, y, z]),
    ];
  };
  const bandsAcross = 2 * (n + ROOF_STEPS);
  const place = (band: number): [number, number] => {
    const i = Math.min(band, bandsAcross - 1 - band);
    return i < n ? [i, -1] : [-1, i - n];
  };
  skin(body, [ring(x0, width / 2, height), ring(x1, width / 2, height)], (band) => {
    const [side, strip] = place(band);
    return side >= 0 ? bands[side]![1] : strip === 0 ? edge : roof;
  });
  for (const [nose, end, root] of [[front, 1, x1], [rear, -1, x0]] as const) {
    if (!nose) {
      // A flat end, where the next car follows.
      body.face(ring(root, width / 2, height), [end, 0, 0], DARK);
      continue;
    }
    const rows = Array.from({ length: NOSE_STEPS + 1 }, (_, i) => {
      const t = i / NOSE_STEPS;
      const a = (t * Math.PI) / 2;
      return ring(
        root + end * nose.length * mix(t, Math.sin(a), nose.round),
        (width / 2) * (1 - (1 - nose.width) * t ** 2.4),
        height - (height - nose.top) * mix(t, 1 - Math.cos(a), nose.round),
      );
    });
    skin(body, rows, (band, row) => nose.paint(...place(band), (row + 0.5) / NOSE_STEPS));
    if (nose.sign !== undefined) {
      const i = Math.round(nose.sign * NOSE_STEPS);
      const crown = n + ROOF_STEPS;
      const [a, b] = [rows[i]![crown]!, rows[i + 1]![crown]!];
      const up = unit([a[2] - b[2], 0, Math.abs(b[0] - a[0])])!;
      const out: Vec = [up[0] * end, 0, up[2]];
      const at = (p: Vec, q: Vec, f: number, y: number, lift: number): Vec => [mix(p[0], q[0], f) + out[0] * lift, y, mix(p[2], q[2], f) + out[2] * lift];
      const plate = (y: number, f0: number, f1: number, lift: number): Vec[] => [at(a, b, f0, -y, lift), at(a, b, f0, y, lift), at(a, b, f1, y, lift), at(a, b, f1, -y, lift)];
      body.face(plate(0.62, 0.02, 0.98, 0.02), out, BLACK).face(plate(0.52, 0.2, 0.8, 0.05), out, AMBER);
    }
    const tip = rows[NOSE_STEPS]!;
    const last = tip.length - 1;
    for (let i = 0; i < n; i++) body.face([tip[i]!, tip[last - i]!, tip[last - i - 1]!, tip[i + 1]!], [end, 0, 0], nose.cap(i));
    body.face(tip.slice(n, last - n + 1), [end, 0, 0], nose.cap(n));
  }
}

/** Windows along both sides, each in a dark frame. */
function windowRow({ body, glass }: Parts, x0: number, x1: number, half: number, z0: number, z1: number, pane: number, gap = 0.25): void {
  const count = Math.max(1, Math.round((x1 - x0) / pane));
  const step = (x1 - x0) / count;
  for (let i = 0; i < count; i++) {
    const [a, b] = [x0 + i * step + gap / 2, x0 + (i + 1) * step - gap / 2];
    for (const y of [half, -half]) {
      const out = Math.sign(y);
      body.pane(a - 0.05, b + 0.05, z0 - 0.05, z1 + 0.05, y + out * 0.025, BLACK);
      glass.pane(a, b, z0, z1, y + out * 0.05, GLASS);
    }
  }
}

interface Door {
  z0: number;
  z1: number;
  color: RGB;
  width?: number;
  /** A colored frame around it. */
  frame?: RGB;
  /** Sides it's on: 1 left, -1 right. */
  sides?: number[];
  /** How far down the panes reach, from 0 (whole door) to 1. */
  pane?: number;
}

/** A double sliding door: two leaves, each with a tall pane. */
function door({ body, glass }: Parts, x: number, half: number, d: Door): void {
  const { z0, z1, color, width = 1.5, frame, sides = [1, -1], pane = 0.4 } = d;
  for (const side of sides) {
    if (frame) body.box(x - width / 2 - 0.14, x + width / 2 + 0.14, 0.06, z0, z1 + 0.14, frame, side * half);
    body.box(x - width / 2, x + width / 2, 0.1, z0, z1, color, side * half);
    const y = side * (half + 0.06);
    body.pane(x - 0.025, x + 0.025, z0, z1, y, BLACK);
    for (const dx of [-width / 4, width / 4]) {
      const w = width / 4 - 0.12;
      const low = mix(z0 + 0.12, z1, pane);
      body.pane(x + dx - w - 0.03, x + dx + w + 0.03, low - 0.03, z1 - 0.15, y, BLACK);
      glass.pane(x + dx - w, x + dx + w, low, z1 - 0.18, y + side * 0.02, GLASS);
    }
  }
}

/** SL's round badge. */
function badge(body: Shape, x: number, end: number, z: number, r: number): void {
  body.disc(x + end * 0.02, end, 0, z, r, WHITE).disc(x + end * 0.035, end, 0, z, r * 0.78, SL_BLUE);
  body.front(x + end * 0.05, end, -r * 0.4, r * 0.4, z - r * 0.16, z + r * 0.16, WHITE);
}

function lamps(body: Shape, x: number, end: number, y: number, z: number, r = 0.13): void {
  for (const side of [1, -1]) {
    body.disc(x + end * 0.03, end, side * y, z, r + 0.05, BLACK).disc(x + end * 0.05, end, side * y, z, r, end > 0 ? LAMP : TAIL);
  }
}

// --- Rail ------------------------------------------------------------------

interface RailLook extends Omit<Hull, "x0" | "x1" | "front" | "rear"> {
  length: number;
  nose: Nose;
  windows: { z0: number; z1: number; pane: number; gap?: number }[];
  doors: Door & { at: number[] };
  /** Finishes the front (end 1) or rear (-1) at x = tip: lamps, badges, coupler. */
  face: (body: Shape, tip: number, end: number) => void;
  /** What stands on the roof, given its length. */
  top?: (body: Shape, length: number) => void;
}

type Cab = "front" | "rear" | "none";

function railCar(look: RailLook, cab: Cab, pantograph = false, doorsAt = look.doors.at): Model {
  return model((p) => {
    const { length, width, height, nose, windows, doors, floor } = look;
    const half = width / 2;
    const x0 = -length / 2 + (cab === "rear" ? nose.length : 0.3);
    const x1 = length / 2 - (cab === "front" ? nose.length : 0.3);
    shell(p, { ...look, x0, x1, front: cab === "front" ? nose : undefined, rear: cab === "rear" ? nose : undefined });
    // Underneath: equipment boxes between two bogies.
    p.body.box(x0 + 4.4, x1 - 4.4, width - 0.5, 0.28, floor, DARK);
    for (const x of [x0 + 2.3, x1 - 2.3]) {
      p.body.box(x - 1.6, x + 1.6, width - 0.55, 0.35, floor + 0.05, BLACK);
      for (const dx of [-1, 1]) p.body.wheels(x + dx, half - 0.32, 0.42);
    }
    const at = doorsAt.filter((x) => x - 1 > x0 && x + 1 < x1);
    const stops = [x0, ...at.flatMap((x) => [x - 0.95, x + 0.95]), x1];
    for (const { z0, z1, pane, gap } of windows) {
      for (let i = 0; i < stops.length; i += 2) {
        const [a, b] = [stops[i]! + 0.2, stops[i + 1]! - 0.2];
        if (b - a > 1) windowRow(p, a, b, half, z0, z1, pane, gap);
      }
    }
    for (const x of at) door(p, x, half, doors);
    look.top?.(p.body, length);
    if (cab !== "none") look.face(p.body, (cab === "front" ? 1 : -1) * (length / 2), cab === "front" ? 1 : -1);
    // Bellows to the next car.
    for (const [end, x] of [[1, x1], [-1, x0]] as const) {
      if (cab === (end > 0 ? "front" : "rear")) continue;
      for (let i = 0; i < 3; i++) p.body.box(Math.min(x, x + end * 0.32) + i * 0.1, Math.min(x, x + end * 0.32) + i * 0.1 + 0.06, width - 0.45, floor + 0.2, height - 0.3, i % 2 ? BLACK : DARK);
    }
    if (pantograph) addPantograph(p.body, height);
  });
}

function addPantograph(body: Shape, z: number, x = 0): void {
  body.box(x - 0.9, x + 0.9, 1.3, z, z + 0.16, DARK);
  for (const y of [-0.45, 0.45]) {
    body.pair(x - 0.8, x - 0.6, 0.12, z + 0.16, z + 0.36, RED, 0.5);
    body.frustum([x - 0.9, x - 0.8, 0.07], [x + 0.65, x + 0.73, 0.07], z + 0.25, z + 0.9, DARK, y);
    body.frustum([x + 0.65, x + 0.73, 0.07], [x - 0.4, x - 0.32, 0.07], z + 0.9, z + 1.6, DARK, y);
  }
  body.box(x - 0.5, x - 0.42, 1.8, z + 1.6, z + 1.68, BLACK).box(x - 0.3, x - 0.22, 1.8, z + 1.6, z + 1.68, BLACK);
}

/** Low boxes on the roof, at shares of the length: air conditioning and converters. */
const roofBoxes = (height: number, width: number, color: RGB, ...at: [number, number][]) => (body: Shape, length: number) => {
  for (const [x, size] of at) {
    const [a, b] = [x * length - size / 2, x * length + size / 2];
    body.frustum([a, b, width], [a + 0.2, b - 0.2, width - 0.3], height - 0.12, height + 0.24, color);
    for (const dx of [-0.25, 0.25]) body.box((a + b) / 2 + dx * size - 0.35, (a + b) / 2 + dx * size + 0.35, 0.7, height + 0.24, height + 0.27, GREY);
  }
};

const coupler = (body: Shape, tip: number, end: number, z = 0.75) => {
  body.box(Math.min(tip, tip + end * 0.5), Math.max(tip, tip + end * 0.5), 0.36, z - 0.18, z + 0.18, BLACK);
};

/** Green and blue lines: bare metal sides, blue doors, and a blue hoop round the windscreen. */
const C20: RailLook = {
  length: 15.5, width: 2.9, height: 3.75, floor: 0.55,
  bands: [[0.95, GREY], [1.25, SILVER], [2.85, SILVER], [3.2, SL_BLUE]],
  roof: LIGHT, edge: SL_BLUE,
  nose: {
    length: 2.1, top: 1.7, width: 0.84, round: 0.4, sign: 0.23,
    paint: (side, roof, t) => (side === 0 ? DARK : side === 2 && t > 0.1 && t < 0.7 ? SCREEN : roof < 2 ? SL_BLUE : t > 0.14 ? SCREEN : LIGHT),
    cap: (side) => (side === 0 ? DARK : side === 4 ? SCREEN : SL_BLUE),
  },
  windows: [{ z0: 1.6, z1: 2.65, pane: 1.7 }],
  doors: { at: [-5.2, 0, 5.2], z0: 0.95, z1: 2.95, color: SL_BLUE },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.92, 1.08);
    badge(body, tip, end, 1.12, 0.2);
    coupler(body, tip, end, 0.62);
  },
  top: roofBoxes(3.75, 1.7, SILVER, [-0.2, 2.6], [0.2, 2.6]),
};

/** The red line's newer trains: white, with a black front in a frame of light. */
const C30: RailLook = {
  length: 17.4, width: 2.9, height: 3.8, floor: 0.5,
  bands: [[0.9, DARK], [1.3, WHITE], [2.95, WHITE], [3.2, WHITE]],
  roof: SILVER, edge: WHITE,
  nose: {
    length: 1.3, top: 1.75, width: 0.9, round: 0.55, sign: 0.23,
    paint: (side, roof, t) => (side === 0 ? DARK : side === 2 && t > 0.05 && t < 0.4 ? SCREEN : roof < 1 ? WHITE : t > 0.12 ? BLACK : WHITE),
    cap: (side) => (side === 0 ? DARK : side >= 2 ? BLACK : WHITE),
  },
  windows: [{ z0: 1.55, z1: 2.75, pane: 1.9 }],
  doors: { at: [-5.6, 0, 5.6], z0: 0.9, z1: 2.95, color: SL_BLUE, pane: 0.3 },
  face: (body, tip, end) => {
    badge(body, tip, end, 1.38, 0.17);
    for (const y of [1, -1]) body.front(tip + end * 0.03, end, y * 1.02, y * 1.1, 0.95, 1.7, end > 0 ? LAMP : TAIL);
    body.front(tip + end * 0.03, end, -1.02, 1.02, 0.95, 1.02, end > 0 ? LAMP : TAIL);
    coupler(body, tip, end, 0.6);
  },
  top: roofBoxes(3.8, 1.8, LIGHT, [-0.22, 3], [0.22, 3]),
};

/** Commuter trains: silver white, the blue band at the roof sweeping down round the black windscreen. */
const X60: RailLook = {
  length: 17.8, width: 3.2, height: 4.1, floor: 0.6,
  bands: [[1, LIGHT], [1.45, WHITE], [2.95, WHITE], [3.15, WHITE], [3.5, [0.27, 0.53, 0.86]]],
  roof: LIGHT, edge: WHITE,
  nose: {
    length: 3.9, top: 1.95, width: 0.76, round: 0.5, sign: 0.34,
    paint: (side, roof, t) => (side === 4 ? [0.27, 0.53, 0.86] : side === 2 && t > 0.1 && t < 0.36 ? SCREEN : side >= 0 || roof < 2 ? WHITE : t > 0.24 ? SCREEN : LIGHT),
    cap: (side) => (side < 1 ? LIGHT : side < 2 ? WHITE : BLACK),
  },
  windows: [{ z0: 1.75, z1: 2.75, pane: 2.1 }],
  doors: { at: [-4.7, 4.7], z0: 1, z1: 3.1, color: [0.16, 0.42, 0.8], width: 1.7 },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.85, 1.18, 0.15);
    badge(body, tip, end, 1.5, 0.19);
    // The coupler's hatch, striped in yellow and black.
    body.box(Math.min(tip, tip + end * 0.14), Math.max(tip, tip + end * 0.14), 1.3, 0.62, 0.98, BLACK);
    for (let i = -2; i <= 2; i++) body.front(tip + end * 0.16, end, i * 0.24 - 0.06, i * 0.24 + 0.06, 0.66, 0.94, YELLOW);
  },
  top: roofBoxes(4.1, 1.9, SILVER, [-0.24, 3.2], [0.24, 3.2]),
};

const TRAM_DOORS: Omit<Door, "color"> = { z0: 0.45, z1: 2.75, frame: WHITE, pane: 0.1 };

/** Tvärbanan, Spårväg City and Lidingöbanan: SL blue with thin white lines, dark bulging front. */
const A35: RailLook = {
  length: 10.3, width: 2.65, height: 3.45, floor: 0.3,
  bands: [[0.85, SL_BLUE], [0.92, WHITE], [1.02, SL_BLUE], [1.09, WHITE], [2.9, SL_BLUE]],
  roof: LIGHT, edge: SL_BLUE,
  nose: {
    length: 2.5, top: 1.35, width: 0.66, round: 0.6, sign: 0.23,
    paint: (side, roof, t) => (side >= 0 && side < 4 ? SL_BLUE : side === 4 && t < 0.5 && t > 0.08 ? SCREEN : roof < 1 ? SL_BLUE : t > 0.15 ? SCREEN : SL_BLUE),
    cap: (side) => (side < 1 ? SL_BLUE : SCREEN),
  },
  windows: [{ z0: 1.25, z1: 2.6, pane: 1.9 }],
  doors: { ...TRAM_DOORS, at: [-1.4, 1.4], color: BLACK },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.62, 0.78);
    badge(body, tip, end, 1.02, 0.15);
    body.box(Math.min(tip, tip - end * 1.8), Math.max(tip, tip - end * 1.8), 1.7, 0.18, 0.4, DARK);
  },
  top: roofBoxes(3.45, 1.9, WHITE, [-0.18, 3], [0.2, 2.4]),
};

/** Nockebybanan's older trams have a steeper front. */
const A32: RailLook = {
  ...A35, length: 9.9,
  bands: [[0.85, SL_BLUE], [0.92, WHITE], [1.02, SL_BLUE], [1.09, SL_BLUE], [2.9, SL_BLUE]],
  nose: { ...A35.nose, length: 1.4, top: 1.3, width: 0.82, round: 0.45 },
};

/** Roslagsbanan's new trains: blue, with white covers along the roof. */
const X15P: RailLook = {
  length: 20, width: 2.6, height: 3.75, floor: 0.55,
  bands: [[1.05, SL_BLUE], [1.2, WHITE], [2.95, SL_BLUE], [3.2, SL_BLUE]],
  roof: SILVER, edge: SL_BLUE,
  nose: {
    length: 2, top: 1.75, width: 0.82, round: 0.45, sign: 0.23,
    paint: (side, roof, t) => (side === 2 && t > 0.1 && t < 0.5 ? SCREEN : side >= 0 || roof === 0 ? SL_BLUE : t > 0.18 ? SCREEN : SL_BLUE),
    cap: () => SL_BLUE,
  },
  windows: [{ z0: 1.6, z1: 2.7, pane: 2 }],
  doors: { at: [-5, 5], z0: 0.75, z1: 2.9, color: DARK, frame: WHITE, pane: 0.2 },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.8, 1.2);
    badge(body, tip, end, 1.42, 0.17);
    for (const y of [-0.6, 0.6]) for (let i = 0; i < 3; i++) body.box(Math.min(tip, tip + end * 0.12), Math.max(tip, tip + end * 0.12), 0.55, 0.62 + i * 0.13, 0.7 + i * 0.13, BLACK, y);
    coupler(body, tip, end);
  },
  top: roofBoxes(3.75, 2, WHITE, [-0.3, 4.5], [0.3, 4.5]),
};

/** Saltsjöbanan's angular 1970s cars: three windows in front, a headlight box on the roof. */
const C11: RailLook = {
  length: 17.6, width: 2.8, height: 3.75, floor: 0.6,
  bands: [[1.05, SL_BLUE], [1.2, WHITE], [3.1, SL_BLUE], [3.25, SL_BLUE]],
  roof: GREY, edge: SL_BLUE,
  nose: { length: 0.4, top: 3.55, width: 0.93, round: 0.3, paint: (side) => (side === 1 ? WHITE : SL_BLUE), cap: (side) => (side === 1 ? WHITE : SL_BLUE) },
  windows: [{ z0: 1.75, z1: 2.65, pane: 2, gap: 0.5 }],
  doors: { at: [-5, 0, 5], z0: 0.85, z1: 2.85, color: SL_BLUE, width: 1.3, pane: 0.5 },
  face: (body, tip, end) => {
    for (const y of [-0.82, 0, 0.82]) body.front(tip + end * 0.03, end, y - 0.36, y + 0.36, 1.85, 2.8, BLACK).front(tip + end * 0.05, end, y - 0.31, y + 0.31, 1.9, 2.75, SCREEN);
    badge(body, tip, end, 1.42, 0.24);
    lamps(body, tip, end, 0.95, 1.25);
    body.box(Math.min(tip - end * 0.3, tip - end * 1.3), Math.max(tip - end * 0.3, tip - end * 1.3), 1.1, 3.5, 3.95, DARK);
    lamps(body, tip - end * 0.3, end, 0.3, 3.78, 0.1);
    coupler(body, tip, end);
  },
  top: roofBoxes(3.75, 1.2, DARK, [-0.25, 1.6], [0, 1.6], [0.25, 1.6]),
};

/** SJ Regional's double-decker: silver, two rows of windows, a black oval front. */
const X40: RailLook = {
  length: 27, width: 2.95, height: 4.45, floor: 0.45,
  bands: [[1.05, SILVER], [2, SILVER], [2.65, SILVER], [3.6, DARK], [3.75, SILVER]],
  roof: SILVER,
  nose: {
    length: 3, top: 2.15, width: 0.78, round: 0.62, sign: 0.34,
    paint: (side, roof, t) => (side === 2 && t > 0.08 && t < 0.35 ? SCREEN : side >= 0 || roof === 0 ? SILVER : t > 0.25 ? BLACK : SILVER),
    cap: (side) => (side < 1 ? SILVER : BLACK),
  },
  windows: [{ z0: 1.15, z1: 1.85, pane: 2.1 }, { z0: 2.8, z1: 3.45, pane: 2.1, gap: 0.12 }],
  doors: { at: [-8, 8], z0: 0.6, z1: 2.6, color: GREY },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.95, 1.2, 0.14);
    body.box(Math.min(tip, tip + end * 0.45), Math.max(tip, tip + end * 0.45), 0.9, 0.7, 1.35, GREY);
  },
};

const MALAR_BLUE: RGB = [0.1, 0.3, 0.72];
/** Mälartåg's double-decker: white below, blue above, red door frames, blue front. */
const ER1: RailLook = {
  length: 26, width: 2.95, height: 4.55, floor: 0.45,
  bands: [[1.05, WHITE], [2, WHITE], [2.75, WHITE], [3.65, MALAR_BLUE], [3.8, MALAR_BLUE]],
  roof: GREY, edge: MALAR_BLUE,
  nose: {
    length: 2.6, top: 2.1, width: 0.82, round: 0.5, sign: 0.34,
    paint: (side, roof, t) => (side === 0 ? SILVER : side >= 1 && side < 3 && t < 0.3 ? WHITE : side >= 0 || roof < 2 ? MALAR_BLUE : t > 0.3 ? SCREEN : MALAR_BLUE),
    cap: (side) => (side === 0 ? SILVER : MALAR_BLUE),
  },
  windows: [{ z0: 1.2, z1: 1.8, pane: 2.2, gap: 0.5 }, { z0: 2.95, z1: 3.5, pane: 2.2, gap: 0.4 }],
  doors: { at: [-7, 7], z0: 0.6, z1: 2.6, color: WHITE, frame: RED },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.95, 1.4, 0.14);
    body.disc(tip + end * 0.03, end, 0, 1.6, 0.15, WHITE);
    body.box(Math.min(tip, tip + end * 0.35), Math.max(tip, tip + end * 0.35), 1.2, 0.55, 1, DARK);
  },
  top: roofBoxes(4.55, 1.8, DARK, [-0.3, 3.4], [0.3, 3.4]),
};

const LEMON: RGB = [0.92, 0.84, 0.12];
/** Arlanda Express: white with long yellow noses. */
const X3: RailLook = {
  length: 23, width: 3, height: 3.8, floor: 0.5,
  bands: [[1, SILVER], [1.5, WHITE], [2.75, WHITE], [3.2, WHITE]],
  roof: LIGHT, edge: WHITE,
  nose: {
    length: 5.4, top: 1.65, width: 0.66, round: 0.62,
    paint: (side, roof, t) => (side === 0 ? SILVER : side === 2 && t > 0.05 && t < 0.24 ? SCREEN : t < 0.12 ? WHITE : roof > 0 && t > 0.4 && t < 0.92 ? SCREEN : LEMON),
    cap: (side) => (side === 0 ? SILVER : LEMON),
  },
  windows: [{ z0: 1.65, z1: 2.55, pane: 2.2, gap: 0.12 }],
  doors: { at: [-6.5, 6.5], z0: 0.95, z1: 2.9, color: LEMON, pane: 0.3 },
  face: (body, tip, end) => {
    lamps(body, tip, end, 0.7, 1.25, 0.15);
    body.box(Math.min(tip, tip - end * 1), Math.max(tip, tip - end * 1), 1.6, 0.3, 0.55, DARK);
  },
  top: roofBoxes(3.8, 1.9, LIGHT, [-0.2, 3], [0.2, 3]),
};

/** SJ's X2000: grey steel, a black window band, a wedge nose with two windows. */
const X2000: RailLook = {
  length: 24, width: 3.05, height: 3.8, floor: 0.45,
  bands: [[1.55, SILVER], [2.75, DARK], [3.15, SILVER]],
  roof: SILVER,
  nose: {
    length: 4, top: 1.95, width: 0.78, round: 0.55,
    paint: (side, roof, t) => (side === 1 && t > 0.12 && t < 0.4 ? SCREEN : roof >= 1 && roof < 3 && t > 0.32 && t < 0.72 ? SCREEN : SILVER),
    cap: () => SILVER,
  },
  windows: [{ z0: 1.7, z1: 2.6, pane: 1.9, gap: 0.16 }],
  doors: { at: [-10.2, 10.2], z0: 0.7, z1: 2.8, color: GREY, width: 1, pane: 0.5 },
  face: (body, tip, end) => {
    body.front(tip + end * 0.02, end, -0.95, 0.95, 1.35, 1.6, BLACK);
    lamps(body, tip, end, 0.72, 1.48, 0.1);
    body.disc(tip + end * 0.03, end, 0, 1.78, 0.12, WHITE);
    body.box(Math.min(tip, tip - end * 1.2), Math.max(tip, tip - end * 1.2), 1.9, 0.22, 0.5, GREY);
  },
  top: roofBoxes(3.8, 1.4, SILVER, [0, 4]),
};

const COAL: RGB = [0.13, 0.14, 0.17];
/** SJ InterCity's coaches. */
const COACH: RailLook = {
  length: 26.4, width: 3.05, height: 4.05, floor: 0.6,
  bands: [[1.3, COAL], [1.4, SILVER], [3.2, COAL]],
  roof: GREY, edge: DARK,
  nose: { length: 0.3, top: 3.95, width: 0.97, round: 0, paint: () => COAL, cap: () => COAL },
  windows: [{ z0: 1.8, z1: 2.7, pane: 1.9, gap: 0.55 }],
  doors: { at: [-12, 12], z0: 0.75, z1: 2.9, color: SILVER, width: 0.9, pane: 0.5 },
  face: (body, tip, end) => {
    lamps(body, tip, end, 1.1, 1.2);
    body.front(tip + end * 0.03, end, -0.5, 0.5, 0.8, 2.9, DARK);
  },
};

/** The Rc6 locomotive ahead of them: black and square, with a red plough. */
const rc6 = () => model((p) => {
  const { body } = p;
  const cab: Nose = { length: 0.7, top: 3.4, width: 0.95, round: 0.35, paint: (side, roof) => (side >= 0 || roof < 2 ? COAL : DARK), cap: () => COAL };
  shell(p, { x0: -7.1, x1: 7.1, width: 3, height: 3.95, floor: 1, bands: [[1.35, COAL], [3.3, COAL]], roof: DARK, front: cab, rear: cab });
  body.box(-6.8, 6.8, 2.6, 0.5, 1, BLACK);
  for (const x of [-5, -2.4, 2.4, 5]) body.wheels(x, 1.25, 0.6, RED);
  for (const end of [1, -1]) {
    const tip = end * 7.8;
    body.frustum([Math.min(tip, tip + end * 0.2), Math.max(tip, tip + end * 0.2), 2.6], [Math.min(tip, tip - end * 0.3), Math.max(tip, tip - end * 0.3), 2.8], 0.3, 0.95, RED);
    for (const y of [-0.65, 0.65]) body.front(tip + end * 0.03, end, y - 0.52, y + 0.52, 2.15, 3.05, SILVER).front(tip + end * 0.05, end, y - 0.46, y + 0.46, 2.2, 3, SCREEN);
    lamps(body, tip, end, 1.1, 1.6, 0.15);
    body.disc(tip + end * 0.03, end, 0, 1.7, 0.2, WHITE);
    // Buffers and yellow handrails.
    for (const y of [-0.88, 0.88]) body.box(Math.min(tip, tip + end * 0.55), Math.max(tip, tip + end * 0.55), 0.42, 1, 1.35, BLACK, y);
    body.pair(tip - 0.05, tip + 0.05, 0.06, 1.2, 2.1, YELLOW, 1.42);
    body.pair(end * 5.9 - 0.45, end * 5.9 + 0.45, 0.06, 2.1, 3, SCREEN, 1.5);
  }
  // Grilles along the sides.
  for (let x = -4.2; x <= 3.2; x += 1.3) body.pair(x, x + 1, 0.05, 2.35, 3, GREY, 1.51);
  body.box(-1.8, 2, 1.8, 3.9, 4.25, GREY);
  addPantograph(body, 3.95, -4.4);
  addPantograph(body, 3.95, 4.4);
});

/** The X2000's power car: no windows, but grilles, behind the nose. */
const x2000Power = () => railCar({ ...X2000, length: 17.7, windows: [], bands: [[1.55, SILVER], [2.75, SILVER], [3.15, SILVER]],
  top: (body) => {
    for (let x = -6; x < 3; x += 1.5) for (let i = 0; i < 4; i++) body.pair(x, x + 1.2, 0.05, 1.8 + i * 0.25, 1.92 + i * 0.25, GREY, 1.53);
  },
}, "front", true, []);

// --- Buses -----------------------------------------------------------------

const BUS_W = 2.55;

/** A low-floor city bus: painted below and on the roof, black round the windows, a white line low on the sides. */
function bus(p: Parts, x0: number, x1: number, paint: RGB, doorsAt: number[], wheelsAt: number[], front: boolean, rear: boolean): void {
  const { body } = p;
  const half = BUS_W / 2;
  const nose: Nose = {
    length: 0.55, top: 1.15, width: 0.93, round: 0.72,
    // A tall windscreen, with the black panel of the destination sign above.
    paint: (side, roof, t) => (side >= 0 && side < 4 ? paint : side === 4 ? (t < 0.7 ? SCREEN : BLACK) : side === 5 || roof === 0 ? BLACK : t < 0.08 ? paint : t < 0.34 ? BLACK : SCREEN),
    cap: (side) => (side >= 4 ? SCREEN : paint),
  };
  const tail: Nose = { length: 0.22, top: 2.78, width: 0.96, round: 0.5, paint: (side) => (side === 1 ? WHITE : paint), cap: (side) => (side === 1 ? WHITE : paint) };
  const [a, b] = [x0 + (rear ? tail.length : 0), x1 - (front ? nose.length : 0)];
  shell(p, {
    x0: a, x1: b, width: BUS_W, height: 3.02, floor: 0.3,
    bands: [[0.62, paint], [0.74, WHITE], [0.8, paint], [1.12, paint], [2.5, BLACK], [2.72, paint]],
    roof: paint, front: front ? nose : undefined, rear: rear ? tail : undefined,
  });
  // Windows between the doors on the right, all the way on the left.
  const stops = [a, ...doorsAt.flatMap((x) => [x + 0.75, x - 0.75]), b].sort((m, n) => m - n);
  const row = (from: number, to: number, y: number) => {
    const count = Math.max(1, Math.round((to - from) / 1.5));
    for (let i = 0; i < count; i++) p.glass.pane(from + ((to - from) * i) / count + 0.05, from + ((to - from) * (i + 1)) / count - 0.05, 1.2, 2.42, y, GLASS);
  };
  row(a + 0.15, b - 0.1, half + 0.03);
  for (let i = 0; i < stops.length; i += 2) if (stops[i + 1]! - stops[i]! > 0.6) row(stops[i]! + 0.1, stops[i + 1]! - 0.1, -half - 0.03);
  for (const x of doorsAt) door(p, x, half, { z0: 0.34, z1: 2.5, color: BLACK, width: 1.4, sides: [-1], pane: 0.05 });
  for (const x of wheelsAt) {
    // Wheel arches.
    for (const y of [half + 0.02, -half - 0.02]) body.pane(x - 0.62, x + 0.62, 0.3, 1.08, y, BLACK);
    body.wheels(x, half + 0.03, 0.48, SILVER);
  }
  if (front) {
    const tip = x1;
    body.box(tip - 0.42, tip - 0.28, 1.75, 2.5, 2.8, BLACK);
    body.front(tip - 0.27, 1, -0.75, 0.75, 2.54, 2.75, AMBER);
    for (const y of [-0.88, 0.88]) {
      body.box(tip - 0.12, tip + 0.03, 0.46, 0.62, 0.84, BLACK, y);
      body.disc(tip + 0.05, 1, y - 0.1, 0.73, 0.09, LAMP).disc(tip + 0.05, 1, y + 0.1, 0.73, 0.09, LAMP);
    }
    badge(body, tip, 1, 0.92, 0.14);
    body.front(tip + 0.02, 1, -0.28, 0.28, 0.4, 0.52, WHITE);
    // Mirrors on arms.
    body.pair(tip - 0.2, tip + 0.22, 0.05, 2.5, 2.56, BLACK, half + 0.02).pair(tip + 0.12, tip + 0.24, 0.2, 1.95, 2.45, BLACK, half + 0.06);
  }
  if (rear) {
    const back = x0;
    body.front(back - 0.02, -1, -0.95, 0.95, 1.75, 2.45, BLACK);
    p.glass.front(back - 0.04, -1, -0.88, 0.88, 1.8, 2.4, GLASS);
    body.front(back - 0.03, -1, -0.3, 0.3, 2.52, 2.7, AMBER);
    for (let i = 0; i < 4; i++) body.front(back - 0.02, -1, -0.8, 0.8, 0.92 + i * 0.17, 1.02 + i * 0.17, DARK);
    for (const y of [-1.06, 1.06]) {
      body.front(back - 0.02, -1, y - 0.1, y + 0.1, 0.8, 1.72, BLACK);
      body.disc(back - 0.04, -1, y, 1, 0.085, TAIL).disc(back - 0.04, -1, y, 1.24, 0.085, TAIL).disc(back - 0.04, -1, y, 1.48, 0.085, AMBER);
    }
    body.front(back - 0.02, -1, -0.27, 0.27, 0.4, 0.52, WHITE);
  }
}

/** The long cover over a bus's gas tanks or batteries. */
function busCover(body: Shape, x0: number, x1: number, paint: RGB): void {
  body.frustum([x0, x1, 2.15], [x0 + 0.5, x1 - 0.5, 1.85], 2.95, 3.36, paint);
  for (let x = x0 + 1; x < x1 - 1; x += 1.1) body.box(x, x + 0.08, 1.8, 3.36, 3.38, DARK);
}

const redBus = () => model((p) => {
  bus(p, -6, 6, SL_RED, [4.85, 0.4, -4.3], [3.3, -2.6], true, true);
  busCover(p.body, -1.6, 4.4, SL_RED);
  p.body.box(-5, -3.2, 1.5, 3, 3.2, DARK).box(-2.7, -2.1, 0.7, 3, 3.1, LIGHT);
});

const blueBusFront = () => model((p) => {
  bus(p, -5.3, 5.3, SL_BLUE, [4.15, -0.4], [2.6, -3.1], true, false);
  busCover(p.body, -2.6, 3.8, SL_BLUE);
  // The bellows of the joint, ribbed.
  for (let i = 0; i < 7; i++) p.body.box(-5.42 - i * 0.2, -5.27 - i * 0.2, BUS_W - 0.1 - (i % 2) * 0.14, 0.45, 2.95 - (i % 2) * 0.07, i % 2 ? GREY : SILVER);
});

const blueBusRear = () => model((p) => {
  bus(p, -3.5, 3.5, SL_BLUE, [1.9], [-0.4], false, true);
  busCover(p.body, -2.4, 2.4, SL_BLUE);
});

// --- Boats and ships -------------------------------------------------------

interface BoatHull {
  length: number;
  width: number;
  /** Height of the deck amidships, and how much it rises at the bow. */
  deck: number;
  sheer?: number;
  /** Share of the length where the bow narrows, how far it leans forward, and how blunt it is. */
  bow: number;
  rake: number;
  blunt?: number;
  /** Colors from the water up, each reaching a height amidships; the last is the deck's edge. */
  bands: [number, RGB][];
  floorColor: RGB;
  /** Both ends alike. */
  doubleEnded?: boolean;
}

/** A hull whose sides flare out from the waterline and close in a raked bow. */
function boatHull({ body }: Parts, h: BoatHull): void {
  const { length, width, deck, sheer = 0, bow, rake, blunt = 0.04, bands, doubleEnded } = h;
  const heights = [0, ...bands.map(([z]) => z)];
  const n = bands.length;
  const stations: number[] = [];
  const steps = 10;
  if (doubleEnded) for (let i = 0; i < steps; i++) stations.push((bow * i) / steps);
  else stations.push(0, 0.03, 0.12);
  for (let i = 0; i <= steps; i++) stations.push(1 - bow + (bow * i) / steps);
  const rows = stations.map((s): Vec[] => {
    const toBow = Math.max(0, (s - 1 + bow) / bow);
    const toStern = doubleEnded ? Math.max(0, (bow - s) / bow) : 0;
    const end = Math.max(toBow, toStern);
    const plan = doubleEnded || s > 0.12 ? mix(blunt, 1, (1 - end ** 2.1) ** 0.85) : mix(0.86, 1, Math.min(1, s / 0.12));
    const side = heights.map((z): [number, number, number] => {
      const f = z / deck;
      const lean = rake * (1 - f) * end ** 2 * (toStern > 0 ? -1 : 1);
      return [(s - 0.5) * length - lean, (width / 2) * plan * mix(0.84 - 0.25 * end, 1, f ** 0.7), z + sheer * f * end ** 2];
    });
    return [
      ...side.map(([x, y, z]): Vec => [x, -y, z]),
      ...side.reverse().map(([x, y, z]): Vec => [x, y, z]),
    ];
  });
  skin(body, rows, (band) => (band === n ? h.floorColor : bands[Math.min(band, 2 * n - band)]![1]));
  for (const [row, out] of [[rows[0]!, -1], [rows[rows.length - 1]!, 1]] as const) {
    for (let i = 0; i < n; i++) body.face([row[i]!, row[2 * n + 1 - i]!, row[2 * n - i]!, row[i + 1]!], [out, 0, 0], bands[i]![1]);
  }
}

interface House {
  x0: number;
  x1: number;
  width: number;
  z: number;
  height: number;
  color?: RGB;
  /** How far the front and back lean in at the top (negative leans out, like a bridge). */
  lean?: number;
  leanBack?: number;
  /** Window height as shares of the wall, spacing and gap; none if left out. */
  windows?: [number, number, number, number];
  /** Panes in the front wall, and the back one. */
  screen?: number;
  /** How far the roof reaches out. */
  eaves?: number;
}

/** A deckhouse: windows along the sides, a row of panes in front, a thin roof. */
function house(p: Parts, h: House): void {
  const { x0, x1, width, z, height, color = WHITE, lean = 0.4, leanBack = 0, windows, screen = 0, eaves = 0.25 } = h;
  const { body, glass } = p;
  body.frustum([x0, x1, width], [x0 + leanBack, x1 - lean, width], z, z + height, color);
  body.box(x0 + leanBack - eaves, x1 - lean + eaves, width + eaves * 1.4, z + height, z + height + 0.14, color);
  if (!windows) return;
  const [low, high, pane, gap] = windows;
  const [z0, z1] = [z + height * low, z + height * high];
  windowRow(p, x0 + leanBack + 0.3, x1 - Math.max(lean, 0) - 0.3, width / 2, z0, z1, pane, gap);
  for (const end of [1, -1]) {
    const [foot, slope] = end > 0 ? [x1, lean] : [x0, leanBack];
    const n = unit([height * end, 0, slope])!;
    const w = (width - 0.5) / screen;
    for (let i = 0; i < screen; i++) {
      const y = -width / 2 + 0.25 + i * w;
      const corners = (inset: number, out: number): Vec[] => {
        const at = (f: number) => foot + end * (0.05 + out - slope * f);
        return [[at(low), y + inset, z0], [at(low), y + w - inset, z0], [at(high), y + w - inset, z1], [at(high), y + inset, z1]];
      };
      // The middle one at the back is a door.
      const back = end < 0 && screen > 2 && i === Math.floor(screen / 2) && height > 2.15;
      if (back) body.face([[foot - 0.06, y + 0.1, z + 0.1], [foot - 0.06, y + w - 0.1, z + 0.1], ...corners(0.1, 0.01).slice(2)], n, GREY);
      body.face(corners(0.02, 0.02), n, BLACK);
      glass.face(corners(0.1, 0.05), n, GLASS);
    }
  }
}

/** A mast with crosstrees, radar and lamps. */
function mast(body: Shape, x: number, z: number, height: number, color: RGB = WHITE): void {
  body.tube(x, 0, 0.14, z, z + height, color, 0.07);
  body.box(x - 0.07, x + 0.07, height * 0.45, z + height * 0.55, z + height * 0.55 + 0.1, color);
  body.box(x + 0.1, x + 0.35, 1.5, z + height * 0.36, z + height * 0.36 + 0.16, LIGHT);
  body.box(x - 0.1, x + 0.1, 0.25, z + height * 0.8, z + height * 0.8 + 0.2, LAMP);
}

/** Waxholmsbolaget's boats: all white, rows of dark windows, thin yellow and blue lines, a sun deck aft. */
const archipelagoBoat = () => model((p) => {
  const { body } = p;
  boatHull(p, {
    length: 38, width: 8.6, deck: 2.5, sheer: 1.3, bow: 0.34, rake: 3.2,
    bands: [[0.3, NAVY], [1.9, WHITE], [2.05, YELLOW], [2.2, NAVY], [2.5, WHITE]], floorColor: TEAK,
  });
  house(p, { x0: -15.5, x1: 10.5, width: 7.5, z: 2.5, height: 2.3, lean: 1.1, windows: [0.36, 0.8, 1.6, 0.35], screen: 5 });
  // Upper saloon forward, open deck with benches behind it.
  house(p, { x0: -4.5, x1: 8.6, width: 6.4, z: 4.94, height: 2.2, lean: 0.9, windows: [0.36, 0.8, 1.6, 0.35], screen: 4 });
  body.box(-15.4, -4.6, 7.2, 4.94, 5, TEAK).railing(-15.4, -4.7, 3.7, 4.94);
  for (let x = -14; x < -6; x += 1.7) body.pair(x, x + 0.45, 2.4, 5, 5.45, LIGHT, 1.75);
  // The bridge, its windows leaning out, with wings.
  house(p, { x0: 2.4, x1: 7.2, width: 5.2, z: 7.28, height: 2.1, lean: -0.45, windows: [0.45, 0.88, 1.2, 0.14], screen: 5, eaves: 0.4 });
  body.box(3.4, 5, 7.6, 7.28, 7.4, WHITE).railing(-4, 2.2, 3.1, 7.28);
  mast(body, 3.4, 9.5, 4.2);
  // Funnel in the company's colors, and life rafts.
  body.frustum([-3.4, -1.2, 1.7], [-3.8, -1.9, 1.4], 7.28, 9.2, YELLOW).frustum([-3.8, -1.9, 1.4], [-3.9, -2.1, 1.3], 9.2, 9.8, NAVY);
  for (const x of [-0.4, 0.9]) body.pair(x, x + 1, 0.7, 7.4, 8, WHITE, 2.6).pair(x + 0.45, x + 0.55, 0.74, 7.4, 8.02, ORANGE, 2.6);
  // Bow: railings, the boarding gangway and a black fender.
  body.railing(10.6, 14.4, 3.1, 3.1).box(11, 16.6, 1.1, 3.6, 3.75, SILVER);
  body.box(17.6, 18.9, 1.3, 2.3, 3.6, BLACK);
  body.pair(-10, -9.3, 0.12, 5.2, 5.9, ORANGE, 3.78);
  body.box(-18.4, -18.3, 0.08, 2.5, 5.2, LIGHT).box(-19.8, -18.4, 0.05, 4.2, 5.1, SL_BLUE).box(-19.8, -18.4, 0.07, 4.55, 4.75, YELLOW);
});

/** The commuter boats: blue hull, white house with one long dark window, sun deck on top. */
const commuterBoat = () => model((p) => {
  const { body } = p;
  boatHull(p, {
    length: 25, width: 7, deck: 1.9, sheer: 0.5, bow: 0.3, rake: 1.4, blunt: 0.3,
    bands: [[0.25, BOOT_RED], [1.45, [0.1, 0.33, 0.66]], [1.9, WHITE]], floorColor: GREY,
  });
  house(p, { x0: -10.5, x1: 6.2, width: 6.3, z: 1.9, height: 2.3, lean: 0.9, leanBack: 0.5, windows: [0.35, 0.82, 2.4, 0.12], screen: 3 });
  body.pair(5.2, 6, 0.1, 2.1, 3.9, SL_BLUE, 3.1);
  // Sun deck behind the bridge.
  body.railing(-10, 1.2, 3, 4.34);
  for (let x = -9; x < 0; x += 1.6) body.pair(x, x + 0.45, 2, 4.34, 4.8, [0.2, 0.4, 0.66], 1.5);
  house(p, { x0: 1.6, x1: 5, width: 4, z: 4.34, height: 2, lean: -0.3, windows: [0.42, 0.88, 1.2, 0.14], screen: 4, eaves: 0.3 });
  mast(body, 2.4, 6.5, 3.2);
  // Foredeck for boarding over the bow.
  body.railing(6.6, 10.4, 2.4, 2.2).box(11.6, 12.7, 3, 1.2, 2.5, BLACK);
  body.pair(-3, -2.4, 0.12, 4.6, 5.2, ORANGE, 3.06);
  body.box(-11.9, -11.8, 0.08, 1.9, 4.6, LIGHT).box(-13, -11.9, 0.05, 3.8, 4.5, SL_BLUE).box(-13, -11.9, 0.07, 4.07, 4.23, YELLOW);
});

/** The Djurgården ferry: white, the same at both ends, a wheelhouse in the middle. */
const djurgardenFerry = () => model((p) => {
  const { body } = p;
  boatHull(p, {
    length: 32, width: 8.4, deck: 1.5, sheer: 0.3, bow: 0.34, rake: 1, blunt: 0.4, doubleEnded: true,
    bands: [[0.35, NAVY], [1.25, WHITE], [1.5, NAVY]], floorColor: GREY,
  });
  house(p, { x0: -11, x1: 11, width: 7.4, z: 1.5, height: 2.5, lean: 0.3, leanBack: 0.3, windows: [0.4, 0.82, 1.35, 0.5], screen: 3 });
  body.railing(-10, 10, 3.5, 4.14);
  for (let x = -8.6; x < 8; x += 1.6) if (Math.abs(x) > 3) body.pair(x, x + 0.45, 2.2, 4.14, 4.6, TEAK, 1.7);
  house(p, { x0: -2.4, x1: 2.4, width: 4.4, z: 4.14, height: 2.6, lean: -0.25, leanBack: -0.25, windows: [0.5, 0.9, 1.2, 0.14], screen: 4, eaves: 0.35 });
  body.pair(-2.3, 2.3, 0.06, 4.6, 4.8, YELLOW, 2.21).pair(-2.3, 2.3, 0.06, 4.8, 5, SL_BLUE, 2.21);
  mast(body, 0, 6.9, 3.4);
  for (const end of [-1, 1]) {
    body.railing(Math.min(end * 11.4, end * 14.2), Math.max(end * 11.4, end * 14.2), 2.6, 1.6);
    body.box(Math.min(end * 15, end * 16.2), Math.max(end * 15, end * 16.2), 3.4, 0.9, 1.9, BLACK);
  }
});

const CAR_PAINTS: RGB[] = [SL_RED, WHITE, DARK, [0.13, 0.24, 0.42], SILVER, LIGHT, GREY];

/** A parked car, facing forward. */
function parkedCar({ body, glass }: Parts, x: number, y: number, z: number, paint: RGB): void {
  body.frustum([x - 2.1, x + 2.1, 1.78], [x - 2, x + 1.9, 1.7], z + 0.3, z + 0.95, paint, y);
  glass.frustum([x - 1.6, x + 0.9, 1.6], [x - 1.1, x + 0.2, 1.35], z + 0.95, z + 1.42, GLASS, y);
  body.box(x - 1.1, x + 0.2, 1.36, z + 1.42, z + 1.48, paint, y);
  for (const dx of [-1.3, 1.3]) for (const side of [-0.8, 0.8]) body.box(x + dx - 0.32, x + dx + 0.32, 0.2, z, z + 0.62, BLACK, y + side);
  body.box(x + 1.95, x + 2.12, 1.5, z + 0.6, z + 0.75, LAMP, y).box(x - 2.13, x - 2, 1.5, z + 0.65, z + 0.8, TAIL, y);
}

/** Trafikverket's road ferries: yellow, a gantry over the ramp at each end, the wheelhouse on a tower at one side. */
/** With a bus aboard, the middle lane is kept free for it. */
const roadFerry = (withBus = false) => model((p) => {
  const { body } = p;
  boatHull(p, {
    length: 60, width: 13, deck: 2.4, bow: 0.2, rake: 2.4, blunt: 0.62, doubleEnded: true,
    bands: [[0.6, BLACK], [2.4, YELLOW]], floorColor: [0.3, 0.33, 0.34],
  });
  for (const y of [-3.9, -1.3, 1.3, 3.9]) body.box(-25, 25, 0.12, 2.4, 2.43, WHITE, y);
  // Bulwarks with openings, and red handrails inside.
  for (let x = -22; x < 22; x += 7.4) body.pair(x, x + 7, 0.3, 2.4, 3.7, YELLOW, 6.2).pair(x + 0.8, x + 6.2, 0.34, 2.9, 3.3, [0.78, 0.55, 0.05], 6.2);
  for (const end of [-1, 1]) {
    const span = (a: number, b: number, w: number): Vec => [Math.min(end * a, end * b), Math.max(end * a, end * b), w];
    // The ramp, raised, and the gantry that lifts it.
    body.frustum(span(28.6, 29, 7), span(32, 32.4, 7), 2.3, 4.6, DARK);
    for (const y of [-5.4, 5.4]) body.frustum(span(22.5, 23.7, 0.7), span(25.4, 26.3, 0.7), 2.4, 9.4, YELLOW, y);
    body.box(Math.min(end * 25.3, end * 26.4), Math.max(end * 25.3, end * 26.4), 11.6, 9.2, 10, YELLOW);
    for (const y of [-3, 0, 3]) body.front(end * 25.2, -end, y - 0.6, y + 0.6, 9.3, 9.9, [0.12, 0.3, 0.62]);
    body.tube(end * 25.8, 0, 0.13, 10, 14.5, YELLOW, 0.06);
  }
  // Tower and wheelhouse on the left, with a walkway across to the right.
  body.box(-5, 5, 2.1, 2.4, 7, YELLOW, 5.4);
  for (const x of [-3, 0, 3]) p.glass.pane(x - 0.5, x + 0.5, 4.8, 5.7, 6.5, GLASS);
  body.box(-3.4, 3.4, 12.6, 7, 7.3, YELLOW).box(-1.2, 1.2, 0.8, 2.4, 7, YELLOW, -5.9);
  house(p, { x0: -2.6, x1: 2.6, width: 5, z: 7.3, height: 2.4, color: YELLOW, lean: -0.35, leanBack: -0.35, windows: [0.42, 0.88, 1.3, 0.14], screen: 4, eaves: 0.5 });
  body.box(-0.8, 0.8, 1.6, 9.85, 10.2, WHITE);
  mast(body, 0, 9.9, 4.6, YELLOW);
  body.railing(-3.3, 3.3, 6.1, 7.3, YELLOW);
  for (const x of [-4.2, 4.2]) body.tube(x, 5.6, 0.36, 7, 10.6, BLACK);
  let n = 0;
  for (const y of [-2.6, 0, 2.6]) {
    for (let x = -19; x <= 19; x += 5.6) {
      // Not every place is taken.
      if (++n % 5 === 0 || (withBus && y === 0)) continue;
      parkedCar(p, x, y, 2.44, CAR_PAINTS[(n * 5) % CAR_PAINTS.length]!);
    }
  }
});

/** Ships are modelled 100 m long and stretched to the length they report. */
export const SHIP_MODEL_LENGTH = 100;

interface Livery {
  hull: RGB;
  /** The line along the hull, and the stripes on the house. */
  line: RGB;
  stripes: RGB | null;
  funnel: RGB;
  funnelTop: RGB;
}

/** A Baltic cruise ferry: white decks in steps, rows of cabin windows, orange lifeboats, a big funnel aft. */
const cruiseFerry = (livery: Livery) => () => model((p) => {
  const { body } = p;
  boatHull(p, {
    length: 100, width: 17, deck: 7.4, sheer: 1.8, bow: 0.27, rake: 7, blunt: 0.05,
    bands: [[0.6, BOOT_RED], [1, NAVY], [3.4, livery.hull], [3.9, livery.line], [7.4, livery.hull]], floorColor: LIGHT,
  });
  for (const z of [4.6, 6]) windowRow(p, -46, 21, 8.55, z, z + 0.6, 1.5, 0.75);
  let [x0, x1] = [-47, 31];
  for (let level = 0; level < 5; level++) {
    const z = 7.4 + level * 2.1;
    const width = 16.4 - level * 0.5;
    const boats = level === 1;
    house(p, { x0, x1, width: boats ? width - 2.4 : width, z, height: 1.96, lean: 1.3, leanBack: 0.4, windows: [0.32, 0.72, 1.6, level % 2 ? 0.35 : 0.7], screen: 9, eaves: 0.3 });
    if (livery.stripes && !boats) body.pair(x0 + 1, x1 - 1.6, 0.06, z + 1.55, z + 1.9, livery.stripes, width / 2 + 0.02);
    // Terraces at the stern, each with its railing.
    body.railing(x0, x0 + 3, width / 2 - 0.2, z, WHITE, 0.8);
    x0 += 2.6;
    x1 -= level < 3 ? 2.6 : 6;
  }
  // Lifeboats hang along the second deck.
  for (let x = -30; x <= 16; x += 7.6) {
    body.pair(x, x + 5.4, 1.7, 9.9, 10.7, ORANGE, 7.5).pair(x + 0.4, x + 5, 1.5, 10.7, 11.2, WHITE, 7.5);
  }
  // The bridge, wings out over the sides.
  house(p, { x0: 14, x1: 20.5, width: 17.8, z: 15.8, height: 2.1, lean: -0.4, windows: [0.4, 0.85, 1.5, 0.15], screen: 12, eaves: 0.4 });
  mast(body, 13, 18, 8);
  const top = 17.9;
  body.box(-30, 4, 12, top, top + 0.3, TEAK).railing(-30, 4, 6, top + 0.3);
  body.box(-12, -4, 5, top + 0.3, top + 0.6, [0.3, 0.68, 0.8]);
  body.frustum([-33, -20, 6.4], [-35, -25.5, 5], top, top + 6.4, livery.funnel)
    .frustum([-35, -25.5, 5], [-35.8, -27.5, 4.6], top + 6.4, top + 8.4, livery.funnelTop);
  for (const y of [-1, 1]) body.tube(-32, y, 0.5, top + 8.2, top + 9.6, BLACK, 0.45, -0.4);
  body.tube(-3, 3.2, 1.1, top, top + 2, WHITE).tube(8, -2.8, 0.9, top, top + 1.8, WHITE);
  // Foredeck: winches and a mast at the bow.
  body.box(34, 36, 5, 7.8, 8.8, LIGHT).tube(41, 0, 0.2, 8.4, 13, WHITE, 0.08);
});

/** The house aft on cargo ships and tankers, with bridge and funnel. */
function aftHouse(p: Parts, z: number, funnel: RGB): void {
  for (let level = 0; level < 4; level++) {
    house(p, { x0: -43 + level * 0.6, x1: -33.5 - level * 0.3, width: 12.5 - level * 0.8, z: z + level * 2.4, height: 2.26, lean: 0.1, windows: [0.35, 0.72, 1.9, 1.1], screen: 5 });
  }
  house(p, { x0: -40.5, x1: -34.5, width: 15, z: z + 9.6, height: 2.3, lean: -0.3, windows: [0.4, 0.86, 1.6, 0.16], screen: 9, eaves: 0.3 });
  p.body.frustum([-48, -44, 4.4], [-48, -44.8, 3.8], z, z + 10.5, funnel).box(-48.05, -44.6, 4.2, z + 7, z + 8.6, WHITE).tube(-46.4, 0, 0.6, z + 10.4, z + 12, BLACK);
  p.body.box(-48.4, -45, 1.8, z + 0.6, z + 2.4, ORANGE, 5);
  mast(p.body, -38, z + 12, 5);
  p.body.tube(42, 0, 0.25, z + 1, z + 8, WHITE, 0.1).box(38, 40, 4, z + 0.6, z + 1.6, GREY);
}

const cargoHull = (color: RGB, deck: RGB, height: number): BoatHull => ({
  length: 100, width: 16, deck: height, sheer: 2, bow: 0.17, rake: 4, blunt: 0.08,
  bands: [[1.5, BOOT_RED], [height - 0.4, color], [height, WHITE]], floorColor: deck,
});

/** Coasters: long hatch covers, two gantries and a house aft. */
const coaster = () => model((p) => {
  const { body } = p;
  boatHull(p, cargoHull([0.12, 0.25, 0.45], BOOT_RED, 6));
  aftHouse(p, 6, [0.12, 0.25, 0.45]);
  body.box(-31, 35, 12.6, 6, 7.6, LIGHT);
  for (let x = -30.6; x < 34; x += 5.4) {
    body.frustum([x, x + 5.1, 12.9], [x + 0.2, x + 4.9, 12.5], 7.6, 8.3, DECK_GREEN);
    for (const dx of [1.5, 3.4]) body.box(x + dx, x + dx + 0.15, 12.4, 8.3, 8.4, [0.15, 0.34, 0.26]);
  }
  body.pair(-24, -22.6, 0.5, 6, 10.4, YELLOW, 7).box(-24, -22.6, 14.4, 10.2, 10.9, YELLOW);
  body.railing(-31, 34, 7.6, 6);
});

/** Bigger cargo ships carry containers. */
const containerShip = () => model((p) => {
  const { body } = p;
  boatHull(p, cargoHull([0.14, 0.2, 0.28], DECK_GREEN, 6.4));
  aftHouse(p, 6.4, [0.12, 0.3, 0.6]);
  const paints: RGB[] = [SL_RED, [0.12, 0.3, 0.6], ORANGE, DECK_GREEN, LIGHT, BOOT_RED, YELLOW];
  let n = 0;
  for (let x = -30; x < 30; x += 6.7) {
    for (let row = 0; row < 6; row++) {
      n++;
      for (let level = 0; level < 2 + ((n * 7) % 5 > 1 ? 1 : 0) + ((n * 3) % 7 > 4 ? 1 : 0); level++) {
        const z = 6.8 + level * 2.3;
        const paint = paints[(n * 5 + level * 3 + row * 2) % paints.length]!;
        const y = (row - 2.5) * 2.4;
        body.box(x, x + 6.1, 2.25, z, z + 2.22, paint, y);
        // Door bars and ribs, where they can be seen.
        if (Math.abs(row - 2.5) > 2) for (let i = 1; i < 6; i++) body.pane(x + i, x + i + 0.12, z + 0.1, z + 2.1, Math.sign(y) * (Math.abs(y) + 1.15), DARK);
      }
    }
  }
});

/** Tankers: a green deck with pipes along it, a crane amidships. */
const tanker = () => model((p) => {
  const { body } = p;
  boatHull(p, cargoHull([0.6, 0.63, 0.66], DECK_GREEN, 6));
  aftHouse(p, 6, [0.12, 0.3, 0.6]);
  for (const y of [-1.4, -0.7, 0, 0.7, 1.4]) body.box(-32, 35, 0.3, 7, 7.3, y ? SILVER : [0.75, 0.6, 0.25], y);
  for (let x = -29; x < 34; x += 7) {
    body.box(x, x + 0.4, 4, 6, 7, DECK_GREEN);
    body.tube(x + 3, 4.6, 0.75, 6, 7.1, WHITE).tube(x + 3, -4.6, 0.75, 6, 7.1, WHITE);
    body.pair(x + 1, x + 1.3, 0.3, 6, 8.6, SILVER, 3);
  }
  // Catwalk, manifold and hose crane.
  body.box(-32, 35, 0.9, 8, 8.1, LIGHT, 2.4);
  for (const x of [0, 1, 2, 3]) body.box(x, x + 0.4, 14, 7.4, 7.8, SILVER);
  body.tube(5.4, 0, 0.6, 6, 12, WHITE).frustum([4.9, 5.9, 0.8], [15, 15.6, 0.5], 11.8, 14.4, WHITE);
  body.railing(-32, 36, 7.6, 6);
});

const front = (look: RailLook, doorsAt?: number[]) => () => railCar(look, "front", false, doorsAt);
const mid = (look: RailLook, pantograph = false, doorsAt?: number[]) => () => railCar(look, "none", pantograph, doorsAt);
const rear = (look: RailLook, doorsAt?: number[]) => () => railCar(look, "rear", false, doorsAt);

const MODELS = {
  c20Front: front(C20, [-3.8, 2.2]), c20Mid: mid(C20), c20Rear: rear(C20, [-2.2, 3.8]),
  c30Front: front(C30, [-5.6, 0, 4.6]), c30Mid: mid(C30), c30Rear: rear(C30, [-4.6, 0, 5.6]),
  x60Front: front(X60, [-4.7, 2.2]), x60Mid: mid(X60), x60Power: mid(X60, true), x60Rear: rear(X60, [-2.2, 4.7]),
  a35Front: front(A35, [-1.4]), a35Mid: mid(A35, true), a35Rear: rear(A35, [1.4]),
  a32Front: front(A32, [-0.6]), a32Mid: mid(A32, true, [0]), a32Rear: rear(A32, [0.6]),
  x15pFront: front(X15P), x15pMid: mid(X15P, true), x15pRear: rear(X15P),
  c11Front: front(C11), c11Rear: rear(C11), c11Mid: mid(C11, true),
  x40Front: front(X40), x40Mid: mid(X40, true), x40Rear: rear(X40),
  er1Front: front(ER1), er1Mid: mid(ER1), er1Power: mid(ER1, true), er1Rear: rear(ER1),
  x3Front: front(X3, [-6.5, 2.5]), x3Mid: mid(X3), x3Power: mid(X3, true), x3Rear: rear(X3, [-2.5, 6.5]),
  x2000Power, x2000Mid: mid(X2000), x2000Rear: rear(X2000, [10.2]),
  rc6, coachMid: mid(COACH), coachRear: rear(COACH),
  redBus, blueBusFront, blueBusRear,
  archipelagoBoat, commuterBoat, djurgardenFerry, coaster, containerShip, tanker,
  roadFerry: () => roadFerry(),
  roadFerryWithBus: () => roadFerry(true),
  vikingShip: cruiseFerry({ hull: WHITE, line: RED, stripes: null, funnel: RED, funnelTop: WHITE }),
  siljaShip: cruiseFerry({ hull: WHITE, line: NAVY, stripes: [0.16, 0.3, 0.6], funnel: WHITE, funnelTop: NAVY }),
  cruiseShip: cruiseFerry({ hull: WHITE, line: NAVY, stripes: null, funnel: WHITE, funnelTop: [0.16, 0.3, 0.6] }),
} satisfies Record<string, () => Model>;

export type ModelKey = keyof typeof MODELS;

const built = new Map<ModelKey, Model>();

/** Models are built the first time they're needed. */
export function getModel(key: ModelKey): Model {
  let found = built.get(key);
  if (!found) built.set(key, (found = MODELS[key]()));
  return found;
}
