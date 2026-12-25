// What the elevation model is too coarse for by the water in the middle of the city:
// the quays, level out to a wall at the shoreline (scripts/quays.py), the walls between
// the levels of Slussen, the palace and Sergels torg with their stairs (scripts/rebuilt.py), and the mouths of its bus terminal in the rock
// along Stadsgårdsleden.
import { SolidPolygonLayer } from "@deck.gl/layers";
import type { Light } from "./daylight";
import { groundRise, groundScale, heightAt } from "./ground";
import { TERMINAL_FLOOR, TERMINAL_WAYS } from "./tunnels";

type Point = [number, number];
type Corner = [number, number, number];
type Part = "paving" | "granite" | "wall" | "street" | "concrete" | "roof" | "dark" | "glass" | "frame" | "black" | "white";
interface Face {
  polygon: Corner[];
  part: Part;
  /** How much lighter or darker than the rest. */
  shade?: number;
}

const M_LAT = 111_320;
const M_LON = 56_800;
/** Walls go down to here: under the sea, as the water is drawn at its level. */
const WALL_TO_M = -1;

const quays: Face[] = [];

/** Along the walls people could fall from there is a railing: how high, its posts' distance, and the drop it's there for. */
const RAILING = { high: 1.1, every: 2, drop: 2 };
/** Where the roads and the railway go in under Slussen: from left to right as seen from outside, with the road's height and the number of openings. A low one is under the metro. */
interface Mouth { left: Point; right: Point; foot: number; openings: number; low?: boolean }
const TUNNELS: Mouth[] = [
  // Stadsgårdsleden, in the east and in the west.
  { left: [18.073385, 59.320241], right: [18.073511, 59.320300], foot: 2.35, openings: 2 },
  { left: [18.070680, 59.320999], right: [18.070731, 59.320921], foot: 2.35, openings: 2, low: true },
  // Söderledstunneln with its exit, the railway beside it, and the way in from Söder Mälarstrand.
  { left: [18.068700, 59.320500], right: [18.068194, 59.320439], foot: 10.9, openings: 3 },
  { left: [18.068159, 59.320436], right: [18.067976, 59.320414], foot: 8.5, openings: 1 },
  { left: [18.068925, 59.320543], right: [18.068808, 59.320533], foot: 5.9, openings: 1 },
  // The railway under Riddarholmen, in the south and in the north.
  { left: [18.065614, 59.324523], right: [18.065776, 59.324557], foot: 0.6, openings: 1 },
  { left: [18.064663, 59.325585], right: [18.064517, 59.325535], foot: 0.9, openings: 1 },
];
const TUNNEL = { opening: 4.7, frame: 0.9 };
const LOW_TUNNEL = { opening: 2.7, frame: 0.35 };
/** Its lanes in the west, which the map has in a tunnel already. */
const LANES: { half: number; line: Point[] }[] = [
  { half: 2.1, line: [[18.070068, 59.320997], [18.070664, 59.320977]] },
  { half: 2.1, line: [[18.070121, 59.320943], [18.07069, 59.320932]] },
];

/** A quay's paving lies this much over the ground, whose footpaths would come through it here and there. */
const CLEAR_M = 0.3;

/** Södermalmstorg goes on over the roof of the metro's mouth (stations.ts). */
const SQUARE: Face = { part: "paving", polygon: [[18.070805, 59.320907, 13.23], [18.070450, 59.320763, 13.23], [18.070615, 59.320656, 13.23], [18.070971, 59.320800, 13.23]] };

/** Blocks of stone, or panels of concrete: how long and high, and how much they differ in shade. */
const BLOCKS = { granite: { long: 2.6, high: 0.85, differ: 0.13 }, wall: { long: 3.6, high: 2.3, differ: 0.07 } };

