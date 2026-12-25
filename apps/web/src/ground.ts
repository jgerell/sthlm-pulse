// The height of the ground, from Lantmäteriet's elevation model by way of
// Mapterhorn's tiles. Mapbox raises the map itself from the same heights; this
// keeps a copy for everything standing on it: vehicles and houses ask heightAt,
// and deck.gl's layers are lifted in their shaders by groundLift.
import { LayerExtension, project, type Layer } from "@deck.gl/core";
import { addTileProvider, MercatorCoordinate, type Map as MapboxMap } from "mapbox-gl/esm";
import providerUrl from "./ground.provider.ts?worker&url";
import type { GroundReply, GroundRequest } from "./ground.worker";
import { CLOSE_ZOOM, GROUND_ZOOM, LAND_ZOOM, makerOf, sample } from "./leveling";

type Point = [number, number];
type Device = Layer["context"]["device"];
type Texture = ReturnType<Device["createTexture"]>;

/** Where Mapbox's workers ask for the ground, see groundChannel.ts. */
export const GROUND_CHANNEL = `ground-${Math.random().toString(36).slice(2)}`;
export const GROUND_PROVIDER = "ground";
export const GROUND_TILE_SIZE = 512;

/** From flat to full height between these zoom levels: further out it can't be seen. */
const FLAT_BELOW = 11;
const FULL_FROM = 12.8;
/** Loaded a little before it shows. */
const LOAD_FROM = 10;

const TILES = 2 ** GROUND_ZOOM;
/** Tiles kept around the middle of the map, on each side of a square. */
const SIDE = 8;
const SIZE = SIDE * GROUND_TILE_SIZE;
/** From this zoom level the middle of the square will do to begin with, as many tiles on each side. */
const MIDDLE_FROM_ZOOM = 14;
const MIDDLE_SIDE = 4;
const RETRY_MS = 15_000;
/** How long the ground takes to rise once its heights are in. */
const RISE_MS = 500;

/**
 * Where the landmarks have their own level ground (PADS in scripts/rebuilt.py), as west, south, east, north:
 * around the palace and Riksdagen, and Sergels torg.
 */
const HELD: [number, number, number, number][] = [
  [18.06454, 59.32507, 18.07528, 59.32935],
  [18.06285, 59.33163, 18.06618, 59.33307],
];
/** The tracks beside the central station, whose hall stands on them: they lie between these two lines, from north to south. */
const HELD_TRACKS = { west: [[18.0546, 59.3309], [18.0576, 59.3283]], east: [[18.0574, 59.3309], [18.0590, 59.3283]] } as const;

interface HeightTile {
  tileID: { canonical: { z: number; x: number; y: number } };
  dem?: { dim: number; set: (x: number, y: number, height: number) => number };
}
/**
 * Mapbox levels the ground under its landmarks in squares of 40 m, over streets, quays and water.
 * This keeps it from doing that in the places above (private API: only its leveling sets heights).
 */
export function holdGround(map: MapboxMap, source: string): void {
  map.on("sourcedata", (event) => {
    const { tileID, dem } = (event as unknown as { tile?: HeightTile }).tile ?? {};
    if (event.sourceId !== source || !tileID || !dem || Object.hasOwn(dem, "set")) return;
    const { z, x, y } = tileID.canonical;
    const held = HELD.map(([west, south, east, north]) => {
      const [from, to] = [MercatorCoordinate.fromLngLat([west, north]), MercatorCoordinate.fromLngLat([east, south])];
      const [column, row] = [(at: number) => (at * 2 ** z - x) * dem.dim, (at: number) => (at * 2 ** z - y) * dem.dim];
      return [column(from.x), row(from.y), column(to.x), row(to.y)] as const;
    }).filter(([left, top, right, bottom]) => right > 0 && bottom > 0 && left < dem.dim && top < dem.dim);
    const sides = [HELD_TRACKS.west, HELD_TRACKS.east].map((side) => side.map((point) => {
      const { x: px, y: py } = MercatorCoordinate.fromLngLat([...point]);
      return [(px * 2 ** z - x) * dem.dim, (py * 2 ** z - y) * dem.dim] as const;
    }));
    const [[[ax, top], [bx, bottom]], [[cx], [dx]]] = sides as [[[number, number], [number, number]], [[number, number], [number, number]]];
    const byTracks = Math.max(bx, dx) > 0 && bottom > 0 && ax < dem.dim && top < dem.dim;
    if (!held.length && !byTracks) return;
    const onTracks = (column: number, row: number) => {
      const f = (row - top) / (bottom - top);
      return byTracks && f > 0 && f < 1 && column > ax + (bx - ax) * f && column < cx + (dx - cx) * f;
    };
    const { set } = dem;
    dem.set = (column, row, height) => onTracks(column, row) || held.some(([left, top, right, bottom]) => column > left && column < right && row > top && row < bottom) ? 0 : set.call(dem, column, row, height);
  });
}

