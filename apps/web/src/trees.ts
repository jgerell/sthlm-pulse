// Trees in the woods and, further apart, in the parks around the view. They are planted
// from the map's own tiles, always in the same places, clear of roads, tracks and houses. What
// has been planted is kept, and trees far off grow and shrink with the distance, on the
// graphics card, so that none come or go in a jump.
import { LayerExtension, type Layer } from "@deck.gl/core";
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
  /** From 0 to 1: those with the least stand the farthest off. */
  rank: number;
  /** When it was planted, in seconds. */
  born: number;
  square: number;
}
type Kind = "leaf" | "spruce";

const M_LAT = 111_320;
const M_LON = 56_800;
export const TREES_FROM_ZOOM = 15;
/** One tree at most in each square of the grid this wide, in meters. */
const GRID_M = 8;
/** The squares that roads, houses and water take. */
const TAKEN_M = 4;
/** None stand farther off than this from the middle of the view; toward it they get smaller. */
const REACH_M = 2000;
const EDGE_M = 500;
/** About how many are drawn. All of the wood's trees stand near the middle, then fewer and fewer. */
const MOST = window.matchMedia("(pointer: coarse)").matches ? 2000 : 7000;
const DENSE_M = [120, 1400] as const;
/** The trees to draw are picked anew when the view has moved this far, with as much to spare. */
const MOVED_M = 120;
const EVERY_MS = 150;
/** They come over this many zoom levels, and grow in this long where the map has just loaded. */
const RISE_ZOOM = 0.3;
const GROW_S = 0.6;
/** Planted in plots as large as the tiles at this zoom level, from tiles of the second one or finer when there are. */
const PLOT_ZOOM = 16;
const FINE_ZOOM = 15;
const MOST_PLOTS = 500;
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

/** Lets a layer's trees grow with the distance from the middle, see growth(). */
const growModule = {
  name: "grow",
  vs: `\
layout(std140) uniform growUniforms {
  vec2 middle;
  float dense;
  float now;
  float risen;
} grow;
`,
  inject: {
    "vs:#decl": "in vec2 instanceGrowth;",
    "vs:DECKGL_FILTER_SIZE": `
  float away = length((geometry.worldPosition.xy - grow.middle) * vec2(${M_LON}.0, ${M_LAT}.0));
  float share = pow(min(1.0, grow.dense / max(away, 1.0)), 1.5) * clamp((${REACH_M}.0 - away) / ${EDGE_M}.0, 0.0, 1.0);
  size *= clamp(share * 11.0 - instanceGrowth.x * 10.0, 0.0, 1.0) * smoothstep(0.0, ${GROW_S}, grow.now - instanceGrowth.y) * grow.risen;
`,
  },
  uniformTypes: { middle: "vec2<f32>", dense: "f32", now: "f32", risen: "f32" },
} as const;

/** What share of the trees stand this far off, as in the shader. */
const shareAt = (away: number, dense: number) => Math.min(1, dense / Math.max(away, 1)) ** 1.5 * Math.min(1, Math.max(0, (REACH_M - away) / EDGE_M));

/** What the shader needs to know, the same for all trees. */
const growing = { middle: [0, 0] as Point, dense: DENSE_M[0] as number, now: 0, risen: 0 };

class Grow extends LayerExtension {
  static override extensionName = "Grow";
  static override defaultProps = { getGrowth: { type: "accessor", value: [0, 0] } };

  override getShaders() {
    return { modules: [growModule] };
  }

  override initializeState(this: Layer) {
    this.getAttributeManager()!.addInstanced({ instanceGrowth: { size: 2, accessor: "getGrowth" } });
  }

  override draw(this: Layer) {
    this.setShaderModuleProps({ grow: { ...growing } });
  }
}
const GROW = new Grow();

const cellOf = (column: number, row: number) => column * 1e6 + row;

interface TileID { z: number; x: number; y: number }
/** Private parts of Mapbox: the tiles it has loaded of a source. */
interface Tile {
  tileID: { canonical: TileID };
  hasData(): boolean;
  latestFeatureIndex?: { rawTileData?: ArrayBuffer };
  querySourceFeatures(result: GeoJSON.Feature[], params: { sourceLayer: string }): void;
}
interface Insides { style: { getOwnSourceCache(id: string): { _tiles: Map<number, Tile> | Record<number, Tile> } | undefined } }

/** Meters from the same place everywhere, for the grid to stay put. */
const toMeters = ([lon, lat]: readonly number[]): Point => [(lon! - 18) * M_LON, (lat! - 59.3) * M_LAT];
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const plotOf = (x: number, y: number) => `${x}/${y}`;