/** The face of a wall in blocks, every other row half a block along. */
function buildFace(part: "granite" | "wall", a: Corner, b: Corner, footA: number, footB: number, shade = 1): void {
  const { long, high, differ } = BLOCKS[part];
  const length = Math.hypot((b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT);
  const rows = Math.max(1, Math.round(Math.max(a[2] - footA, b[2] - footB) / high));
  const columns = Math.max(1, Math.round(length / long));
  const at = (along: number, down: number): Corner => {
    const top = a[2] + (b[2] - a[2]) * along;
    return [a[0] + (b[0] - a[0]) * along, a[1] + (b[1] - a[1]) * along, top + (footA + (footB - footA) * along - top) * down];
  };
  for (let row = 0; row < rows; row++) {
    const cuts = [0, ...Array.from({ length: columns }, (_, n) => (n + (row % 2 ? 0.5 : 1)) / columns).filter((f) => f < 1), 1];
    cuts.slice(1).forEach((to, n) => {
      const from = cuts[n]!;
      const v = Math.sin((a[0] + from * 1e-3) * 91_273 + a[1] * 47_111 + row * 12.9) * 43_758.5;
      quays.push({ part, shade: shade * (1 + differ * (v - Math.floor(v) - 0.5)), polygon: [at(from, row / rows), at(to, row / rows), at(to, (row + 1) / rows), at(from, (row + 1) / rows)] });
    });
  }
}

const between = (a: Corner, b: Corner, f: number): Corner => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];

/** The paving along a wall in big slabs, two by two, that differ a little in shade. */
function pave(wallA: Corner, wallB: Corner, landB: Corner, landA: Corner): void {
  for (const [from, to] of [[0, 0.5], [0.5, 1]] as const) {
    const [a, b, c, d] = [between(wallA, wallB, from), between(wallA, wallB, to), between(landA, landB, to), between(landA, landB, from)];
    for (const [near, far] of [[0, 0.5], [0.5, 1]] as const) {
      const v = Math.sin(a[0] * 91_273 + a[1] * 47_111 + near * 31.7) * 43_758.5;
      quays.push({ part: "paving", shade: 1 + 0.05 * (v - Math.floor(v) - 0.5), polygon: [between(a, d, near), between(b, c, near), between(b, c, far), between(a, d, far)] });
    }
  }
}

/** A wall with its top, from rows of where it stands, where its top ends behind it, and the heights of its top and foot. */
function buildWall(row: number[], part: "granite" | "wall", railed: boolean): void {
  const edges = Array.from({ length: row.length / 6 }, (_, n) => {
    const [x, y, u, v, top, foot] = row.slice(n * 6, n * 6 + 6) as [number, number, number, number, number, number];
    return { wall: [x, y] as Point, land: [u, v] as Point, top, foot };
  });
  edges.slice(1).forEach((b, n) => {
    const a = edges[n]!;
    pave([...a.wall, a.top], [...b.wall, b.top], [...b.land, b.top - 0.08], [...a.land, a.top - 0.08]);
    const [east, north] = [(b.wall[0] - a.wall[0]) * M_LON, (b.wall[1] - a.wall[1]) * M_LAT];
    // Lighter towards the sun in the south-west, so that corners show.
    const shade = 1 + (0.09 * (north - east)) / (Math.hypot(east, north) * Math.SQRT2 || 1);
    buildFace(part, [...a.wall, a.top], [...b.wall, b.top], a.foot, b.foot, shade);
    if (!railed || Math.min(a.top - a.foot, b.top - b.foot) < RAILING.drop) return;
    const length = Math.hypot((b.wall[0] - a.wall[0]) * M_LON, (b.wall[1] - a.wall[1]) * M_LAT);
    const at = (along: number, up: number): Corner => {
      const f = along / length;
      return [a.wall[0] + (b.wall[0] - a.wall[0]) * f, a.wall[1] + (b.wall[1] - a.wall[1]) * f, a.top + (b.top - a.top) * f + up];
    };
    for (const up of [0.4, 0.75, RAILING.high]) quays.push({ part: "frame", polygon: [at(0, up - 0.06), at(length, up - 0.06), at(length, up), at(0, up)] });
    for (let along = 0; along < length; along += RAILING.every) quays.push({ part: "frame", polygon: [at(along, 0), at(along + 0.08, 0), at(along + 0.08, RAILING.high), at(along, RAILING.high)] });
  });
}

/** How far down the walls around a landing go. */
const LANDING_M = 6.5;

