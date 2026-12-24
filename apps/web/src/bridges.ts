// The region's bridges, from OpenStreetMap, with the height of their decks. The
// elevation model only has the ground and water below them, so traffic would dive.
// The heights are worked out from the ground at both ends; the highest bridges
// have their real clearance.
import { SolidPolygonLayer } from "@deck.gl/layers";
import type { Mode } from "./api";
import { groundLift, groundScale, heightAt } from "./ground";
import type { Light } from "./daylight";
import { DEEP, isDeep } from "./tunnels";

type Point = [number, number];
/** A point on a line or path; on a bridge with the deck's height above the sea in meters, in a tunnel with the track's (see DEEP). */
export type PathPoint = [number, number] | [number, number, number];
export type Traffic = Mode | "regional";

interface Stretch {
  a: [number, number, number];
  b: [number, number, number];
  track: Track;
  /** How close a line has to be to be moved onto it, in meters. */
  reach: number;
}

/** What a bridge carries: a road, or one kind of track. */
enum Track { Road, Rail, Metro, Tram }
const TRACK_OF: Record<Exclude<Traffic, "ferry">, Track> = {
  bus: Track.Road, rail: Track.Rail, regional: Track.Rail, metro: Track.Metro, tram: Track.Tram,
};

type Part = "deck" | "side" | "pillar";
interface Face {
  polygon: [number, number, number][];
  part: Part;
  rail: boolean;
}

const M_LAT = 111_320;
const M_LON = 56_800;
/** Timetable lines this close to a bridge, in meters, are moved onto it. */
const SNAP_M = 14;
/** Buses have been laid in their lane on the street, and the metro on its track, so on a deck they stay there. */
const IN_LANE_M = 6;
/** Lidingöbanan is drawn well beside its new bridge, so trams reach further for the longest ones. */
const SNAP_LONG_M = 65;
const LONG_M = 500;
/** Points on a deck are at most this far apart, so lines follow its arch. */
const STEP_M = 20;
/** Bridges are closed boxes of this thickness, with a parapet. */
const THICK_M = 1.6;
const PARAPET_M = 0.9;
const PILLAR_EVERY_M = 60;
/** The map's own drawing of a bridge ends this much inside the deck, so roads meeting it aren't taken for it. */
const FOOTPRINT_INSET_M = 8;

const CELL_LON = 0.0008;
const CELL_LAT = 0.0004;
const cellOf = (column: number, row: number) => column * 1e6 + row;
const cells = new Map<number, Stretch[]>();
const faces: Face[] = [];
/** The decks from above, for leaving out the map's own flat bridges below them. */
export const footprints: Point[][][] = [];

export async function loadBridges(): Promise<void> {
  if (faces.length) return;
  const { default: bridges } = await import("./data/bridges.json");
  for (const [track, width, ...flat] of bridges as number[][]) {
    const points: [number, number, number][] = [];
    for (let i = 0; i < flat.length; i += 3) points.push([flat[i]!, flat[i + 1]!, flat[i + 2]!]);
    const length = points.reduce((sum, b, i) => sum + (i ? Math.hypot((b[0] - points[i - 1]![0]) * M_LON, (b[1] - points[i - 1]![1]) * M_LAT) : 0), 0);
    const reach = track === Track.Tram && length > LONG_M ? SNAP_LONG_M : SNAP_M;
    points.forEach((b, i) => i && index({ a: points[i - 1]!, b, track: track as Track, reach }));
    // Those at Gamla stan are drawn with the station (stations.ts).
    if (width) build(points, width, track !== Track.Road);
  }
}

function index(stretch: Stretch): void {
  const { a, b, reach } = stretch;
  const [reachX, reachY] = [reach / M_LON, reach / M_LAT];
  for (let c = Math.floor((Math.min(a[0], b[0]) - reachX) / CELL_LON); c <= (Math.max(a[0], b[0]) + reachX) / CELL_LON; c++) {
    for (let r = Math.floor((Math.min(a[1], b[1]) - reachY) / CELL_LAT); r <= (Math.max(a[1], b[1]) + reachY) / CELL_LAT; r++) {
      const there = cells.get(cellOf(c, r));
      if (there) there.push(stretch);
      else cells.set(cellOf(c, r), [stretch]);
    }
  }
}

