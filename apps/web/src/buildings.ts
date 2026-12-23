// The city in 3D: solid buildings from the base map's vector tiles, in one color
// or, in the aerial theme, with the photo itself on their roofs and facades in
// typical Stockholm colors. A custom MapLibre layer, since MapLibre's own
// extruded buildings only take flat colors and can't move one by one: on a ride,
// houses in the way sink into the ground and rise again (makeWay).
import { VectorTile } from "@mapbox/vector-tile";
import earcut from "earcut";
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from "maplibre-gl";
import { MercatorCoordinate } from "maplibre-gl";
import Pbf from "pbf";
import type { PathPoint } from "./bridges";
import { groundScale, groundVersion, trueHeight } from "./ground";

/** Zoom level of the building tiles: the closest one the base map has. */
const TILE_ZOOM = 15;
const TILES = 2 ** TILE_ZOOM;
const EARTH_M = 40_075_017;
const STOCKHOLM_LAT = 59.33;
/** A tile's side on the ground. */
const TILE_M = (EARTH_M * Math.cos((STOCKHOLM_LAT * Math.PI) / 180)) / TILES;
/** One meter up, in MapLibre's mercator units. */
const METER = MercatorCoordinate.fromLngLat([18, STOCKHOLM_LAT], 1).z;

/** The buildings rise from the ground between these zoom levels. */
const RISE_FROM = 14;
const RISE_TO = 15.2;
const GROW_MS = 700;

/** Tiles drawn at once, nearest first. */
const MAX_DRAWN = 40;
/** Tiles kept in memory. */
const MAX_KEPT = 50;
const MAX_LOADING = 4;
const RETRY_MS = 15_000;
/** Photos this many zoom levels closer than the tile, for the nearest and the rest. */
const NEAR_DETAIL = 2;
const FAR_DETAIL = 1;
const NEAR_TILES = 8;

/** Roof colors are sampled this far in from the edge, clear of the street. */
const INSET_M = 1.6;

/** x, y (0–1 in the tile), height; photo u, v; along the wall, up the wall, tone, light. */
const FLOATS = 9;

/** Houses make way this far around the ridden vehicle, and take this long to sink. */
const WAY_REACH_M = 330;
const OTHERS_REACH_M = 900;
const OTHERS_WIDTH_M = 2;
const SINK_MS = 1100;

/** The aerial photos, and their look on the ground, which the roofs have to match. */
export interface PhotoLook {
  /** URL template with {z}, {x} and {y}. */
  tiles: string;
  brightnessMin: number;
  brightnessMax: number;
  saturation: number;
}

/** Photos, or one plain color. */
export type Look = PhotoLook | { color: [number, number, number] };

/** What the houses make way for: a vehicle on its path, and the camera watching it. */
export interface Way {
  path: PathPoint[];
  at: PathPoint;
  /** Meters on either side of the path. */
  width: number;
  eye: [number, number];
  /** Meters above the ground the vehicle is on. */
  eyeHeight: number;
  /** The stretches other vehicles nearby are on. */
  others: [from: [number, number], to: [number, number]][];
}

/** In tiles, counted from the map's northwest corner; one tile is TILE_M wide. */
interface Point {
  x: number;
  y: number;
}

/** One building as drawn, which can sink into the ground on its own. */
interface House {
  outline: Point[];
  west: number;
  east: number;
  north: number;
  south: number;
  top: number;
  /** Shared by an outline and its parts, which sink together. */
  group: number;
  firstVertex: number;
  vertices: number;
  /** Real height of the ground it stands on, in meters above the sea. */
  ground: number;
  /** 0 standing, 1 gone. */
  sunk: number;
  sinking: boolean;
  /** Whether it has moved since it was last uploaded, or still does. */
  changed: boolean;
}

interface MeshData {
  vertices: Float32Array;
  indices: Uint32Array;
  houses: House[];
}

interface Mesh {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  sunkBuffer: WebGLBuffer;
  groundBuffer: WebGLBuffer;
  /** Which vertices are at the foot of a wall. */
  feet: Uint8Array;
  /** The version of the ground the houses were last placed on. */
  groundVersion: number;
  count: number;
  houses: House[];
}

