// The metro's and the trains' tracks in the open: ballast, sleepers and rails along the real
// ones at their real height (scripts/tracks.py and rail.py), on the ground, in cuttings and on
// bridges. The metro's stations and the crossing at Gamla stan have tracks of their own
// (stations.ts), so these stop there.
import { PathLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { earcut } from "@math.gl/polygon";
import { railsInOpen, railsInStreets, trainPlatforms } from "./bridges";
import type { Light } from "./daylight";
import { groundLift, groundScale } from "./ground";
import type { Mesh } from "./models";
import { BALLAST, EVEN_LIGHT, PAINTED, SLEEPER, SLEEPER_EVERY_M, STATIONS_FROM_ZOOM, STEEL, stationLanes } from "./stations";

type Vec = [number, number, number];
type RGB = readonly [number, number, number];

const M_LAT = 40.03e6 / 360;
const M_LON = M_LAT * Math.cos((59.32 * Math.PI) / 180);
const STEP_M = 5;
/** Tracks are built and drawn in squares of this size, from pieces about this long. */
const CELL_M = 500;
const PIECE_M = 250;
/** Half the ballast's width on top, and at its foot. */
const BED_M = 2.3;
const FOOT_M = 3.1;
const FOOT_DOWN_M = 1.2;
/** The sides of the trains' platforms go this far down. */
const PLATFORM_DOWN_M = 1.6;
const PLATFORM: RGB = [0.8, 0.79, 0.77];
const PLATFORM_SIDE: RGB = [0.62, 0.61, 0.6];
/** The rails' middle is this far from the track's, and each is this wide. */
const RAIL_M = 1;
const RAIL_WIDE_M = 0.18;
/** This close to a station's track, it's that one. */
const SAME_M = 1.5;
/** Sleepers are thinner than a pixel from further off, where they would only flicker. */
const SLEEPERS_FROM_ZOOM = 16;
const SLEEPERS_WITHIN_M = 700;
/** They come and go over this distance and these many zoom levels, not all at once. */
const SLEEPERS_FADE_M = 200;
const FADE_ZOOM = 0.3;
/** Squares this much farther off than what can be seen are built, to be there when the map gets to them. */
const AHEAD_M = 600;

/** A point of a track in meters from the origin of the map, and right of the way ahead. */
interface Spot {
  at: Vec;
  right: [number, number];
}

interface Cell {
  /** Its middle, in meters. */
  middle: [number, number];
  /** How far its tracks reach from there. */
  reach: number;
  pieces: Vec[][];
  /** Outlines of platforms. */
  platforms: Vec[][];
  meshes?: { bed: Mesh; sleepers: Mesh };
}

let cells: Cell[] | null = null;

const toMeters = ([lon, lat]: readonly number[]): [number, number] => [lon! * M_LON, lat! * M_LAT];
const between = (a: number, b: number, f: number) => a + (b - a) * f;

/** A track as points STEP_M apart, each with a direction halfway between those of its neighbors. */
function spotsOf(points: Vec[]): Spot[] {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const whole = along.at(-1)!;
  const count = Math.max(1, Math.round(whole / STEP_M));
  let i = 1;
  const spots = Array.from({ length: count + 1 }, (_, n): Vec => {
    const s = (whole * n) / count;
    while (i < points.length - 1 && along[i]! < s) i++;
    const f = (s - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
    return points[i]!.map((v, k) => between(points[i - 1]![k]!, v, f)) as Vec;
  });
  return spots.map((at, n) => {
    const [a, b] = [spots[Math.max(0, n - 1)]!, spots[Math.min(count, n + 1)]!];
    const [east, north] = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(east, north) || 1;
    return { at, right: [north / length, -east / length] };
  });
}

interface Lane { points: [number, number][]; west: number; east: number; south: number; north: number }
let lanes: Lane[] | null = null;
/** The tracks that the stations draw. */
function stationTracks(): Lane[] {
  return stationLanes().map((lane) => {
    const points = lane.map(toMeters);
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return { points, west: Math.min(...xs) - SAME_M, east: Math.max(...xs) + SAME_M, south: Math.min(...ys) - SAME_M, north: Math.max(...ys) + SAME_M };
  });
}

function isOn({ points, west, east, south, north }: Lane, [x, y]: Vec): boolean {
  if (x < west || x > east || y < south || y > north) return false;
  return points.some((b, i) => {
    if (i === 0) return false;
    const a = points[i - 1]!;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const f = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1);
    return f >= 0 && f <= 1 && Math.hypot(x - a[0] - dx * f, y - a[1] - dy * f) < SAME_M;
  });
}

function divide(): Cell[] {
  const found = new Map<string, Cell>();
  const put = (piece: Vec[], kind: "pieces" | "platforms" = "pieces") => {
    const [x, y] = piece[piece.length >> 1]!;
    const [c, r] = [Math.floor(x / CELL_M), Math.floor(y / CELL_M)];
    const key = `${c}|${r}`;
    let cell = found.get(key);
    if (!cell) found.set(key, (cell = { middle: [(c + 0.5) * CELL_M, (r + 0.5) * CELL_M], reach: 0, pieces: [], platforms: [] }));
    cell[kind].push(piece);
    for (const p of piece) cell.reach = Math.max(cell.reach, Math.hypot(p[0] - cell.middle[0], p[1] - cell.middle[1]));
  };
  for (const track of railsInOpen()) {
    let piece: Vec[] = [];
    let length = 0;
    track.forEach((point, i) => {
      const at: Vec = [...toMeters(point), point[2]];
      const before = piece.at(-1);
      if (before) length += Math.hypot(at[0] - before[0], at[1] - before[1]);
      piece.push(at);
      if (length < PIECE_M || i === track.length - 1) return;
      put(piece);
      piece = [at];
      length = 0;
    });
    if (piece.length > 1) put(piece);
  }
  for (const outline of trainPlatforms()) put(outline.map((p): Vec => [...toMeters(p), p[2]]), "platforms");
  return [...found.values()];
}

const SUN: Vec = [-0.45, -0.55, 0.7];

/** Flat pieces in one mesh. Its size is known from the start, as a yard has tens of thousands. */
class Quads {
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private at = 0;

  constructor(count: number) {
    this.positions = new Float32Array(count * 18);
    this.colors = new Float32Array(count * 18);
  }

  add(a: Vec, b: Vec, c: Vec, d: Vec, color: RGB): void {
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    // As in Faces in stations.ts.
    const light = 0.8 + (0.22 * (x * SUN[0] + y * SUN[1] + Math.abs(z) * SUN[2])) / (Math.hypot(x, y, z) || 1);
    for (const p of [a, b, c, a, c, d]) {
      for (let k = 0; k < 3; k++) {
        this.positions[this.at] = p[k]!;
        this.colors[this.at++] = color[k]! * light;
      }
    }
  }

  mesh(): Mesh {
    const count = this.positions.length / 3;
    return {
      attributes: {
        POSITION: { value: this.positions, size: 3 },
        NORMAL: { value: new Float32Array(count * 3).fill(1), size: 3 },
        COLOR_0: { value: this.colors, size: 3 },
        TEXCOORD_0: { value: new Float32Array(count * 2), size: 2 },
      },
    };
  }
}

function build({ middle, reach, pieces, platforms }: Cell): { bed: Mesh; sleepers: Mesh } {
  const near = (lanes ??= stationTracks()).filter(({ west, east, south, north }) =>
    west < middle[0] + reach && east > middle[0] - reach && south < middle[1] + reach && north > middle[1] - reach);
  const steps: { a: Spot; b: Spot; count: number }[] = [];
  let count = 0;
  for (const piece of pieces) {
    const spots = spotsOf(piece);
    const taken = spots.map(({ at }) => near.some((lane) => isOn(lane, at)));
    for (let i = 1; i < spots.length; i++) {
      // Rather a few meters twice than a gap.
      if (taken[i - 1] && taken[i]) continue;
      const [a, b] = [spots[i - 1]!, spots[i]!];
      const sleepers = Math.max(1, Math.round(Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1]) / SLEEPER_EVERY_M));
      steps.push({ a, b, count: sleepers });
      count += sleepers;
    }
  }
  const tops = platforms.map((outline) => earcut(outline.flatMap(([x, y]) => [x - middle[0], y - middle[1]])));
  const slabs = platforms.reduce((sum, outline, i) => sum + outline.length + tops[i]!.length / 3, 0);
  const [bed, sleepers] = [new Quads(steps.length * 5 + slabs), new Quads(count)];
  platforms.forEach((outline, n) => {
    const local = outline.map(([x, y, z]): Vec => [x - middle[0], y - middle[1], z]);
    for (let i = 0; i < tops[n]!.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => local[tops[n]![i + k]!]!) as [Vec, Vec, Vec];
      bed.add(a, b, c, c, PLATFORM);
    }
    local.forEach((a, i) => {
      const b = local[(i + 1) % local.length]!;
      bed.add([a[0], a[1], a[2] - PLATFORM_DOWN_M], [b[0], b[1], b[2] - PLATFORM_DOWN_M], b, a, PLATFORM_SIDE);
    });
  });
  for (const { a, b, count: here } of steps) {
    const put = (f: number, side: number, up: number): Vec => [
      between(a.at[0], b.at[0], f) + between(a.right[0], b.right[0], f) * side - middle[0],
      between(a.at[1], b.at[1], f) + between(a.right[1], b.right[1], f) * side - middle[1],
      between(a.at[2], b.at[2], f) + up,
    ];
    const strip = (faces: Quads, from: number, to: number, left: number, right: number, color: RGB, upLeft: number, upRight = upLeft) =>
      faces.add(put(from, left, upLeft), put(to, left, upLeft), put(to, right, upRight), put(from, right, upRight), color);
    strip(bed, 0, 1, -BED_M, BED_M, BALLAST, -0.15);
    strip(bed, 0, 1, -FOOT_M, -BED_M, BALLAST, -FOOT_DOWN_M, -0.15);
    strip(bed, 0, 1, BED_M, FOOT_M, BALLAST, -0.15, -FOOT_DOWN_M);
    for (const side of [-RAIL_M, RAIL_M]) strip(bed, 0, 1, side - RAIL_WIDE_M / 2, side + RAIL_WIDE_M / 2, STEEL, 0.05);
    for (let n = 0; n < here; n++) strip(sleepers, n / here, (n + 0.36) / here, -1.7, 1.7, SLEEPER, -0.06);
  }
  return { bed: bed.mesh(), sleepers: sleepers.mesh() };
}