/** Shops behind glass, set in below the edge of the street: the glass' pillars, and the height of the edge. */
const FRONT = { every: 4.2, pillar: 0.5, edge: 0.95, out: 0.12 };

/** The wall under a street with shops behind it, from the same rows as buildWall. */
function buildFront(row: number[]): void {
  buildWall(row, "wall", true);
  for (let n = 6; n < row.length; n += 6) {
    const [ax, ay, , , topA, footA, bx, by, , , topB, footB] = row.slice(n - 6, n + 6) as [number, number, number, number, number, number, number, number, number, number, number, number];
    const [east, north] = [(bx - ax) * M_LON, (by - ay) * M_LAT];
    const length = Math.hypot(east, north);
    if (length < 0.5) continue;
    /** How far along, out from the wall, and how far from its foot to its top. */
    const at = (along: number, out: number, up: (top: number, foot: number) => number): Corner => {
      const f = along / length;
      return [ax + (bx - ax) * f - (north / length) * out / M_LON, ay + (by - ay) * f + (east / length) * out / M_LAT, up(topA + (topB - topA) * f, footA + (footB - footA) * f)];
    };
    const face = (part: Part, from: number, to: number, out: number, low: (top: number, foot: number) => number, high: (top: number, foot: number) => number) =>
      quays.push({ part, polygon: [at(from, out, low), at(to, out, low), at(to, out, high), at(from, out, high)] });
    const [foot, edge, top] = [(_: number, foot: number) => foot, (top: number) => top - FRONT.edge, (top: number) => top];
    face("glass", 0, length, FRONT.out, foot, edge);
    face("concrete", 0, length, FRONT.out * 2, edge, top);
    const pillars = Math.max(1, Math.round(length / FRONT.every));
    for (let p = 0; p < pillars; p++) {
      const middle = ((p + 0.5) / pillars) * length;
      face("concrete", Math.max(0, middle - FRONT.pillar / 2), Math.min(length, middle + FRONT.pillar / 2), FRONT.out * 2, foot, edge);
    }
  }
}

/** Stairs, or a ramp if it has no steps: the foot's left and right end and its height, the top's, and the number of steps. */
function buildSteps(row: number[]): void {
  const [ax, ay, bx, by, low, cx, cy, dx, dy, high, count] = row as [number, number, number, number, number, number, number, number, number, number, number];
  const pieces = count || 8;
  /** The left or the right edge, that far up. */
  const at = (right: boolean, f: number, z: number): Corner => right ? [bx + (dx - bx) * f, by + (dy - by) * f, z] : [ax + (cx - ax) * f, ay + (cy - ay) * f, z];
  for (let n = 0; n < pieces; n++) {
    const [from, to] = [n / pieces, (n + 1) / pieces];
    const height = (f: number) => low + (high - low) * f;
    const [near, far] = count ? [height(to), height(to)] : [height(from), height(to)];
    quays.push({ part: "paving", shade: count ? 1 : 0.94 + 0.03 * (n % 2), polygon: [at(false, from, near), at(true, from, near), at(true, to, far), at(false, to, far)] });
    if (count) quays.push({ part: "granite", shade: 1.08, polygon: [at(false, from, height(from)), at(true, from, height(from)), at(true, from, near), at(false, from, near)] });
    for (const right of [false, true]) quays.push({ part: "granite", shade: right ? 0.95 : 1.03, polygon: [at(right, from, low - 0.6), at(right, to, low - 0.6), at(right, to, far), at(right, from, near)] });
  }
  if (count) return;
  for (const right of [false, true]) {
    for (const up of [0.5, RAILING.high]) quays.push({ part: "frame", polygon: [at(right, 0, low + up - 0.06), at(right, 1, high + up - 0.06), at(right, 1, high + up), at(right, 0, low + up)] });
  }
}