interface Plot {
  /** The zoom level of the tile it was planted from. */
  from: number;
  middle: Point;
  trees: Record<Kind, Tree[]>;
}
const plots = new Map<string, Plot>();

/** The plots a tile covers. */
function plotsIn({ z, x, y }: TileID): [number, number][] {
  const n = 2 ** (PLOT_ZOOM - z);
  return Array.from({ length: n * n }, (_, i) => [x * n + (i % n), y * n + Math.floor(i / n)]);
}

function plant(tile: Tile): void {
  const id = tile.tileID.canonical;
  const [left, top] = toMeters([lonOf(id.x, id.z), latOf(id.y, id.z)]);
  const [right, bottom] = toMeters([lonOf(id.x + 1, id.z), latOf(id.y + 1, id.z)]);
  const near = ([x, y]: Point) => x > left - 20 && x < right + 20 && y > bottom - 20 && y < top + 20;
  const featuresOf = (sourceLayer: string) => {
    const found: GeoJSON.Feature[] = [];
    tile.querySourceFeatures(found, { sourceLayer });
    return found;
  };
  const ringsOf = (geometry: GeoJSON.Geometry): Point[][][] =>
    geometry.type === "Polygon" ? [geometry.coordinates.map((ring) => ring.map(toMeters))]
      : geometry.type === "MultiPolygon" ? geometry.coordinates.map((polygon) => polygon.map((ring) => ring.map(toMeters))) : [];

  const squares = new Map<number, { column: number; row: number; density: number }>();
  for (const { geometry, properties } of featuresOf("landuse")) {
    const density = DENSITY[properties!.class as string];
    if (!density) continue;
    for (const rings of ringsOf(geometry)) fill(rings, GRID_M, (column, row) => {
      if (!near([column * GRID_M, row * GRID_M])) return;
      const key = cellOf(column, row);
      if ((squares.get(key)?.density ?? 0) < density) squares.set(key, { column, row, density });
    });
  }

  const taken = new Set<number>();
  if (squares.size) {
    for (const sourceLayer of ["building", "water"]) {
      for (const { geometry } of featuresOf(sourceLayer)) {
        for (const rings of ringsOf(geometry)) fill(rings, TAKEN_M, (c, r) => {
          if (!near([c * TAKEN_M, r * TAKEN_M])) return;
          for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) taken.add(cellOf(c + x, r + y));
        });
      }
    }
    for (const { geometry, properties } of featuresOf("road")) {
      if (properties!.structure === "tunnel" || properties!.class === "ferry") continue;
      const clear = CLEAR[properties!.class as string] ?? CLEAR_ELSE_M;
      const reach = Math.ceil(clear / TAKEN_M);
      for (const line of geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : []) {
        const points = line.map(toMeters);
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
  }

  const now = performance.now() / 1000;
  const planted = new Map<string, Plot>();
  /** Those that stood there already, from a coarser tile, have grown. */
  const stood = new Map<number, number>();
  for (const [x, y] of plotsIn(id)) {
    const key = plotOf(x, y);
    const before = plots.get(key);
    if (before) for (const tree of [...before.trees.leaf, ...before.trees.spruce]) stood.set(tree.square, tree.born);
    planted.set(key, { from: id.z, middle: toMeters([lonOf(x + 0.5, PLOT_ZOOM), latOf(y + 0.5, PLOT_ZOOM)]), trees: { leaf: [], spruce: [] } });
  }
  const n = 2 ** (PLOT_ZOOM - id.z);
  for (const { column, row, density } of squares.values()) {
    const x = (column + 0.1 + 0.8 * chance(column, row, 1)) * GRID_M;
    const y = (row + 0.1 + 0.8 * chance(column, row, 2)) * GRID_M;
    const rank = chance(column, row, 0) / density;
    if (rank > 1 || taken.has(cellOf(Math.floor(x / TAKEN_M), Math.floor(y / TAKEN_M)))) continue;
    // Latitudes are as good as evenly spaced within a tile.
    const [across, down] = [Math.floor(((x - left) / (right - left)) * n), Math.floor(((top - y) / (top - bottom)) * n)];
    const plot = planted.get(plotOf(id.x * n + across, id.y * n + down));
    if (!plot) continue;
    // Spruces stand together in groves.
    const grove = chance(Math.floor(column / 7), Math.floor(row / 7), 3);
    const kind: Kind = density > 0.5 && chance(column, row, 4) < (grove > 0.6 ? 0.75 : 0.12) ? "spruce" : "leaf";
    const high = (kind === "spruce" ? 11 : 9) + 6 * chance(column, row, 5);
    const wide = high * (0.85 + 0.35 * chance(column, row, 6));
    const square = cellOf(column, row);
    plot.trees[kind].push({
      position: [18 + x / M_LON, 59.3 + y / M_LAT], size: [wide, wide, high], yaw: 360 * chance(column, row, 7),
      tone: chance(column, row, 8), shade: 0.9 + 0.2 * chance(column, row, 9), rank, born: stood.get(square) ?? now, square,
    });
  }
  for (const [key, plot] of planted) {
    plots.delete(key);
    plots.set(key, plot);
  }
}

/** Plants one of the tiles that have come since. */
function plantNext(map: MapboxMap): boolean {
  const tiles = (map as unknown as Insides).style.getOwnSourceCache("streets")?._tiles ?? {};
  for (const tile of tiles instanceof Map ? tiles.values() : Object.values(tiles)) {
    const id = tile.tileID.canonical;
    if (id.z > PLOT_ZOOM || id.z < FINE_ZOOM - 1 || !tile.hasData() || !tile.latestFeatureIndex?.rawTileData) continue;
    const good = Math.min(id.z, FINE_ZOOM);
    if (plotsIn(id).every(([x, y]) => (plots.get(plotOf(x, y))?.from ?? 0) >= good)) continue;
    plant(tile);
    return true;
  }
  return false;
}

let trees: Record<Kind, Tree[]> = { leaf: [], spruce: [] };
/** Where the trees were last picked, and how far off the wood is dense: now, and where that is headed. */
let picked: Point | null = null;
let wantedDense: number = DENSE_M[0];
let checked = 0;
let drawn = 0;
let works = true;

/** The trees worth drawing around a place. */
function pick([x, y]: Point): void {
  const near = [...plots.values()]
    .map((plot) => ({ plot, away: Math.hypot(plot.middle[0] - x, plot.middle[1] - y) }))
    .filter(({ away }) => away < REACH_M + 250);
  const count = (dense: number) => near.reduce((sum, { plot: { trees: { leaf, spruce } }, away }) => sum + (leaf.length + spruce.length) * shareAt(away, dense), 0);
  let [low, high]: [number, number] = [...DENSE_M];
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    if (count(middle) > MOST) high = middle;
    else low = middle;
  }
  wantedDense = low;
  if (!picked) growing.dense = low;
  const dense = Math.max(low, growing.dense);
  const seen = ({ position, rank }: Tree) => {
    const [east, north] = toMeters(position);
    return shareAt(Math.max(0, Math.hypot(east - x, north - y) - MOVED_M), dense) * 1.1 > rank;
  };
  trees = { leaf: near.flatMap(({ plot }) => plot.trees.leaf.filter(seen)), spruce: near.flatMap(({ plot }) => plot.trees.spruce.filter(seen)) };
  picked = [x, y];
  // The oldest first.
  if (plots.size > MOST_PLOTS) for (const [key, { middle }] of plots) if (Math.hypot(middle[0] - x, middle[1] - y) > 2 * REACH_M) plots.delete(key);
}

