// Trees in the woods and, further apart, in the parks around the view. They are planted
// from the map's own tiles, always in the same places, clear of roads, tracks and houses.
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import type { Map as MapboxMap } from "mapbox-gl/esm";
import type { Light } from "./daylight";
import { groundScale, liftAbove } from "./ground";
import type { Mesh } from "./models";

type Point = [number, number];
type Vec = [number, number, number];
type RGB = [number, number, number];
interface Tree {
  position: Point;
  size: Vec;
  yaw: number;
  /** Which of the kind's greens, and how light. */
  tone: number;
  shade: number;
}
type Kind = "leaf" | "spruce";

const M_LAT = 111_320;
const M_LON = 56_800;
export const TREES_FROM_ZOOM = 15;
/** One tree at most in each square of the grid this wide, in meters. */
const GRID_M = 8;
/** The squares that roads, houses and water take. */
const TAKEN_M = 4;
/** All of the wood's trees stand this near the middle of the view, then fewer and fewer. */
const DENSE_M = 300;
const REACH_M = 1100;
const MOST = window.matchMedia("(pointer: coarse)").matches ? 1500 : 5000;
/** Planted anew when the view has moved or turned this far: the map only has the tiles in view. */
const MOVED_M = 120;
const TURNED_DEG = 15;
const ZOOMED = 0.4;
const EVERY_MS = 800;
/** What share of the grid has a tree. */
const DENSITY: Record<string, number> = { wood: 0.85, park: 0.09, cemetery: 0.12, scrub: 0.15 };
/** How far from the middle of a road or track no tree stands, in meters. */
const CLEAR: Record<string, number> = { path: 4, track: 5, service: 6, pedestrian: 6 };
const CLEAR_ELSE_M = 11;

const GREENS: Record<Kind, RGB[]> = {
  leaf: [[122, 146, 82], [104, 132, 74], [138, 152, 88], [112, 140, 92]],
  spruce: [[74, 102, 70], [82, 110, 72], [68, 94, 72]],
};
const LIGHT: Record<Light, Vec> = { day: [1, 1, 1], dawn: [1.02, 0.9, 0.78], dusk: [0.36, 0.36, 0.46], night: [0.2, 0.23, 0.3] };

const SUN: Vec = [-0.45, -0.55, 0.7];
const LIFT = liftAbove(-0.3);
const EVEN_LIGHT = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] as Vec };

/** The same number from 0 to 1 every time for a square of the grid. */
function chance(a: number, b: number, c: number): number {
  const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

// --- The two trees, a meter high ------------------------------------------------

function meshOf(faces: { points: [Vec, Vec, Vec]; color: Vec }[]): Mesh {
  const [positions, colors]: [number[], number[]] = [[], []];
  for (const { points: [a, b, c], color } of faces) {
    const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]] as [Vec, Vec];
    const n: Vec = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const lit = 0.84 + (0.24 * (n[0] * SUN[0] + n[1] * SUN[1] + n[2] * SUN[2])) / (Math.hypot(...n) || 1);
    for (const p of [a, b, c]) {
      positions.push(...p);
      colors.push(...color.map((k) => Math.min(1, k * lit)));
    }
  }
  const count = positions.length / 3;
  return {
    attributes: {
      POSITION: { value: new Float32Array(positions), size: 3 },
      NORMAL: { value: new Float32Array(count * 3).fill(1), size: 3 },
      COLOR_0: { value: new Float32Array(colors), size: 3 },
      TEXCOORD_0: { value: new Float32Array(count * 2), size: 2 },
    },
  };
}

/** Rings of corners from the bottom up, as radius and height, closed to a point where the radius is 0. */
function turned(rings: [radius: number, up: number][], sides: number, color: Vec, uneven = 0) {
  const faces: { points: [Vec, Vec, Vec]; color: Vec }[] = [];
  const at = (ring: number, side: number): Vec => {
    const [radius, up] = rings[ring]!;
    const angle = ((side % sides) + (ring % 2) / 2) * ((2 * Math.PI) / sides);
    const r = radius * (1 + uneven * (chance(ring, side % sides, 9) - 0.5));
    return [Math.cos(angle) * r, Math.sin(angle) * r, up];
  };
  for (let ring = 1; ring < rings.length; ring++) {
    for (let side = 0; side < sides; side++) {
      const [a, b, c, d] = [at(ring - 1, side), at(ring - 1, side + 1), at(ring, side + 1), at(ring, side)];
      if (rings[ring - 1]![0]) faces.push({ points: [a, b, d], color });
      if (rings[ring]![0]) faces.push({ points: [b, c, d], color });
    }
  }
  return faces;
}