/** The square of heights around the view, in meters, row by row from its northwest corner. */
let heights = new Float32Array(1);
let west = 0;
let north = 0;
let loaded = false;
/** Whether the square's outer tiles are in too. */
let whole = false;
let raised = 0;
let version = 0;
let risen = 0;
let lastFrame = 0;

const tiles = new Map<string, Float32Array | Promise<void>>();
let retryAt = 0;

/** Leveling a square takes one worker several seconds; each keeps some tiles in memory, which phones have less of. */
const MOST_WORKERS = window.matchMedia("(pointer: coarse)").matches ? 2 : 4;
const workers = Array.from(
  { length: Math.max(1, Math.min(MOST_WORKERS, Math.floor(navigator.hardwareConcurrency / 2))) },
  () => new Worker(new URL("./ground.worker.ts", import.meta.url), { type: "module" }),
);
const waiting = new Map<number, { resolve: (tile: Float32Array) => void; reject: (error: Error) => void }>();
let requests = 0;
workers.forEach((worker, share) => {
  worker.onmessage = ({ data: { id, tile, error } }: MessageEvent<GroundReply>) => {
    const request = waiting.get(id)!;
    waiting.delete(id);
    if (tile) request.resolve(tile);
    else request.reject(new Error(error));
  };
  worker.postMessage({ channel: GROUND_CHANNEL, share, of: workers.length } satisfies GroundRequest);
});
addTileProvider(GROUND_PROVIDER, providerUrl);

function askFor(z: number, x: number, y: number, later: boolean): Promise<Float32Array> {
  const id = requests++;
  const tile = new Promise<Float32Array>((resolve, reject) => waiting.set(id, { resolve, reject }));
  workers[makerOf(z, x, y, workers.length)]!.postMessage({ id, z, x, y, later } satisfies GroundRequest);
  return tile;
}

/**
 * Gets the ground of a place ready in the workers: as Mapbox draws it close up, or, while the
 * streets aren't known yet, the land they are to be laid in.
 */
export function warmGround(center: { lng: number; lat: number }): void {
  const zoom = streetsGiven ? CLOSE_ZOOM : LAND_ZOOM;
  const { x, y } = MercatorCoordinate.fromLngLat(center);
  const [left, top] = [Math.round(x * 2 ** zoom) - 1, Math.round(y * 2 ** zoom) - 1];
  for (const [column, row] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const [tileX, tileY] = [left + column, top + row];
    hurry(zoom, tileX, tileY);
  }
}

/** Has a tile made right away, without waiting for it here. */
function hurry(zoom: number, x: number, y: number): void {
  workers[makerOf(zoom, x, y, workers.length)]!.postMessage({ warm: zoom, x, y } satisfies GroundRequest);
}

let streetsGiven = false;
/**
 * Tells which streets to lay level, the metro's tracks (lon, lat, height) to lay it under at their own
 * height, a line (lon, lat, height) the ground is cut down to, and the bridges (lon, lat, height, half the width) it has to stay below; until then there is no ground. The first day's will do.
 */
export function layStreets(streets: Float32Array[], beds: readonly Float32Array[], cut: Float32Array, under: Float32Array): void {
  if (streetsGiven) return;
  streetsGiven = true;
  for (const worker of workers) worker.postMessage({ streets, beds, cut, under } satisfies GroundRequest);
}

/** Asked for while they were out of view: these wait for all others. */
const unhurried = new Set<string>();

async function loadTile(key: string, x: number, y: number, later: boolean): Promise<void> {
  tiles.set(key, await askFor(GROUND_ZOOM, x, y, later));
  unhurried.delete(key);
}