/** The trees around the middle of the view. Called every frame. */
export function treeLayers(map: MapboxMap, light: Light, shown: boolean, beforeId: string) {
  const visible = works && shown && groundScale() > 0;
  const now = performance.now();
  if (visible) {
    const { lng, lat } = map.getCenter();
    const [x, y] = toMeters([lng, lat]);
    if (now - checked > EVERY_MS) {
      let more = false;
      try {
        more = plantNext(map);
      } catch (error) {
        // Another version of Mapbox.
        console.warn(error);
        works = false;
      }
      if (more || !picked || Math.hypot(x - picked[0], y - picked[1]) > MOVED_M / 2) pick([x, y]);
      checked = performance.now();
    }
    growing.middle = [lng, lat];
    growing.now = now / 1000;
    growing.risen = Math.min(1, (map.getZoom() - TREES_FROM_ZOOM) / RISE_ZOOM);
    growing.dense += (wantedDense - growing.dense) * Math.min(1, (now - drawn) / 500);
  }
  drawn = now;
  const tint = LIGHT[light];
  return (Object.keys(MESHES) as Kind[]).map((kind) => new SimpleMeshLayer<Tree>({
    id: `trees-${kind}`,
    ...{ slot: "middle", beforeId, extensions: [...LIFT, GROW], getGrowth: (d: Tree) => [d.rank, d.born] },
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