const TRUNK: Vec = [0.75, 0.52, 0.55];
const LEAVES: Vec = [1, 1, 1];
const MESHES: Record<Kind, Mesh> = {
  leaf: meshOf([...turned([[0.035, 0], [0.03, 0.35]], 3, TRUNK), ...turned([[0, 0.22], [0.27, 0.4], [0.3, 0.66], [0, 1]], 6, LEAVES, 0.35)]),
  spruce: meshOf([...turned([[0.03, 0], [0.03, 0.15]], 3, TRUNK), ...turned([[0.23, 0.12], [0, 0.68]], 6, LEAVES, 0.2), ...turned([[0.16, 0.45], [0, 1]], 6, LEAVES, 0.2)]),
};

// --- Planting -------------------------------------------------------------------

/** Every square of a grid whose middle is within the rings, one row at a time. */
function fill(rings: Point[][], cell: number, visit: (column: number, row: number) => void): void {
  const crossings = new Map<number, number[]>();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      let [[ax, ay], [bx, by]] = [ring[i - 1]!, ring[i]!];
      if (ay > by) [ax, ay, bx, by] = [bx, by, ax, ay];
      for (let row = Math.ceil(ay / cell - 0.5); (row + 0.5) * cell < by; row++) {
        const x = ax + ((bx - ax) * ((row + 0.5) * cell - ay)) / (by - ay);
        const there = crossings.get(row);
        if (there) there.push(x);
        else crossings.set(row, [x]);
      }
    }
  }
  for (const [row, xs] of crossings) {
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 2) for (let column = Math.ceil(xs[i - 1]! / cell - 0.5); (column + 0.5) * cell < xs[i]!; column++) visit(column, row);
  }
}

const cellOf = (column: number, row: number) => column * 1e6 + row;

