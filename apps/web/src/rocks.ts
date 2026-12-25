// The bare rock along the water in facets, as a cliff that's one smooth color looks like a
// sheet of cloth: a grid laid on the ground, pushed out and in along its slope.
import { SolidPolygonLayer } from "@deck.gl/layers";
import { MercatorCoordinate } from "mapbox-gl/esm";
import coverUrl from "./data/cover.json?url";
import type { Light } from "./daylight";
import { groundRise, groundScale, groundVersion, hasGround, trueHeight } from "./ground";

type Point = [number, number];
type Vec = [number, number, number];
type RGB = [number, number, number];
interface Facet {
  polygon: Vec[];
  shade: number;
  /** Moss and grass on the ledges, from 0 to 1. */
  green: number;
}

const M_LAT = 111_320;
const M_LON = 56_800;
const STEP_M = 3.5;
/** How far the rock stands out from the ground, in meters. */
const OUT = { from: 0.35, more: 1.7 };
const SQUARE_LON = 0.05;
const SQUARE_LAT = 0.025;
/** The edge goes this far into the ground. */
const EDGE_M = 0.4;
const SUN: Vec = [-0.45, -0.55, 0.7];

const COLORS: Record<Light, { rock: RGB; green: RGB }> = {
  day: { rock: [168, 159, 147], green: [139, 148, 108] },
  night: { rock: [38, 40, 51], green: [33, 40, 45] },
  dawn: { rock: [160, 143, 126], green: [142, 138, 98] },
  dusk: { rock: [58, 53, 63], green: [52, 54, 58] },
};

let rocks: Point[][] = [];

export async function loadRocks(): Promise<void> {
  const cover = (await (await fetch(coverUrl)).json()) as { features: { properties: { kind: string }; geometry: { type: string; coordinates: unknown } }[] };
  rocks = cover.features
    .filter(({ properties }) => properties.kind === "rock")
    .flatMap(({ geometry }) => (geometry.type === "Polygon" ? [geometry.coordinates as Point[][]] : (geometry.coordinates as Point[][][])))
    // Holes are for the even-odd rule in `inside`.
    .map((rings) => rings.flatMap((ring) => [...ring, [NaN, NaN] as Point]))
    // Neighbors together, so a layer of them is in one place and can be left out when that's out of view.
    .map((line) => ({ line, square: Math.floor(line[0]![0] / SQUARE_LON) * 1000 + Math.floor(line[0]![1] / SQUARE_LAT) }))
    .sort((a, b) => a.square - b.square)
    .map(({ line }) => line);
}

const heightOf = (x: number, y: number): number => {
  const at = MercatorCoordinate.fromLngLat([x / M_LON, y / M_LAT]);
  return trueHeight(at.x, at.y);
};

/** The same number from 0 to 1 every time for a place in the grid. */
function chance(a: number, b: number, c = 0): number {
  const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

function inside(line: Point[], x: number, y: number): boolean {
  let within = false;
  for (let i = 1; i < line.length; i++) {
    const [[ax, ay], [bx, by]] = [line[i - 1]!, line[i]!];
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) within = !within;
  }
  return within;
}