interface Tile {
  x: number;
  y: number;
  /** Undefined until loaded, null for a tile without buildings. */
  mesh: Mesh | null | undefined;
  texture: WebGLTexture | null;
  /** Zoom levels the photo is closer than the tile. */
  detail: number;
  loading: boolean;
  /** Not before this time, after a failed load. */
  retryAt: number;
  shownAt: number;
  usedAt: number;
}

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform float u_rise;
uniform float u_ground;
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_photo;
layout(location = 2) in vec4 a_wall;
layout(location = 3) in float a_sunk;
layout(location = 4) in float a_ground;
out vec2 v_tile;
out vec2 v_photo;
out vec4 v_wall;
void main() {
  v_tile = a_position.xy;
  v_photo = a_photo;
  v_wall = a_wall;
  // A house that's gone leaves the ground, and the lines on it, uncovered.
  gl_Position = a_sunk >= 1.0 ? vec4(2.0, 2.0, 2.0, 1.0)
    : u_matrix * vec4(a_position.xy, a_ground * u_ground + a_position.z * u_rise * (1.0 - smoothstep(0.0, 1.0, a_sunk)), 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_photo;
uniform vec3 u_look;
// A plain color, or below zero for photos.
uniform vec3 u_color;
in vec2 v_tile;
in vec2 v_photo;
in vec4 v_wall;
out vec4 color;

// Plaster and brick, as in the inner city.
const vec3 TONES[6] = vec3[6](
  vec3(0.80, 0.66, 0.46), vec3(0.84, 0.77, 0.64), vec3(0.72, 0.52, 0.38),
  vec3(0.76, 0.73, 0.67), vec3(0.62, 0.40, 0.31), vec3(0.83, 0.71, 0.60)
);

void main() {
  // Tiles overlap a little at the edges; each draws only its own part.
  if (v_tile.x < 0.0 || v_tile.y < 0.0 || v_tile.x > 1.0 || v_tile.y > 1.0) discard;
  bool wall = v_wall.z >= 0.0;
  // Walls are darker towards the street.
  float shade = wall ? v_wall.w * mix(0.76, 1.0, smoothstep(0.0, 14.0, v_wall.y)) : 1.0;
  if (u_color.r >= 0.0) {
    color = vec4(u_color * shade, 1.0);
    return;
  }
  vec3 rgb = wall ? textureLod(u_photo, v_photo, 3.0).rgb : texture(u_photo, v_photo).rgb;
  // The same steps as MapLibre's raster layer.
  rgb += (dot(rgb, vec3(1.0 / 3.0)) - rgb) * u_look.z;
  rgb = mix(vec3(u_look.x), vec3(u_look.y), rgb);
  if (wall) {
    rgb = mix(rgb, TONES[int(v_wall.z + 0.5)] * 0.8, 0.6);
    // Rows of windows, fading out before they get small enough to flicker.
    vec2 cell = v_wall.xy / vec2(3.0, 3.3);
    vec2 blur = fwidth(cell);
    vec2 at = abs(fract(cell) - 0.5);
    vec2 inside = smoothstep(vec2(0.0), blur + 0.02, vec2(0.2, 0.27) - at);
    float seen = 1.0 - smoothstep(0.15, 0.45, max(blur.x, blur.y));
    rgb *= 1.0 - 0.5 * inside.x * inside.y * seen;
    rgb *= shade;
  }
  color = vec4(rgb, 1.0);
}`;

const fill = (template: string, z: number, x: number, y: number) =>
  template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));

/** Twice a ring's area, positive for outer rings in a vector tile. */
function signedArea(ring: Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

/** Most small houses have no height in the data: guess from the ground they cover. */
function typicalHeight(squareMeters: number): number {
  if (squareMeters < 60) return 3;
  if (squareMeters < 260) return 6;
  return squareMeters < 600 ? 9 : 12;
}

interface Building {
  /** The outline, then any courtyards. */
  rings: Point[][];
  /** On the ground, in square meters. */
  area: number;
  base: number;
  top: number;
  part: boolean;
  /** Shared by an outline and its parts. */
  group: number;
}

function contains(ring: Point[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * A building with a tower is in the data both as an outline, as tall as the
 * tower, and as its parts. The outline would hide the parts, so it's lowered.
 */
function lowerOutlines(buildings: Building[]): void {
  const parts = buildings.filter((b) => b.part).map((part) => {
    const ring = part.rings[0]!;
    const middle = (axis: "x" | "y") => ring.reduce((sum, p) => sum + p[axis], 0) / ring.length;
    return { part, x: middle("x"), y: middle("y") };
  });
  for (const outline of buildings) {
    if (outline.part) continue;
    const inside = parts.filter(({ x, y }) => contains(outline.rings[0]!, x, y)).map(({ part }) => part);
    if (inside.length === 0) continue;
    for (const part of inside) part.group = outline.group;
    const lowest = Math.min(...inside.map((part) => part.top));
    const covered = inside.reduce((sum, part) => sum + part.area, 0) > outline.area * 0.6;
    outline.top = Math.min(outline.top, covered ? lowest : Math.max(lowest, typicalHeight(outline.area)));
  }
}

/** Tiles' distance from a point to a line between two others. */
function distanceTo(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const share = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * share - p.x, a.y + dy * share - p.y);
}

/** Whether a house stands within some distance of a line. */
function isNear({ outline, west, east, north, south }: House, a: Point, b: Point, within: number): boolean {
  if (Math.max(a.x, b.x) < west - within || Math.min(a.x, b.x) > east + within) return false;
  if (Math.max(a.y, b.y) < north - within || Math.min(a.y, b.y) > south + within) return false;
  if (contains(outline, a.x, a.y) || contains(outline, b.x, b.y)) return true;
  const side = (p: Point, q: Point, o: Point) => Math.sign((q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x));
  return outline.some((p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    if (side(a, b, p) !== side(a, b, q) && side(p, q, a) !== side(p, q, b)) return true;
    return Math.min(distanceTo(p, a, b), distanceTo(q, a, b), distanceTo(a, p, q), distanceTo(b, p, q)) < within;
  });
}

/** Whether two pieces from neighboring tiles, which overlap a little, are the same house. */
function isOtherHalf(a: House, b: House): boolean {
  return Math.abs(a.top - b.top) < 0.5 && a.west < b.east && b.west < a.east && a.north < b.south && b.north < a.south;
}

function buildMesh(data: ArrayBuffer, tileX: number, tileY: number): MeshData | null {
  const layer = new VectorTile(new Pbf(new Uint8Array(data))).layers["buildings"];
  if (!layer) return null;
  const vertices: number[] = [];
  const indices: number[] = [];
  const meters = TILE_M / layer.extent;
  const inset = INSET_M / TILE_M;

  const buildings: Building[] = [];
  const houses: House[] = [];
  const addBuilding = (rings: Building["rings"], { height, min_height, kind }: Record<string, unknown>) => {
    const area = (rings.reduce((sum, ring) => sum + signedArea(ring), 0) / 2) * meters ** 2;
    buildings.push({
      rings,
      area,
      base: typeof min_height === "number" ? min_height : 0,
      top: typeof height === "number" ? height : typicalHeight(area),
      part: kind === "building_part",
      group: buildings.length,
    });
  };

  const raise = ({ rings, base, top, group }: Building) => {
    if (top <= base) return;
    const first = rings[0]![0]!;
    const tone = Math.abs(Math.round(first.x * 7 + first.y * 13)) % 6;

    const roof = vertices.length / FLOATS;
    const flat: number[] = [];
    const holes: number[] = [];
    for (const ring of rings) {
      if (flat.length > 0) holes.push(flat.length / 2);
      for (const { x, y } of ring) {
        const [u, v] = [x / layer.extent, y / layer.extent];
        flat.push(u, v);
        vertices.push(u, v, top, u, v, 0, 0, -1, 1);
      }
    }
    for (const i of earcut(flat, holes)) indices.push(roof + i);

    for (const ring of rings) {
      let along = 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length === 0) continue;
        // Outwards, with y pointing south.
        const [nx, ny] = [(b.y - a.y) / length, -(b.x - a.x) / length];
        // The sun stands in the southwest, as in the photos.
        const light = 0.86 + 0.2 * (ny * 0.8 - nx * 0.6);
        const wall = vertices.length / FLOATS;
        for (const [point, distance] of [[a, along], [b, along + length * meters]] as const) {
          const [u, v] = [point.x / layer.extent, point.y / layer.extent];
          for (const height of [base, top]) {
            vertices.push(u, v, height, u - nx * inset, v - ny * inset, distance, height, tone, light);
          }
        }
        indices.push(wall, wall + 1, wall + 2, wall + 2, wall + 1, wall + 3);
        along += length * meters;
      }
    }

    const outline = rings[0]!.map(({ x, y }) => ({ x: tileX + x / layer.extent, y: tileY + y / layer.extent }));
    const [xs, ys] = [outline.map((p) => p.x), outline.map((p) => p.y)];
    houses.push({
      outline, top, group,
      west: Math.min(...xs), east: Math.max(...xs), north: Math.min(...ys), south: Math.max(...ys),
      firstVertex: roof, vertices: vertices.length / FLOATS - roof,
      ground: 0, sunk: 0, sinking: false, changed: false,
    });
  };

  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    // House numbers are points in the same layer.
    if (feature.type !== 3 || Number(feature.properties["layer"] ?? 0) < 0) continue;
    let building: Point[][] = [];
    for (const closed of feature.loadGeometry()) {
      const ring = closed.slice(0, -1);
      if (ring.length < 3) continue;
      if (signedArea(ring) > 0) {
        if (building.length > 0) addBuilding(building, feature.properties);
        building = [ring];
      } else if (building.length > 0) {
        building.push(ring);
      }
    }
    if (building.length > 0) addBuilding(building, feature.properties);
  }
  lowerOutlines(buildings);
  buildings.forEach(raise);
  return indices.length > 0 ? { vertices: new Float32Array(vertices), indices: new Uint32Array(indices), houses } : null;
}

/** The map's matrix moved to a tile: x and y as 0–1 within it, z in meters. */
function tileMatrix(m: ArrayLike<number>, x: number, y: number): Float32Array {
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row++) {
    out[row] = m[row]! / TILES;
    out[4 + row] = m[4 + row]! / TILES;
    out[8 + row] = m[8 + row]! * METER;
    out[12 + row] = m[12 + row]! + (m[row]! * x + m[4 + row]! * y) / TILES;
  }
  return out;
}

/** Whether any part of a tile, up to a tall building's height on a hill, can be in view. */
function inView(m: Float32Array): boolean {
  const outside = [0, 0, 0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const [x, y, z] = [corner & 1, (corner >> 1) & 1, corner & 4 ? 200 : 0];
    const at = (row: number) => m[row]! * x + m[4 + row]! * y + m[8 + row]! * z + m[12 + row]!;
    const w = at(3);
    if (at(0) < -w) outside[0]!++;
    if (at(0) > w) outside[1]!++;
    if (at(1) < -w) outside[2]!++;
    if (at(1) > w) outside[3]!++;
    if (w <= 0) outside[4]!++;
  }
  return !outside.includes(8);
}

export class Buildings implements CustomLayerInterface {
  readonly type = "custom";
  readonly renderingMode = "3d";

  private map: MapLibreMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: Record<"matrix" | "rise" | "ground" | "photo" | "look" | "color", WebGLUniformLocation | null> | null = null;
  /** Stands in for the photo when there is none. */
  private blank: WebGLTexture | null = null;
  private readonly tiles = new Map<string, Tile>();
  private loading = 0;
  private aborter = new AbortController();
  private drawnAt = 0;
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** @param source URL template with {z}, {x} and {y}. */
  constructor(readonly id: string, private readonly source: string, private look: Look) {}

  /** Changes what the buildings look like, keeping the ones already loaded. */
  setLook(look: Look): void {
    if (look === this.look) return;
    this.look = look;
    for (const tile of this.tiles.values()) {
      if (tile.texture) this.gl?.deleteTexture(tile.texture);
      tile.texture = null;
      tile.detail = 0;
    }
    this.map?.triggerRepaint();
  }

  /** Lets the houses in the way of a ride sink; null lets them all rise again. Called every frame. */
  makeWay(way: Way | null): void {
    const all: { house: House; tile: Tile }[] = [];
    for (const tile of this.tiles.values()) {
      for (const house of tile.mesh?.houses ?? []) {
        house.sinking = false;
        if (way) all.push({ house, tile });
      }
    }
    this.map?.triggerRepaint();
    if (!way) return;

    const toPoint = ([lon, lat]: Readonly<PathPoint>): Point => {
      const { x, y } = MercatorCoordinate.fromLngLat([lon, lat]);
      return { x: x * TILES, y: y * TILES };
    };
    const [at, eye] = [toPoint(way.at), toPoint(way.eye)];
    const reach = WAY_REACH_M / TILE_M;
    const path = way.path.map(toPoint);
    const ahead = path.slice(1).map((b, i) => [path[i]!, b] as const).filter(([a, b]) => distanceTo(at, a, b) < reach);

    const within = (distance: number) => all.filter(({ house: { west, east, north, south } }) =>
      Math.hypot(Math.max(west - at.x, 0, at.x - east), Math.max(north - at.y, 0, at.y - south)) < distance);
    const near = within(reach);
    const around = within(OTHERS_REACH_M / TILE_M);
    const others = way.others.map(([from, to]) => [toPoint(from), toPoint(to)] as const)
      .filter(([from]) => Math.hypot(from.x - at.x, from.y - at.y) < OTHERS_REACH_M / TILE_M);
    const inTheWay = (house: House): boolean => {
      if (ahead.some(([a, b]) => isNear(house, a, b, way.width / TILE_M))) return true;
      if (!isNear(house, eye, at, 6 / TILE_M)) return false;
      // Below the line of sight it hides nothing.
      const middle = { x: (house.west + house.east) / 2, y: (house.north + house.south) / 2 };
      const fromVehicle = Math.min(1, Math.hypot(middle.x - at.x, middle.y - at.y) / Math.hypot(eye.x - at.x, eye.y - at.y));
      const raisedBy = (house.ground - trueHeight(at.x / TILES, at.y / TILES)) * groundScale();
      return house.top + raisedBy > way.eyeHeight * fromVehicle * 0.7;
    };

    const sink = near.filter(({ house }) => inTheWay(house));
    sink.push(...around.filter(({ house }) => others.some(([a, b]) => isNear(house, a, b, OTHERS_WIDTH_M / TILE_M))));
    // An outline takes its parts along, and a house cut by the edge of a tile its other half.
    for (let next = sink.pop(); next; next = sink.pop()) {
      const { house, tile } = next;
      if (house.sinking) continue;
      house.sinking = true;
      // One that has only just loaded has nothing to sink from.
      if (house.sunk < 1 && performance.now() - tile.shownAt < 300) {
        house.sunk = 1;
        house.changed = true;
      }
      const cut = house.west <= tile.x || house.east >= tile.x + 1 || house.north <= tile.y || house.south >= tile.y + 1;
      for (const other of around) {
        if (other.house.sinking) continue;
        const sameTile = other.tile === tile;
        if (sameTile ? other.house.group === house.group : cut && isOtherHalf(house, other.house)) sink.push(other);
      }
    }
  }

  onAdd(map: MapLibreMap, context: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (!(context instanceof WebGL2RenderingContext)) return;
    const gl = context;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn("3D buildings are off:", gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      return;
    }
    const uniform = (name: string) => gl.getUniformLocation(program, `u_${name}`);
    this.uniforms = {
      matrix: uniform("matrix"), rise: uniform("rise"), ground: uniform("ground"), photo: uniform("photo"),
      look: uniform("look"), color: uniform("color"),
    };
    this.blank = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    this.aborter = new AbortController();
    this.map = map;
    this.gl = gl;
    this.program = program;
  }

  onRemove(): void {
    this.aborter.abort();
    for (const tile of this.tiles.values()) this.free(tile);
    this.tiles.clear();
    this.gl?.deleteTexture(this.blank);
    this.gl?.deleteProgram(this.program);
    this.map = this.gl = this.program = this.uniforms = this.blank = null;
  }

  render(_: WebGLRenderingContext | WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const { map, gl, uniforms, look } = this;
    if (!map || !gl || !uniforms) return;
    const rise = Math.min(1, (map.getZoom() - RISE_FROM) / (RISE_TO - RISE_FROM));
    if (rise <= 0) return;

    const now = performance.now();
    const step = this.still ? 1 : Math.min(100, now - this.drawnAt) / SINK_MS;
    this.drawnAt = now;
    let moving = false;

    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uniforms.photo, 0);
    gl.uniform1f(uniforms.ground, groundScale());
    if ("color" in look) {
      const [red, green, blue] = look.color;
      gl.uniform3f(uniforms.color, red / 255, green / 255, blue / 255);
    } else {
      gl.uniform3f(uniforms.color, -1, -1, -1);
      gl.uniform3f(uniforms.look, look.brightnessMin, look.brightnessMax, -look.saturation);
    }

    this.visibleTiles(input.defaultProjectionData.mainMatrix as ArrayLike<number>).forEach(({ x, y, matrix }, order) => {
      const tile = this.request(x, y, order < NEAR_TILES ? NEAR_DETAIL : FAR_DETAIL);
      tile.usedAt = now;
      const { mesh } = tile;
      const texture = "color" in look ? this.blank : tile.texture;
      if (!mesh || !texture) return;
      tile.shownAt ||= now;
      const grown = this.still ? 1 : Math.min(1, (now - tile.shownAt) / GROW_MS);
      if (grown < 1) moving = true;
      if (this.moveHouses(gl, mesh, step)) moving = true;
      if (mesh.groundVersion !== groundVersion()) this.placeOnGround(gl, mesh);
      gl.uniformMatrix4fv(uniforms.matrix, false, matrix);
      gl.uniform1f(uniforms.rise, rise * (1 - (1 - grown) ** 3));
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    });
    gl.bindVertexArray(null);
    this.trim();
    if (moving) map.triggerRepaint();
  }

  /** Stands the houses on the ground: level roofs, and walls reaching down to the lowest corner. */
  private placeOnGround(gl: WebGL2RenderingContext, mesh: Mesh): void {
    const { houses, feet } = mesh;
    const under = houses.map(({ outline }) => outline.map(({ x, y }) => trueHeight(x / TILES, y / TILES)));
    // The parts of a building share one level.
    const levels = new Map<number, number[]>();
    houses.forEach(({ group }, i) => levels.set(group, [...(levels.get(group) ?? []), ...under[i]!]));
    const heights = new Float32Array(feet.length);
    houses.forEach((house, i) => {
      const level = levels.get(house.group)!;
      house.ground = level.reduce((sum, h) => sum + h, 0) / level.length;
      const lowest = Math.min(...under[i]!);
      for (let v = house.firstVertex; v < house.firstVertex + house.vertices; v++) heights[v] = feet[v] ? lowest : house.ground;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.groundBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, heights, gl.DYNAMIC_DRAW);
    mesh.groundVersion = groundVersion();
  }

  /** Takes sinking and rising houses a step further; true while any is on its way. */
  private moveHouses(gl: WebGL2RenderingContext, { houses, sunkBuffer }: Mesh, step: number): boolean {
    let moving = false;
    for (const house of houses) {
      const goal = house.sinking ? 1 : 0;
      if (house.sunk === goal && !house.changed) continue;
      house.sunk = house.sinking ? Math.min(1, house.sunk + step) : Math.max(0, house.sunk - step);
      house.changed = house.sunk !== goal;
      gl.bindBuffer(gl.ARRAY_BUFFER, sunkBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, house.firstVertex * 4, new Float32Array(house.vertices).fill(house.sunk));
      moving ||= house.changed;
    }
    return moving;
  }

  /** The tiles in view, nearest the middle of the map first. */
  private visibleTiles(mainMatrix: ArrayLike<number>) {
    const center = MercatorCoordinate.fromLngLat(this.map!.getCenter());
    const [cx, cy] = [center.x * TILES, center.y * TILES];
    const found: { x: number; y: number; distance: number; matrix: Float32Array }[] = [];
    for (let x = Math.floor(cx) - 6; x <= cx + 6; x++) {
      for (let y = Math.floor(cy) - 6; y <= cy + 6; y++) {
        const matrix = tileMatrix(mainMatrix, x, y);
        if (inView(matrix)) found.push({ x, y, matrix, distance: Math.hypot(x + 0.5 - cx, y + 0.5 - cy) });
      }
    }
    return found.sort((a, b) => a.distance - b.distance).slice(0, MAX_DRAWN);
  }

  private request(x: number, y: number, detail: number): Tile {
    const key = `${x}/${y}`;
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = { x, y, mesh: undefined, texture: null, detail: 0, loading: false, retryAt: 0, shownAt: 0, usedAt: 0 };
      this.tiles.set(key, tile);
    }
    // A tile without buildings has no use for its photo.
    const wanted = tile.mesh === undefined || (tile.mesh !== null && "tiles" in this.look && tile.detail < detail);
    if (wanted && !tile.loading && this.loading < MAX_LOADING && performance.now() >= tile.retryAt) void this.load(tile, detail);
    return tile;
  }

  private async load(tile: Tile, detail: number): Promise<void> {
    const { signal } = this.aborter;
    const { look } = this;
    tile.loading = true;
    this.loading++;
    try {
      const [mesh, photos] = await Promise.all([
        tile.mesh === undefined ? this.fetchMesh(tile, signal) : undefined,
        "tiles" in look ? this.fetchPhotos(look.tiles, tile, detail, signal) : null,
      ]);
      const { gl } = this;
      // The map's style was changed, or the tile left the view, while loading.
      if (signal.aborted || !gl || this.tiles.get(`${tile.x}/${tile.y}`) !== tile) return;
      if (mesh !== undefined) tile.mesh = mesh && this.upload(gl, mesh);
      if (photos && tile.mesh && look === this.look) {
        if (tile.texture) gl.deleteTexture(tile.texture);
        tile.texture = this.createTexture(gl, photos, detail);
        tile.detail = detail;
      }
    } catch {
      // The ground stays bare until it works.
      tile.retryAt = performance.now() + RETRY_MS;
    } finally {
      tile.loading = false;
      this.loading--;
      if (!signal.aborted) this.map?.triggerRepaint();
    }
  }

  private async fetchMesh({ x, y }: Tile, signal: AbortSignal): Promise<MeshData | null> {
    const response = await fetch(fill(this.source, TILE_ZOOM, x, y), { signal });
    // Open water has no tile at all.
    if (response.status === 404 || response.status === 204) return null;
    if (!response.ok) throw new Error(`Building tile: ${response.status}`);
    return buildMesh(await response.arrayBuffer(), x, y);
  }

  private fetchPhotos(template: string, { x, y }: Tile, detail: number, signal: AbortSignal): Promise<ImageBitmap[]> {
    const side = 2 ** detail;
    return Promise.all(Array.from({ length: side * side }, async (_, i) => {
      const url = fill(template, TILE_ZOOM + detail, x * side + (i % side), y * side + Math.floor(i / side));
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`Aerial photo: ${response.status}`);
      return createImageBitmap(await response.blob());
    }));
  }

  private upload(gl: WebGL2RenderingContext, { vertices, indices, houses }: MeshData): Mesh {
    const vao = gl.createVertexArray();
    const [vertexBuffer, indexBuffer, sunkBuffer, groundBuffer] = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    for (const [location, size, offset] of [[0, 3, 0], [1, 2, 3], [2, 4, 5]] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
    }
    for (const [location, buffer] of [[3, sunkBuffer], [4, groundBuffer]] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, (vertices.length / FLOATS) * 4, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 1, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    // Heights are the third number of each vertex.
    const feet = Uint8Array.from({ length: vertices.length / FLOATS }, (_, v) => (vertices[v * FLOATS + 2] === 0 ? 1 : 0));
    return { vao, buffers: [vertexBuffer, indexBuffer, sunkBuffer, groundBuffer], sunkBuffer, groundBuffer, feet, groundVersion: 0, count: indices.length, houses };
  }

  /** Puts the photos together to one texture for the tile. */
  private createTexture(gl: WebGL2RenderingContext, photos: ImageBitmap[], detail: number): WebGLTexture {
    const side = 2 ** detail;
    const size = side * 256;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texStorage2D(gl.TEXTURE_2D, Math.log2(size) + 1, gl.RGBA8, size, size);
    photos.forEach((photo, i) => {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, (i % side) * 256, Math.floor(i / side) * 256, gl.RGBA, gl.UNSIGNED_BYTE, photo);
      photo.close();
    });
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Lets go of the tiles that were in view longest ago. */
  private trim(): void {
    if (this.tiles.size <= MAX_KEPT) return;
    const oldest = [...this.tiles].filter(([, t]) => !t.loading).sort(([, a], [, b]) => a.usedAt - b.usedAt);
    for (const [key, tile] of oldest.slice(0, this.tiles.size - MAX_KEPT)) {
      this.free(tile);
      this.tiles.delete(key);
    }
  }

  private free({ mesh, texture }: Tile): void {
    const { gl } = this;
    if (!gl) return;
    if (texture) gl.deleteTexture(texture);
    if (!mesh) return;
    gl.deleteVertexArray(mesh.vao);
    for (const buffer of mesh.buffers) gl.deleteBuffer(buffer);
  }
}