/** Both edges of a deck. Each corner is square to the bend, so the pieces meet. */
function edgesOf(points: [number, number, number][], half: number) {
  return points.map((p, i) => {
    const [from, to] = [points[Math.max(0, i - 1)]!, points[Math.min(points.length - 1, i + 1)]!];
    const [east, north] = [(to[0] - from[0]) * M_LON, (to[1] - from[1]) * M_LAT];
    const length = Math.hypot(east, north) || 1;
    const [x, y] = [(north / length) * half / M_LON, (-east / length) * half / M_LAT];
    return { right: [p[0] + x, p[1] + y] as Point, left: [p[0] - x, p[1] - y] as Point, z: p[2] };
  });
}

/** A bridge turned round, without its first meters: a quarter of it at most. */
function shorten(points: [number, number, number][]): [number, number, number][] {
  const lengths = points.slice(1).map((b, i) => Math.hypot((b[0] - points[i]![0]) * M_LON, (b[1] - points[i]![1]) * M_LAT));
  let left = Math.min(FOOTPRINT_INSET_M, lengths.reduce((sum, l) => sum + l, 0) / 4);
  let i = 0;
  while (i < lengths.length - 1 && lengths[i]! <= left) left -= lengths[i++]!;
  const [a, b] = [points[i]!, points[i + 1]!];
  const share = left / (lengths[i]! || 1);
  const start: [number, number, number] = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
  return [start, ...points.slice(i + 1)].reverse();
}

/** The deck's surface, sides, underside and pillars. */
function build(points: [number, number, number][], width: number, rail: boolean): void {
  const half = width / 2;
  const edges = edgesOf(points, half);
  const inner = edgesOf(shorten(shorten(points)), half);
  if (inner.length > 1) {
    const ring = [...inner.map((e) => e.right), ...inner.map((e) => e.left).reverse()];
    footprints.push([[...ring, ring[0]!]]);
  }
  const face = (part: Part, ...polygon: [number, number, number][]) => faces.push({ polygon, part, rail });
  const wall = (part: Part, a: Point, b: Point, topA: number, topB: number, lowA: number, lowB: number) =>
    face(part, [...a, topA], [...b, topB], [...b, lowB], [...a, lowA]);
  let sincePillar = PILLAR_EVERY_M / 2;
  for (let i = 1; i < edges.length; i++) {
    const [a, b] = [edges[i - 1]!, edges[i]!];
    face("deck", [...a.left, a.z], [...b.left, b.z], [...b.right, b.z], [...a.right, a.z]);
    face("pillar", [...a.left, a.z - THICK_M], [...b.left, b.z - THICK_M], [...b.right, b.z - THICK_M], [...a.right, a.z - THICK_M]);
    for (const side of ["left", "right"] as const) {
      wall("side", a[side], b[side], a.z + PARAPET_M, b.z + PARAPET_M, a.z - THICK_M, b.z - THICK_M);
    }
    const [p, q] = [points[i - 1]!, points[i]!];
    const [east, north] = [(q[0] - p[0]) * M_LON, (q[1] - p[1]) * M_LAT];
    const length = Math.hypot(east, north);
    for (; sincePillar < length; sincePillar += PILLAR_EVERY_M) {
      const share = sincePillar / length;
      const top = p[2] + (q[2] - p[2]) * share - THICK_M;
      const [ux, uy] = [east / length, north / length];
      const corner = (along: number, across: number): Point => [
        p[0] + (q[0] - p[0]) * share + (ux * along + uy * across) / M_LON,
        p[1] + (q[1] - p[1]) * share + (uy * along - ux * across) / M_LAT,
      ];
      const corners = [corner(-1, -half * 0.6), corner(1, -half * 0.6), corner(1, half * 0.6), corner(-1, half * 0.6)];
      corners.forEach((c, n) => wall("pillar", c, corners[(n + 1) % 4]!, top, top, 0, 0));
    }
    sincePillar -= length;
  }
}

interface Found {
  point: [number, number, number];
  away: number;
  own: boolean;
}

/** The nearest bridge for a kind of traffic within some meters of a point. */
function nearest([lon, lat]: Readonly<PathPoint>, kind: Traffic, reach: number, heading?: Point): Found | null {
  if (kind === "ferry") return null;
  const own = TRACK_OF[kind];
  let best: Found | null = null;
  for (const { a, b, track, reach: snap } of cells.get(cellOf(Math.floor(lon / CELL_LON), Math.floor(lat / CELL_LAT))) ?? []) {
    // Tracks of different kinds share bridges here and there, but a line's own kind
    // comes first: others can be a level up or down. Roads and tracks don't mix.
    if ((track === Track.Road) !== (own === Track.Road) || (best?.own && track !== own)) continue;
    const [dx, dy] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
    const [px, py] = [(lon - a[0]) * M_LON, (lat - a[1]) * M_LAT];
    const length = Math.hypot(dx, dy);
    // Roads crossing under the bridge stay on the ground.
    if (heading && Math.abs(heading[0] * dx + heading[1] * dy) < 0.85 * length * Math.hypot(...heading)) continue;
    const share = (px * dx + py * dy) / (length * length || 1);
    if (share * length < -1 || (share - 1) * length > 1) continue;
    const s = Math.min(1, Math.max(0, share));
    const away = Math.hypot(px - dx * s, py - dy * s);
    if (away > (heading && track === own ? snap : reach) || (best && best.own === (track === own) && away >= best.away)) continue;
    best = { point: [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s], away, own: track === own };
  }
  return best;
}