export interface View {
  light: Light;
  zoom: number;
  center: [number, number];
  /** Meters around the center that can be seen. */
  reach: number;
  ride: boolean;
  /** Where on the map deck.gl's layers go. */
  place: object;
}

let inStreets: [number, number][][] | null = null;

/** Both rails of the tracks laid in streets, with points often enough to follow the ground. */
function streetRails(): [number, number][][] {
  return railsInStreets().flatMap((track) => {
    const spots = spotsOf(track.map((p): Vec => [...toMeters(p), 0]));
    return [-RAIL_M, RAIL_M].map((side) => spots.map(({ at, right }): [number, number] =>
      [(at[0] + right[0] * side) / M_LON, (at[1] + right[1] * side) / M_LAT]));
  });
}

export function trackLayers({ light, zoom, center, reach, ride, place }: View): (SimpleMeshLayer | PathLayer<[number, number][]>)[] {
  const share = (value: number) => Math.min(1, Math.max(0, value));
  const shown = ride ? 1 : share((zoom - STATIONS_FROM_ZOOM) / FADE_ZOOM + 1);
  if (shown === 0 || groundScale() === 0) return [];
  // The bridges' file may not have come yet.
  if (!railsInOpen().length) return [];
  cells ??= divide();
  const [x, y] = toMeters(center);
  const near = cells
    .map((cell) => ({ cell, away: Math.max(0, Math.hypot(cell.middle[0] - x, cell.middle[1] - y) - cell.reach) }))
    .filter(({ away }) => away < reach + AHEAD_M)
    .sort((a, b) => a.away - b.away);
  const layers: (SimpleMeshLayer | PathLayer<[number, number][]>)[] = [new PathLayer<[number, number][]>({
    id: "street-rails",
    ...place,
    data: (inStreets ??= streetRails()),
    extensions: groundLift,
    getPath: (d) => d,
    getWidth: RAIL_WIDE_M,
    widthUnits: "meters",
    getColor: STEEL.map((c, i) => c * PAINTED[light][i]!) as Vec,
    opacity: shown,
    parameters: { depthCompare: "always", depthWriteEnabled: false },
    updateTriggers: { getColor: light },
  })];
  let built = false;
  for (const { cell, away } of near) {
    const sleepers = share((SLEEPERS_WITHIN_M - away) / SLEEPERS_FADE_M) * (ride ? 1 : share((zoom - SLEEPERS_FROM_ZOOM) / FADE_ZOOM));
    if (!cell.meshes) {
      // One for each picture, so the map doesn't stop.
      if (built) continue;
      cell.meshes = build(cell);
      built = true;
    }
    const { middle, meshes } = cell;
    for (const [part, mesh] of Object.entries(meshes) as ["bed" | "sleepers", Mesh][]) {
      layers.push(new SimpleMeshLayer<Vec>({
        id: `track-${middle.join("-")}-${part}`,
        ...place,
        data: ORIGIN,
        mesh,
        visible: part === "bed" ? away < reach : sleepers > 0,
        opacity: part === "bed" ? shown : sleepers,
        getPosition: [middle[0] / M_LON, middle[1] / M_LAT, 0],
        getTransformMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, groundScale(), 0, 0, 0, 0, 1],
        getColor: PAINTED[light],
        parameters: { cullMode: "none" },
        material: EVEN_LIGHT,
        updateTriggers: { getColor: light, getTransformMatrix: groundScale() },
      }));
    }
  }
  return layers;
}

const ORIGIN: Vec[] = [[0, 0, 0]];