/** Moves the square along with the view, once its tiles have loaded. Called every frame. */
export function updateGround(map: MapboxMap, on: boolean): void {
  const zoom = map.getZoom();
  const share = Math.min(1, Math.max(0, (zoom - FLAT_BELOW) / (FULL_FROM - FLAT_BELOW)));
  // The heights arrive a while after the map: the ground rises then, not in a jump.
  const now = performance.now();
  if (on && loaded) risen = Math.min(1, risen + Math.min(100, now - lastFrame) / RISE_MS);
  lastFrame = now;
  raised = on ? share * risen * risen * (3 - 2 * risen) : 0;
  if (!on || zoom < LOAD_FROM) return;

  const { x, y } = MercatorCoordinate.fromLngLat(map.getCenter());
  const [cx, cy] = [x * TILES, y * TILES];
  // Stays put until the view nears an edge.
  if (whole && Math.min(cx - west, cy - north, west + SIDE - cx, north + SIDE - cy) > SIDE / 2 - 1) return;
  const [left, top] = [Math.round(cx) - SIDE / 2, Math.round(cy) - SIDE / 2];
  const wanted = Array.from({ length: SIDE * SIDE }, (_, i) => {
    const [tileX, tileY] = [left + (i % SIDE), top + Math.floor(i / SIDE)];
    const out = Math.max(Math.abs((i % SIDE) - (SIDE - 1) / 2), Math.abs(Math.floor(i / SIDE) - (SIDE - 1) / 2));
    return { key: `${tileX}/${tileY}`, tileX, tileY, out };
  });
  if (performance.now() > retryAt) {
    // From the middle and out.
    for (const { key, tileX, tileY, out } of wanted.toSorted((a, b) => a.out - b.out)) {
      const later = out > MIDDLE_SIDE / 2;
      if (tiles.has(key)) {
        // The view has got there meanwhile.
        if (!later && unhurried.delete(key)) hurry(GROUND_ZOOM, tileX, tileY);
        continue;
      }
      if (later) unhurried.add(key);
      tiles.set(key, loadTile(key, tileX, tileY, later).catch(() => {
        tiles.delete(key);
        retryAt = performance.now() + RETRY_MS;
      }));
    }
  }
  const missing = wanted.filter(({ key }) => !(tiles.get(key) instanceof Float32Array));
  if (missing.length && (loaded || zoom < MIDDLE_FROM_ZOOM || missing.some(({ out }) => out < MIDDLE_SIDE / 2))) return;

  const next = new Float32Array(SIZE * SIZE);
  wanted.forEach(({ key }, i) => {
    const tile = tiles.get(key);
    if (!(tile instanceof Float32Array)) return;
    const [column, row] = [(i % SIDE) * GROUND_TILE_SIZE, Math.floor(i / SIDE) * GROUND_TILE_SIZE];
    for (let r = 0; r < GROUND_TILE_SIZE; r++) {
      next.set(tile.subarray(r * GROUND_TILE_SIZE, (r + 1) * GROUND_TILE_SIZE), (row + r) * SIZE + column);
    }
  });
  whole = missing.length === 0;
  // The worker remembers them, should the square move.
  if (whole) tiles.clear();
  [heights, west, north, loaded] = [next, left, top, true];
  version++;
}

/** Goes up when the heights change, for what's built on them. */
export const groundVersion = (): number => version;

/** Whether there is a ground to stand on, once risen. */
export const hasGround = (): boolean => loaded;

/** How many times its real height the ground has right now; 0 when flat. */
export const groundScale = (): number => raised;

/** Height above the sea in meters as drawn; 0 outside the loaded square. */
export function heightAt([lon, lat]: Point): number {
  if (!loaded || raised === 0) return 0;
  const { x, y } = MercatorCoordinate.fromLngLat([lon, lat]);
  return trueHeight(x, y) * raised;
}

/** Real height at a point in mercator units (0–1). */
export function trueHeight(x: number, y: number): number {
  const [u, v] = [(x * TILES - west) * GROUND_TILE_SIZE, (y * TILES - north) * GROUND_TILE_SIZE];
  return loaded ? sample(heights, SIZE, u, v) : 0;
}

/** Puts in points where a line runs straight for long, so it can follow the ground. */
export function densify(path: Point[], meters = 90): Point[] {
  const out: Point[] = [];
  path.forEach((b, i) => {
    const a = path[i - 1];
    if (a) {
      const length = Math.hypot((b[0] - a[0]) * 56_800, (b[1] - a[1]) * 111_320);
      const pieces = Math.ceil(length / meters);
      for (let n = 1; n < pieces; n++) out.push([a[0] + ((b[0] - a[0]) * n) / pieces, a[1] + ((b[1] - a[1]) * n) / pieces]);
    }
    out.push(b);
  });
  return out;
}