/** Height of what traffic runs on, as drawn: a bridge's deck, a tunnel's track or else the ground. */
export function surfaceAt(point: PathPoint, kind?: Traffic): number {
  if (isDeep(point)) return (point[2]! + DEEP) * groundScale();
  const ground = heightAt([point[0], point[1]]);
  // SL's lines have been laid on the bridges; GPS can be some meters off.
  const deck = kind && onDeck(point, kind)[2];
  return deck === undefined ? ground : Math.max(ground, deck * groundScale());
}

/** A position with the height of the bridge it's on, for deck.gl's layers. */
export function onDeck(point: PathPoint, kind: Traffic): PathPoint {
  if (point.length === 3) return point;
  const deck = nearest(point, kind, kind === "regional" ? SNAP_M : 3);
  return deck ? [point[0], point[1], deck.point[2]] : point;
}

/** A point of a line laid on bridges. */
interface Laid {
  share: number;
  point: PathPoint;
  /** How far it was moved onto a bridge, in degrees. */
  shift?: Point;
}

/**
 * Lays the stretch of a line from a to b on the bridges it crosses: where, and
 * which shares of the way. Without any, just its end.
 */
export function layOnBridges(a: Readonly<PathPoint>, b: Readonly<PathPoint>, kind: Traffic): Laid[] {
  const heading: Point = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
  const steps = Math.max(1, Math.ceil(Math.hypot(...heading) / STEP_M));
  const at = (n: number): Point => [a[0] + ((b[0] - a[0]) * n) / steps, a[1] + ((b[1] - a[1]) * n) / steps];
  const deckAt = (n: number) => (n <= steps ? nearest(at(n), kind, SNAP_M, heading)?.point : undefined);
  const out: Laid[] = [];
  let [before, here]: (PathPoint | undefined)[] = [undefined, deckAt(1)];
  for (let n = 1; n <= steps; n++) {
    const next = deckAt(n + 1);
    // The last point before a bridge and the first after it too, so the line only climbs there.
    if (here || before || next || n === steps) {
      const point = at(n);
      const inLane = here && (kind === "bus" || kind === "metro") && Math.hypot((here[0] - point[0]) * M_LON, (here[1] - point[1]) * M_LAT) < IN_LANE_M;
      if (inLane) out.push({ share: n / steps, point: [...point, here![2]!] });
      else out.push({ share: n / steps, point: here ?? point, shift: here && [here[0] - point[0], here[1] - point[1]] });
    }
    [before, here] = [here, next];
  }
  return out;
}

type RGB = [number, number, number];
/** Road decks have the color the map's streets get in each light. */
const COLORS: Record<Light, Record<Part | "track", RGB>> = {
  day: { deck: [163, 161, 164], track: [222, 224, 228], side: [205, 208, 213], pillar: [188, 192, 198] },
  night: { deck: [83, 84, 93], track: [42, 45, 55], side: [66, 70, 84], pillar: [34, 36, 45] },
  dawn: { deck: [142, 136, 137], track: [208, 194, 184], side: [192, 180, 172], pillar: [174, 161, 153] },
  dusk: { deck: [96, 93, 101], track: [58, 57, 69], side: [84, 81, 97], pillar: [48, 47, 60] },
};

/** The bridges in 3D, under the lines and vehicles on them. */
export function bridgeLayer(light: Light, shown: boolean, beforeId: string) {
  return new SolidPolygonLayer<Face>({
    id: "bridges",
    ...{ slot: "middle", beforeId, extensions: groundLift },
    data: faces,
    visible: shown && groundScale() > 0,
    getPolygon: (d) => d.polygon,
    getFillColor: (d) => COLORS[light][d.part === "deck" && d.rail ? "track" : d.part],
    _full3d: true,
    parameters: { cullMode: "none" },
    material: false,
    updateTriggers: { getFillColor: light },
  });
}