/** A glass front on a house, floor by floor between bands of concrete: a line with the ground's height at each point, and the roof's. */
function buildFacade({ line, top, floors }: { line: number[]; top: number; floors: number }): void {
  for (let n = 3; n < line.length; n += 3) {
    const [ax, ay, footA, bx, by, footB] = line.slice(n - 3, n + 3) as [number, number, number, number, number, number];
    const face = (part: Part, from: number, to: number, low: number, high: number, shade?: number) => {
      const at = (f: number, level: number): Corner => {
        const foot = footA + (footB - footA) * f;
        // The street slopes, the floors don't.
        return [ax + (bx - ax) * f, ay + (by - ay) * f, level ? base + ((top - base) * level) / floors : foot - 0.5];
      };
      quays.push({ part, ...(shade && { shade }), polygon: [at(from, low), at(to, low), at(to, high), at(from, high)] });
    };
    const base = Math.min(...line.filter((_, i) => i % 3 === 2));
    const panes = Math.max(1, Math.round(Math.hypot((bx - ax) * M_LON, (by - ay) * M_LAT) / 3.2));
    for (let floor = 0; floor < floors; floor++) {
      for (let pane = 0; pane < panes; pane++) {
        const v = Math.sin(pane * 12.9 + floor * 78.2 + n) * 43_758.5;
        face("glass", (pane + 0.04) / panes, (pane + 0.96) / panes, floor, floor + 0.84, 0.88 + 0.24 * (v - Math.floor(v)));
      }
      face("concrete", 0, 1, floor + 0.84, floor + 1, 1.04);
    }
  }
}

/** A road's openings in the wall, just in front of it. */
function buildTunnel({ left, right, foot, openings, low }: Mouth): void {
  const { opening, frame } = low ? LOW_TUNNEL : TUNNEL;
  const [east, north] = [(right[0] - left[0]) * M_LON, (right[1] - left[1]) * M_LAT];
  const length = Math.hypot(east, north);
  const at = (along: number, out: number, up: number): Corner => [
    left[0] + (east * along + north * out) / length / M_LON,
    left[1] + (north * along - east * out) / length / M_LAT,
    foot + up,
  ];
  const box = (from: number, to: number, low: number, high: number) => {
    quays.push({ part: "concrete", polygon: [at(from, 0.5, low), at(to, 0.5, low), at(to, 0.5, high), at(from, 0.5, high)] });
    quays.push({ part: "concrete", polygon: [at(from, 0.5, high), at(to, 0.5, high), at(to, -0.5, high), at(from, -0.5, high)] });
  };
  quays.push({ part: "dark", polygon: [at(0, 0.2, -0.5), at(length, 0.2, -0.5), at(length, 0.2, opening), at(0, 0.2, opening)] });
  for (let n = 0; n <= openings; n++) {
    const middle = (length * n) / openings;
    const [from, to] = n === 0 ? [-frame, 0] : n === openings ? [length, length + frame] : [middle - 0.4, middle + 0.4];
    box(from, to, -0.5, opening);
  }
  box(-frame, length + frame, opening, opening + frame);
}