// --- deck.gl ---------------------------------------------------------------

interface LiftProps {
  heights?: Texture;
  corner?: [number, number];
  raised?: number;
  above?: number;
}

const liftModule = {
  name: "ground",
  dependencies: [project],
  vs: `\
layout(std140) uniform groundUniforms {
  vec2 corner;
  float raised;
  float above;
} ground;
uniform highp sampler2D ground_heights;

float ground_heightAt(vec2 lonLat) {
  vec2 mercator = vec2(lonLat.x / 360.0 + 0.5, 0.5 - log(tan(radians(45.0 + lonLat.y / 2.0))) / (2.0 * 3.14159265));
  vec2 at = (mercator * ${TILES}.0 - ground.corner) * ${GROUND_TILE_SIZE}.0;
  ivec2 cell = ivec2(floor(at));
  if (cell.x < 0 || cell.y < 0 || cell.x >= ${SIZE - 1} || cell.y >= ${SIZE - 1}) return 0.0;
  vec2 share = at - floor(at);
  vec2 upper = vec2(texelFetch(ground_heights, cell, 0).r, texelFetch(ground_heights, cell + ivec2(1, 0), 0).r);
  vec2 lower = vec2(texelFetch(ground_heights, cell + ivec2(0, 1), 0).r, texelFetch(ground_heights, cell + ivec2(1, 1), 0).r);
  vec2 rows = mix(vec2(upper.x, lower.x), vec2(upper.y, lower.y), share.x);
  return mix(rows.x, rows.y, share.y);
}
`,
  inject: {
    // A point's own height is a bridge's, above the sea, and counts where it's above the ground.
    "vs:DECKGL_FILTER_GL_POSITION": `
  float up = max(ground_heightAt(geometry.worldPosition.xy), geometry.worldPosition.z) * ground.raised + ground.above - geometry.worldPosition.z;
  position += project.viewProjectionMatrix * vec4(0.0, 0.0, project_size(up), 0.0);
`,
  },
  getUniforms: ({ heights, corner = [0, 0], raised = 0, above = 0 }: LiftProps = {}) =>
    (heights ? { ground_heights: heights, corner, raised, above } : {}),
  uniformTypes: { corner: "vec2<f32>", raised: "f32", above: "f32" },
} as const;

let texture: { device: Device; version: number; heights: Texture } | null = null;

/** The heights on the graphics card, uploaded when they've changed. */
function heightTexture(device: Device): Texture {
  if (texture?.device === device && texture.version === version) return texture.heights;
  texture?.heights.destroy();
  const size = loaded ? SIZE : 1;
  const uploaded = device.createTexture({
    format: "r32float", width: size, height: size, data: heights,
    sampler: { minFilter: "nearest", magFilter: "nearest" },
  });
  texture = { device, version, heights: uploaded };
  return uploaded;
}

/** Lifts a deck.gl layer's points to the ground, or some meters above it. */
class GroundLift extends LayerExtension<{ above: number }> {
  static override extensionName = "GroundLift";

  override getShaders() {
    return { modules: [liftModule] };
  }

  override draw(this: Layer, _params: unknown, extension: this) {
    this.setShaderModuleProps({
      ground: { heights: heightTexture(this.context.device), corner: [west, north], raised: loaded ? raised : 0, above: extension.opts.above },
    });
  }
}

export const groundLift = [new GroundLift({ above: 0 })];
/** For what lies on something else that groundLift lifts. */
export const liftAbove = (meters: number) => [new GroundLift({ above: meters })];

const riseModule = {
  name: "rise",
  dependencies: [project],
  vs: `\
layout(std140) uniform riseUniforms {
  float raised;
} rise;
`,
  inject: {
    "vs:DECKGL_FILTER_GL_POSITION": `
  position += project.viewProjectionMatrix * vec4(0.0, 0.0, project_size(geometry.worldPosition.z * (rise.raised - 1.0)), 0.0);
`,
  },
  getUniforms: ({ raised = 0 }: LiftProps = {}) => ({ raised }),
  uniformTypes: { raised: "f32" },
} as const;

/** For points that all have a height of their own, also below the ground: they only rise along with it. */
class GroundRise extends LayerExtension {
  static override extensionName = "GroundRise";

  override getShaders() {
    return { modules: [riseModule] };
  }

  override draw(this: Layer) {
    this.setShaderModuleProps({ rise: { raised: loaded ? raised : 0 } });
  }
}

export const groundRise = [new GroundRise()];