/** One rock's facets. */
function build(line: Point[]): Facet[] {
  const out: Facet[] = [];
  const [stepX, stepY] = [STEP_M / M_LON, STEP_M / M_LAT];
  const known = line.filter(([x]) => !Number.isNaN(x));
  const [xs, ys] = [known.map((p) => p[0]), known.map((p) => p[1])];
  const [west, east] = [Math.floor(Math.min(...xs) / stepX), Math.ceil(Math.max(...xs) / stepX)];
  const [south, north] = [Math.floor(Math.min(...ys) / stepY), Math.ceil(Math.max(...ys) / stepY)];
  const width = east - west + 1;
  const cells = new Set<number>();
  for (let r = south; r < north; r++) for (let c = west; c < east; c++) if (inside(line, (c + 0.5) * stepX, (r + 0.5) * stepY)) cells.add((r - south + 1) * width + c - west);
  const spots = new Map<number, Vec>();
  const spot = (c: number, r: number): Vec => {
    const key = (r - south + 1) * width + c - west;
    const found = spots.get(key);
    if (found) return found;
    const within = cells.has(key) && cells.has(key - width) && (c === west || (cells.has(key - 1) && cells.has(key - width - 1)));
    const x = (c + (within ? chance(c, r) * 0.7 - 0.35 : 0)) * STEP_M;
    const y = (r + (within ? chance(c, r, 1) * 0.7 - 0.35 : 0)) * STEP_M;
    const z = heightOf(x, y);
    let made: Vec = [x, y, z - EDGE_M];
    if (within) {
      const [dx, dy] = [(heightOf(x + 2, y) - heightOf(x - 2, y)) / 4, (heightOf(x, y + 2) - heightOf(x, y - 2)) / 4];
      const long = Math.hypot(dx, dy, 1);
      // Blocks some meters wide, and smaller ones on them. Little on level ground.
      const rough = Math.min(1, 0.25 + Math.hypot(dx, dy));
      const push = OUT.from + OUT.more * rough * (0.6 * chance(Math.floor(c / 3), Math.floor(r / 2), 2) + 0.4 * chance(c, r, 3));
      made = [x - (dx / long) * push, y - (dy / long) * push, z + push / long];
    }
    spots.set(key, made);
    return made;
  };
  for (const key of cells) {
    const [c, r] = [(key % width) + west, Math.floor(key / width) - 1 + south];
    const [a, b, d, e] = [spot(c, r), spot(c + 1, r), spot(c + 1, r + 1), spot(c, r + 1)];
    for (const [p, q, s] of chance(c, r, 4) < 0.5 ? [[a, b, d], [a, d, e]] as const : [[a, b, e], [b, d, e]] as const) {
      const [u, v] = [[q[0] - p[0], q[1] - p[1], q[2] - p[2]], [s[0] - p[0], s[1] - p[1], s[2] - p[2]]] as [Vec, Vec];
      const n: Vec = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const long = Math.hypot(...n) || 1;
      const lit = (n[0] * SUN[0] + n[1] * SUN[1] + n[2] * SUN[2]) / long;
      out.push({
        polygon: [p, q, s].map(([x, y, z]) => [x / M_LON, y / M_LAT, z]),
        shade: 0.9 + 0.24 * lit + 0.06 * (chance(p[0], q[1], s[0]) - 0.5),
        green: Math.max(0, Math.min(1, (n[2] / long - 0.86) * 9)) * (0.4 + 0.6 * chance(c, r, 5)),
      });
    }
  }
  return out;
}

/** All of them at once would stop the map for half a second: this long is spent on them for each picture. */
const SLICE_MS = 4;
/** Facets in a layer, which deck.gl takes in one go. */
const LAYER_FACETS = 6000;
const layers: { facets: Facet[]; west: number; south: number; east: number; north: number }[] = [];
/** They are built from this many zoom levels before they show. */
const EARLY = 1;
let building: { version: number; next: number; at: number; facets: Facet[] } | null = null;

/** Builds some more of them on the ground as it is: again when more of it has come. */
function buildSome(): void {
  if (!hasGround() || rocks.length === 0) return;
  if (building?.version !== groundVersion()) building = { version: groundVersion(), next: 0, at: 0, facets: [] };
  const until = performance.now() + SLICE_MS;
  while (building.next < rocks.length && performance.now() < until) {
    building.facets = building.facets.concat(build(rocks[building.next++]!));
    const last = building.next === rocks.length;
    if (building.facets.length < LAYER_FACETS && !last) continue;
    const { facets } = building;
    const [xs, ys] = [facets.map((f) => f.polygon[0]![0]), facets.map((f) => f.polygon[0]![1])];
    const least = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
    const most = (values: number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
    layers[building.at++] = { facets, west: least(xs), east: most(xs), south: least(ys), north: most(ys) };
    building.facets = [];
    if (last) layers.length = building.at;
    return;
  }
}

/** `closer` is how many zoom levels the view is in past where they show, `near` a box around it. */
export function rockLayers(light: Light, closer: number, near: { west: number; south: number; east: number; north: number } | null, beforeId: string) {
  if (closer < -EARLY) return [];
  buildSome();
  const shown = closer >= 0 && groundScale() > 0;
  const { rock, green } = COLORS[light];
  return layers.map(({ facets, west, south, east, north }, n) => new SolidPolygonLayer<Facet>({
    id: `rocks-${n}`,
    ...{ slot: "middle", beforeId, extensions: groundRise },
    data: facets,
    visible: shown && (!near || (west < near.east && east > near.west && south < near.north && north > near.south)),
    getPolygon: (d) => d.polygon,
    getFillColor: (d) => rock.map((c, i) => (c + (green[i]! - c) * d.green) * d.shade) as RGB,
    _full3d: true,
    parameters: { cullMode: "none" },
    material: false,
    updateTriggers: { getFillColor: light },
  }));
}