export async function loadQuays(): Promise<void> {
  if (quays.length) return;
  const [{ default: rows }, { default: rebuilt }] = await Promise.all([import("./data/quays.json"), import("./data/rebuilt.json")]);
  for (const row of rebuilt.walls) buildWall(row, "wall", true);
  for (const row of rebuilt.abutments) buildWall(row, "wall", false);
  for (const row of rebuilt.quays) buildWall(row, "granite", false);
  rebuilt.fronts.forEach(buildFront);
  rebuilt.steps.forEach(buildSteps);
  rebuilt.facades.forEach(buildFacade);
  for (const row of rebuilt.landings) {
    const corners = Array.from({ length: row.length / 3 }, (_, n) => row.slice(n * 3, n * 3 + 3) as Corner);
    quays.push({ part: "paving", polygon: corners });
    corners.forEach((a, n) => {
      const b = corners[(n + 1) % corners.length]!;
      quays.push({ part: "wall", polygon: [a, b, [b[0], b[1], b[2] - LANDING_M], [a[0], a[1], a[2] - LANDING_M]] });
    });
  }
  for (const part of ["street", "black", "white"] as const) {
    for (const row of rebuilt[part]) quays.push({ part, polygon: Array.from({ length: row.length / 3 }, (_, n) => row.slice(n * 3, n * 3 + 3) as Corner) });
  }
  TUNNELS.forEach(buildTunnel);
  quays.push(SQUARE);
  for (const { half, line: [from, to] } of LANES as { half: number; line: [Point, Point] }[]) {
    const [n, s] = [half / M_LAT, -half / M_LAT];
    quays.push({ part: "street", polygon: [[from[0], from[1] + n, 2.7], [to[0], to[1] + n, 2.7], [to[0], to[1] + s, 2.7], [from[0], from[1] + s, 2.7]] });
  }
  for (const row of rows as number[][]) {
    for (let i = 5; i < row.length; i += 5) {
      const [a, b] = [i - 5, i].map((n) => ({ wall: [row[n]!, row[n + 1]!] as Point, land: [row[n + 2]!, row[n + 3]!] as Point, z: row[n + 4]! })) as [Edge, Edge];
      const [topA, topB] = [a.z + CLEAR_M, b.z + CLEAR_M];
      pave([...a.wall, topA], [...b.wall, topB], [...b.land, topB], [...a.land, topA]);
      buildFace("granite", [...a.wall, topA], [...b.wall, topB], WALL_TO_M, WALL_TO_M);
      // Behind it the ground can be lower.
      quays.push({ part: "granite", polygon: [[...a.land, a.z], [...b.land, b.z], [...b.land, b.z - 1.5], [...a.land, a.z - 1.5]] });
    }
  }
}
interface Edge { wall: Point; land: Point; z: number }

/** The concrete halls that the buses come out of, in meters: they go into the rock at the other end. */
const HALL = { half: 5, high: 6.2, opening: 3.6, openingHigh: 5, roof: 0.8, back: 18, deep: 14, length: 75, window: 6 };

/** The buses' lanes outside the halls, where the rock has been taken away: meters before and after the mouth, and half the width. */
const LANE = { from: -26, to: 16, half: 5 };

/** Where the ground is to stay below the lanes at the terminal, like underBridges. */
export function underTerminal(): number[] {
  return TERMINAL_WAYS.flatMap(([mouth, inside]) => {
    const length = Math.hypot((inside[0] - mouth[0]) * M_LON, (inside[1] - mouth[1]) * M_LAT);
    return Array.from({ length: (LANE.to - LANE.from) / 3 + 1 }, (_, n) => {
      const f = (LANE.from + n * 3) / length;
      return [mouth[0] + (inside[0] - mouth[0]) * f, mouth[1] + (inside[1] - mouth[1]) * f, TERMINAL_FLOOR, -LANE.half];
    }).flat();
  });
}

let halls: Face[] = [];
let hallsOn = NaN;