function plant(map: MapboxMap, [lon, lat]: Point): Record<Kind, Tree[]> {
  const meters = ([x, y]: number[]): Point => [(x! - lon) * M_LON + originX, (y! - lat) * M_LAT + originY];
  // Counted from the same place everywhere, for the grid to stay put.
  const [originX, originY] = [(lon - 18) * M_LON, (lat - 59.3) * M_LAT];
  const near = ([x, y]: Point) => Math.abs(x - originX) < REACH_M && Math.abs(y - originY) < REACH_M;
  const ringsOf = (geometry: GeoJSON.Geometry): Point[][][] =>
    geometry.type === "Polygon" ? [geometry.coordinates.map((ring) => ring.map(meters))]
      : geometry.type === "MultiPolygon" ? geometry.coordinates.map((polygon) => polygon.map((ring) => ring.map(meters))) : [];

  const taken = new Set<number>();
  for (const sourceLayer of ["building", "water"]) {
    for (const { geometry } of map.querySourceFeatures("streets", { sourceLayer })) {
      for (const rings of ringsOf(geometry)) fill(rings, TAKEN_M, (c, r) => {
        if (!near([c * TAKEN_M, r * TAKEN_M])) return;
        for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) taken.add(cellOf(c + x, r + y));
      });
    }
  }
  for (const { geometry, properties } of map.querySourceFeatures("streets", { sourceLayer: "road" })) {
    if (properties!.structure === "tunnel" || properties!.class === "ferry") continue;
    const clear = CLEAR[properties!.class as string] ?? CLEAR_ELSE_M;
    const reach = Math.ceil(clear / TAKEN_M);
    for (const line of geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : []) {
      const points = line.map(meters);
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1]!, points[i]!];
        const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / TAKEN_M);
        for (let n = 0; n <= steps; n++) {
          const at: Point = [a[0] + ((b[0] - a[0]) * n) / (steps || 1), a[1] + ((b[1] - a[1]) * n) / (steps || 1)];
          if (!near(at)) continue;
          const [c, r] = [Math.floor(at[0] / TAKEN_M), Math.floor(at[1] / TAKEN_M)];
          for (let x = -reach; x <= reach; x++) for (let y = -reach; y <= reach; y++) if (Math.hypot(x, y) * TAKEN_M <= clear) taken.add(cellOf(c + x, r + y));
        }
      }
    }
  }

  const squares = new Map<number, { column: number; row: number; density: number }>();
  for (const { geometry, properties } of map.querySourceFeatures("streets", { sourceLayer: "landuse" })) {
    const density = DENSITY[properties!.class as string];
    if (!density) continue;
    for (const rings of ringsOf(geometry)) fill(rings, GRID_M, (column, row) => {
      if (!near([column * GRID_M, row * GRID_M])) return;
      const key = cellOf(column, row);
      if ((squares.get(key)?.density ?? 0) < density) squares.set(key, { column, row, density });
    });
  }

  const found: { kind: Kind; away: number; tree: Tree }[] = [];
  for (const { column, row, density } of squares.values()) {
    const x = (column + 0.1 + 0.8 * chance(column, row, 1)) * GRID_M;
    const y = (row + 0.1 + 0.8 * chance(column, row, 2)) * GRID_M;
    const away = Math.hypot(x - originX, y - originY);
    const thin = Math.min(1, Math.max(0, (REACH_M - away) / (REACH_M - DENSE_M)));
    if (chance(column, row, 0) > density * thin || taken.has(cellOf(Math.floor(x / TAKEN_M), Math.floor(y / TAKEN_M)))) continue;
    // Spruces stand together in groves.
    const grove = chance(Math.floor(column / 7), Math.floor(row / 7), 3);
    const kind: Kind = density > 0.5 && chance(column, row, 4) < (grove > 0.6 ? 0.75 : 0.12) ? "spruce" : "leaf";
    const high = (kind === "spruce" ? 11 : 9) + 6 * chance(column, row, 5);
    const wide = high * (0.85 + 0.35 * chance(column, row, 6));
    found.push({ kind, away, tree: { position: [18 + x / M_LON, 59.3 + y / M_LAT], size: [wide, wide, high], yaw: 360 * chance(column, row, 7), tone: chance(column, row, 8), shade: 0.9 + 0.2 * chance(column, row, 9) } });
  }
  if (found.length > MOST) found.sort((a, b) => a.away - b.away).length = MOST;
  return { leaf: found.filter((t) => t.kind === "leaf").map((t) => t.tree), spruce: found.filter((t) => t.kind === "spruce").map((t) => t.tree) };
}

let trees: Record<Kind, Tree[]> = { leaf: [], spruce: [] };
let planted: { at: Point; bearing: number; zoom: number } | null = null;
let checked = 0;

/** The trees around the middle of the view. Called every frame. */
export function treeLayers(map: MapboxMap, light: Light, shown: boolean, beforeId: string) {
  const visible = shown && groundScale() > 0;
  const now = performance.now();
  if (visible && now - checked > EVERY_MS) {
    const { lng, lat } = map.getCenter();
    const [bearing, zoom] = [map.getBearing(), map.getZoom()];
    const stands = planted
      && Math.hypot((lng - planted.at[0]) * M_LON, (lat - planted.at[1]) * M_LAT) < MOVED_M
      && Math.abs(((bearing - planted.bearing + 540) % 360) - 180) < TURNED_DEG
      && Math.abs(zoom - planted.zoom) < ZOOMED;
    if (!stands && map.isSourceLoaded("streets")) {
      trees = plant(map, [lng, lat]);
      planted = { at: [lng, lat], bearing, zoom };
    }
    checked = performance.now();
  }
  const tint = LIGHT[light];
  return (Object.keys(MESHES) as Kind[]).map((kind) => new SimpleMeshLayer<Tree>({
    id: `trees-${kind}`,
    ...{ slot: "middle", beforeId, extensions: LIFT },
    data: trees[kind],
    visible,
    mesh: MESHES[kind],
    getPosition: (d) => [...d.position, 0],
    getOrientation: (d) => [0, d.yaw, 0],
    getScale: (d) => d.size,
    getColor: (d) => GREENS[kind][Math.floor(d.tone * GREENS[kind].length)]!.map((c, i) => Math.min(255, c * d.shade * tint[i]!)) as RGB,
    material: EVEN_LIGHT,
    parameters: { cullMode: "none" },
    updateTriggers: { getColor: light },
  }));
}