/** Built on the ground as it is: again when that changes. */
function buildHalls(): Face[] {
  const faces: Face[] = [];
  for (const [mouth, inner] of TERMINAL_WAYS) {
    const [east, north] = [(inner[0] - mouth[0]) * M_LON, (inner[1] - mouth[1]) * M_LAT];
    const length = Math.hypot(east, north);
    const [ux, uy] = [east / length, north / length];
    const ground = heightAt(mouth);
    /** Meters into the hall, to the right of the way in, and up. */
    const at = (along: number, across: number, up: number): Corner => [
      mouth[0] + (ux * along + uy * across) / M_LON,
      mouth[1] + (uy * along - ux * across) / M_LAT,
      ground + up,
    ];
    const face = (part: Part, ...polygon: Corner[]) => faces.push({ part, polygon });
    const { half, high, opening, openingHigh, roof, window, deep } = HALL;
    // Until the rock is higher than its roof.
    let back = HALL.back;
    while (back < Math.min(HALL.length, length) && heightAt([at(back, 0, 0)[0], at(back, 0, 0)[1]]) < ground + high) back += 3;
    for (const side of [-1, 1]) {
      const [out, edge] = [half * side, opening * side];
      face("concrete", at(0, out, -2), at(back, out, -2), at(back, out, high), at(0, out, high));
      // The front beside the opening, and the hall's inside.
      face("concrete", at(0, out, -2), at(0, edge, -2), at(0, edge, openingHigh), at(0, out, openingHigh));
      face("dark", at(0, edge, -2), at(deep, edge, -2), at(deep, edge, openingHigh), at(0, edge, openingHigh));
      for (let from = 8; from + window < back; from += window + 2) {
        const off = out + 0.06 * side;
        face("glass", at(from, off, 1.4), at(from + window, off, 1.4), at(from + window, off, 4.6), at(from, off, 4.6));
      }
    }
    face("concrete", at(0, -half, openingHigh), at(0, half, openingHigh), at(0, half, high), at(0, -half, high));
    face("dark", at(deep, -opening, -2), at(deep, opening, -2), at(deep, opening, openingHigh), at(deep, -opening, openingHigh));
    face("dark", at(0.4, -opening, 0.2), at(deep, -opening, 0.2), at(deep, opening, 0.2), at(0.4, opening, 0.2));
    face("dark", at(0, -opening, openingHigh), at(deep, -opening, openingHigh), at(deep, opening, openingHigh), at(0, opening, openingHigh));
    // Outside, a wall holds back the rock on the left.
    face("concrete", at(LANE.from, -half - 1.5, -2), at(0, -half, -2), at(0, -half, high), at(LANE.from, -half - 1.5, 1.5));
    // The roof sticks out over the opening.
    const [front, eave] = [-2.5, half + 0.6];
    for (const up of [high, high + roof]) face("roof", at(front, -eave, up), at(back, -eave, up), at(back, eave, up), at(front, eave, up));
    face("frame", at(front, -eave, high), at(front, eave, high), at(front, eave, high + roof), at(front, -eave, high + roof));
    for (const side of [-eave, eave]) face("frame", at(front, side, high), at(back, side, high), at(back, side, high + roof), at(front, side, high + roof));
  }
  return faces;
}

type RGB = [number, number, number];
/** The paving has the color the map's own gets in each light. */
const COLORS: Record<Light, Record<Part, RGB>> = {
  day: { paving: [202, 200, 194], granite: [150, 147, 143], wall: [166, 162, 156], street: [163, 161, 164], concrete: [186, 184, 179], roof: [160, 160, 158], dark: [38, 40, 46], glass: [104, 126, 140], frame: [120, 121, 123], black: [74, 74, 78], white: [216, 214, 208] },
  night: { paving: [36, 39, 54], granite: [48, 50, 60], wall: [56, 58, 68], street: [83, 84, 93], concrete: [66, 68, 78], roof: [52, 54, 64], dark: [58, 48, 38], glass: [255, 207, 138], frame: [40, 42, 50], black: [22, 24, 34], white: [62, 64, 78] },
  dawn: { paving: [204, 184, 161], granite: [138, 128, 122], wall: [154, 143, 135], street: [165, 153, 146], concrete: [174, 163, 153], roof: [150, 141, 134], dark: [62, 50, 42], glass: [240, 196, 140], frame: [108, 101, 98], black: [78, 70, 68], white: [218, 200, 178] },
  dusk: { paving: [63, 57, 69], granite: [62, 60, 71], wall: [71, 69, 80], street: [96, 93, 101], concrete: [82, 79, 90], roof: [68, 66, 76], dark: [70, 56, 44], glass: [255, 200, 130], frame: [50, 48, 57], black: [36, 34, 44], white: [92, 86, 98] },
};

/** The quays and the terminal's halls, under the lines and vehicles. */
export function quayLayers(light: Light, shown: boolean, beforeId: string) {
  const visible = shown && groundScale() > 0;
  const ground = heightAt(TERMINAL_WAYS[0]![0]);
  if (visible && ground !== hallsOn) [halls, hallsOn] = [buildHalls(), ground];
  return Object.entries({ quays, halls }).map(([id, data]) => new SolidPolygonLayer<Face>({
    id,
    ...{ slot: "middle", beforeId, extensions: groundRise },
    data,
    visible,
    getPolygon: (d) => d.polygon,
    getFillColor: (d) => COLORS[light][d.part].map((c) => c * (d.shade ?? 1)) as RGB,
    _full3d: true,
    parameters: { cullMode: "none" },
    material: false,
    updateTriggers: { getFillColor: light },
  }));
}
