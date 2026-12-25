// The region's bridges, from OpenStreetMap, with the height of their decks. The
// elevation model only has the ground and water below them, so traffic would dive.
// The heights are worked out from the ground at both ends (scripts/bridges.py in the
// middle of the city); the highest bridges have their real clearance.
import { SolidPolygonLayer } from "@deck.gl/layers";
import type { Mode } from "./api";
import { groundLift, groundRise, liftAbove, groundScale, heightAt } from "./ground";
import type { Light } from "./daylight";
import { DEEP, isDeep } from "./tunnels";

type Point = [number, number];
type Vertex = [number, number, number];
/** A point on a line or path; on a bridge with the deck's height above the sea in meters, in a tunnel with the track's (see DEEP). */
export type PathPoint = [number, number] | [number, number, number];
export type Traffic = Mode | "regional";

interface Stretch {
  a: [number, number, number];
  b: [number, number, number];
  track: Track;
  /** How close a line has to be to be moved onto it, in meters. */
  reach: number;
  /** Buses this close to its middle, in meters, stay in their lane. */
  inLane: number;
  /** Half its width in meters, 0 without a deck of its own, and which bridge it's part of. */
  half: number;
  deck: number;
}

/** What a bridge carries: a road, one kind of track, or people. A span is a bridge below the metro's tracks. */
enum Track { Road, Rail, Metro, Tram, Walk, Gold, Span }
const TRACK_OF: Record<Exclude<Traffic, "ferry">, Track> = {
  bus: Track.Road, rail: Track.Rail, regional: Track.Rail, metro: Track.Metro, tram: Track.Tram,
};

type Part = "deck" | "track" | "walk" | "side" | "gold" | "pillar";
interface Face {
  polygon: [number, number, number][];
  part: Part;
}

const M_LAT = 111_320;
const M_LON = 56_800;
/** Timetable lines this close to a bridge, in meters, are moved onto it. */
const SNAP_M = 14;
/** Buses have been laid in their lane on the street, and the metro and commuter trains on their tracks, so on a deck they stay there. */
const IN_LANE_M = 6;
/** A road is drawn this much above the wider deck it lies on. */
const LIFT_ROADS = liftAbove(0.1);
/** SL still draws Lidingöbanan on its old bridge, well beside the new one, so trams reach further for the longest ones. */
const SNAP_LONG_M = 65;
const LONG_M = 500;
/** Points on a deck are at most this far apart, so lines follow its arch. */
const STEP_M = 20;
/** Bridges are closed boxes of this thickness, with a parapet. */
const THICK_M = 1.6;
const STEP_UP_M = 0.5;
const PARAPET_M = 0.9;
const PILLAR_EVERY_M = 60;
/** Two bridges are joined where one's side is this far in on the other, and no more than this above or below it. */
const JOIN_IN_M = 0.3;
const JOIN_UP_M = 1.2;
const JOIN_STEP_M = 2.5;
/** The map's own drawing of a bridge ends this much inside the deck, so roads meeting it aren't taken for it. */
const FOOTPRINT_INSET_M = 8;

const CELL_LON = 0.0008;
const CELL_LAT = 0.0004;
const cellOf = (column: number, row: number) => column * 1e6 + row;
const cells = new Map<number, Stretch[]>();
/** The same for looking up what a vehicle runs on: a bus has no use for the many tracks. */
const roadCells = new Map<number, Stretch[]>();
const railCells = new Map<number, Stretch[]>();
const faces: Face[] = [];
/** Roads that lie on a wider deck. */
const strips: Face[] = [];
/** Guldbron: so wide that it would lean if its corners were lifted to the ground each on its own. */
const golden: Face[] = [];
/** The decks from above, by what they carry, for leaving out the map's own flat bridges below them. */
export const footprints: Record<"road" | "track" | "walk", Point[][][]> = { road: [], track: [], walk: [] };
/** What the ground has to stay below, as lon, lat, height and half the width in meters. */
const under: number[] = [];
const UNDER_EVERY_M = 4;
/** The ground meets a deck at its ends, and is this much lower from some meters in. */
const UNDER_END_M = 0.25;
const UNDER_M = 1.2;
const UNDER_FROM_M = 12;
/** Tracks where they lie on the ground, as lon, lat and height: scripts/tracks.py, rail.py and trams.py mark them with this width. */
const beds: Float32Array[] = [];
/** The trams' tracks where they are laid in a street, which they lie as high as. */
const streetRails: Point[][] = [];
export const railsInStreets = (): readonly Point[][] => streetRails;
/** The metro's, the trains' and the trams' tracks in the open, as lon, lat and the rails' height. */
const openRails: Vertex[][] = [];
export const railsInOpen = (): readonly Vertex[][] => openRails;
/** The trains' platforms in the open, as outlines with the height of their top. */
const platforms: Vertex[][] = [];
export const trainPlatforms = (): readonly Vertex[][] => platforms;
/** The ground is only dug out for trains in here: farther out it's enough that it's laid level under them. */
const isInCity = ([lon, lat]: Vertex): boolean => lon > 17.9 && lon < 18.2 && lat > 59.2 && lat < 59.42;
const ON_GROUND = -1;
const IN_AIR = 0;
/** The rails lie this much above the ground, which is dug out on either side of the track's middle. */
const BED_M = 0.3;
const BED_HALF_M = 3;
/** Trains' tracks lie side by side at different heights, and the ground between its samples must not come up over the lower one. */
const YARD_HALF_M = 6;
/** Where the ground is to stay below the bridges. */
export const underBridges = (): readonly number[] => under;
/** What the ground is laid level under, at its height. */
export const trackBeds = (): readonly Float32Array[] => beds;

export async function loadBridges(): Promise<void> {
  if (faces.length) return;
  const [{ default: bridges }, { default: rails }, { default: trams }] = await Promise.all([
    import("./data/bridges.json"), import("./data/rails.json"), import("./data/trams.json"),
  ]);
  const later: (() => void)[] = [];
  const rows: { track: Track; width: number; points: Vertex[] }[] = (bridges as number[][]).map(([track, width, ...flat]) => {
    const points: Vertex[] = [];
    for (let i = 0; i < flat.length; i += 3) points.push([flat[i]!, flat[i + 1]!, flat[i + 2]!]);
    return { track: track!, width: width!, points };
  });
  for (const [track, file] of [[Track.Rail, rails], [Track.Tram, trams]] as const) {
    for (const row of file.tracks) rows.push({ track, width: row[0]!, points: unpack(row) });
    for (const row of file.platforms) platforms.push(unpack(row));
    for (const row of file.bridges) rows.push({ track: Track.Span, width: row[0]!, points: unpack(row) });
  }
  for (const row of trams.streets) streetRails.push(unpack(row).map(([lon, lat]) => [lon, lat]));
  for (const [deck, { track, width, points }] of rows.entries()) {
    const length = points.reduce((sum, b, i) => sum + (i ? Math.hypot((b[0] - points[i - 1]![0]) * M_LON, (b[1] - points[i - 1]![1]) * M_LAT) : 0), 0);
    const reach = track === Track.Tram && width === IN_AIR && length > LONG_M ? SNAP_LONG_M : SNAP_M;
    points.forEach((b, i) => i && index({ a: points[i - 1]!, b, track, reach, inLane: Math.max(IN_LANE_M, Math.abs(width) / 2), half: Math.max(0, width) / 2, deck }));
    if (track === Track.Road || track >= Track.Walk) clearUnder(points, Math.abs(width) / 2);
    if (track === Track.Metro || track === Track.Rail || track === Track.Tram) {
      openRails.push(points);
      if (width === ON_GROUND) layBed(points, track !== Track.Rail ? BED_HALF_M : isInCity(points[0]!) ? YARD_HALF_M : 0);
      continue;
    }
    later.push(() => build(points, width, track === Track.Road ? "deck" : track === Track.Walk || track === Track.Gold ? "walk" : "track", track === Track.Gold ? "gold" : "side", deck));
  }
  // Once all are known: a parapet stops where another bridge joins.
  for (const make of later) make();
}

/** A row of rails.json: steps in millionths of a degree and centimeters after its width. */
function unpack(row: number[]): Vertex[] {
  const points: Vertex[] = [];
  let [lon, lat, up] = [0, 0, 0];
  for (let i = 1; i < row.length; i += 3) {
    lon += row[i]!;
    lat += row[i + 1]!;
    up += row[i + 2]!;
    points.push([lon / 1e6, lat / 1e6, up / 100]);
  }
  return points;
}

/** Lays the ground level under a track, and digs it out `half` a width to both sides. */
function layBed(points: Vertex[], half: number): void {
  beds.push(Float32Array.from(points.flatMap(([lon, lat, z]) => [lon, lat, z - BED_M])));
  if (!half) return;
  points.slice(1).forEach((b, i) => {
    const a = points[i]!;
    const pieces = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT) / UNDER_EVERY_M));
    for (let n = 0; n < pieces; n++) {
      const f = n / pieces;
      under.push(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f - BED_M, -half);
    }
  });
}

function clearUnder(points: [number, number, number][], half: number): void {
  const lengths = points.slice(1).map((b, i) => Math.hypot((b[0] - points[i]![0]) * M_LON, (b[1] - points[i]![1]) * M_LAT));
  const whole = lengths.reduce((sum, l) => sum + l, 0);
  let before = 0;
  lengths.forEach((length, i) => {
    const [a, b] = [points[i]!, points[i + 1]!];
    const pieces = Math.max(1, Math.ceil(length / UNDER_EVERY_M));
    for (let n = 0; n <= pieces; n++) {
      const f = n / pieces;
      const away = Math.min(before + length * f, whole - before - length * f);
      const down = UNDER_END_M + (UNDER_M - UNDER_END_M) * Math.min(1, away / UNDER_FROM_M);
      under.push(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f - down, half);
    }
    before += length;
  });
}

function index(stretch: Stretch): void {
  const { a, b, reach, track } = stretch;
  const indexes = track === Track.Road ? [cells, roadCells] : track < Track.Walk ? [cells, railCells] : [cells];
  const [reachX, reachY] = [reach / M_LON, reach / M_LAT];
  for (let c = Math.floor((Math.min(a[0], b[0]) - reachX) / CELL_LON); c <= (Math.max(a[0], b[0]) + reachX) / CELL_LON; c++) {
    for (let r = Math.floor((Math.min(a[1], b[1]) - reachY) / CELL_LAT); r <= (Math.max(a[1], b[1]) + reachY) / CELL_LAT; r++) {
      for (const index of indexes) {
        const there = index.get(cellOf(c, r));
        if (there) there.push(stretch);
        else index.set(cellOf(c, r), [stretch]);
      }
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

/** The deck's surface, sides, underside and pillars. One with a negative width lies on another deck: only its surface shows. */
function build(points: [number, number, number][], width: number, surface: Part, sides: Part, deck: number): void {
  const half = Math.abs(width) / 2;
  const edges = edgesOf(points, half);
  const inner = edgesOf(shorten(shorten(points)), half);
  // One lying on a wider deck is covered by that one's.
  if (inner.length > 1 && width >= 0) {
    const ring = [...inner.map((e) => e.right), ...inner.map((e) => e.left).reverse()];
    footprints[surface === "track" ? "track" : surface === "deck" || sides === "gold" ? "road" : "walk"].push([[...ring, ring[0]!]]);
  }
  const face = (part: Part, ...polygon: [number, number, number][]) => (sides === "gold" ? golden : faces).push({ polygon, part });
  const wall = (part: Part, a: Point, b: Point, topA: number, topB: number, lowA: number, lowB: number) =>
    face(part, [...a, topA], [...b, topB], [...b, lowB], [...a, lowA]);
  if (width < 0) {
    edges.slice(1).forEach((b, i) => {
      const a = edges[i]!;
      strips.push({ part: surface, polygon: [[...a.left, a.z], [...b.left, b.z], [...b.right, b.z], [...a.right, a.z]] });
    });
    return;
  }
  // The ends are closed, or one would look in under the deck from the street. A low step up to them has the deck's own color.
  for (const { left, right, z } of [edges[0]!, edges.at(-1)!]) {
    wall(surface, left, right, z, z, z - STEP_UP_M, z - STEP_UP_M);
    wall("pillar", left, right, z - STEP_UP_M, z - STEP_UP_M, z - THICK_M, z - THICK_M);
  }
  // Not under a footbridge that needs none.
  const span = points.reduce((sum, b, i) => sum + (i ? Math.hypot((b[0] - points[i - 1]![0]) * M_LON, (b[1] - points[i - 1]![1]) * M_LAT) : 0), 0);
  let sincePillar = surface === "walk" && span < PILLAR_EVERY_M ? Infinity : PILLAR_EVERY_M / 2;
  for (let i = 1; i < edges.length; i++) {
    const [a, b] = [edges[i - 1]!, edges[i]!];
    face(surface, [...a.left, a.z], [...b.left, b.z], [...b.right, b.z], [...a.right, a.z]);
    face("pillar", [...a.left, a.z - THICK_M], [...b.left, b.z - THICK_M], [...b.right, b.z - THICK_M], [...a.right, a.z - THICK_M]);
    for (const side of ["left", "right"] as const) {
      for (const [from, to] of freeStretches([...a[side], a.z], [...b[side], b.z], deck)) {
        wall(sides, [from[0], from[1]], [to[0], to[1]], from[2] + PARAPET_M, to[2] + PARAPET_M, from[2] - THICK_M, to[2] - THICK_M);
      }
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

/** The parts of a bridge's side that aren't on another bridge as high: there, one drives from the one to the other. */
function freeStretches(a: Vertex, b: Vertex, deck: number): [Vertex, Vertex][] {
  const pieces = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT) / JOIN_STEP_M));
  const at = (f: number) => a.map((v, i) => v + (b[i]! - v) * f) as Vertex;
  const out: [Vertex, Vertex][] = [];
  let from = -1;
  for (let n = 0; n <= pieces; n++) {
    const free = n < pieces && !isJoined(at((n + 0.5) / pieces), deck);
    if (free && from < 0) from = n;
    if (free || from < 0) continue;
    out.push([at(from / pieces), at(n / pieces)]);
    from = -1;
  }
  return out;
}

function isJoined([lon, lat, z]: Vertex, own: number): boolean {
  return (cells.get(cellOf(Math.floor(lon / CELL_LON), Math.floor(lat / CELL_LAT))) ?? []).some(({ a, b, half, deck }) => {
    if (deck === own || half === 0) return false;
    const [dx, dy] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
    const [px, py] = [(lon - a[0]) * M_LON, (lat - a[1]) * M_LAT];
    const along = (px * dx + py * dy) / (dx * dx + dy * dy || 1);
    if (along < 0 || along > 1 || Math.hypot(px - dx * along, py - dy * along) > half - JOIN_IN_M) return false;
    return Math.abs(a[2] + (b[2] - a[2]) * along - z) < JOIN_UP_M;
  });
}

interface Found {
  point: [number, number, number];
  away: number;
  own: boolean;
  inLane: number;
}

/** The nearest bridge for a kind of traffic within some meters of a point. */
function nearest([lon, lat]: Readonly<PathPoint>, kind: Traffic, reach: number, heading?: Point): Found | null {
  if (kind === "ferry") return null;
  const own = TRACK_OF[kind];
  const there = (own === Track.Road ? roadCells : railCells).get(cellOf(Math.floor(lon / CELL_LON), Math.floor(lat / CELL_LAT)));
  if (!there) return null;
  let best: Found | null = null;
  for (const { a, b, track, reach: snap, inLane } of there) {
    // Tracks of different kinds share bridges here and there, but a line's own kind
    // comes first: others can be a level up or down. Roads and tracks don't mix.
    if (best?.own && track !== own) continue;
    // SL's trains are on their real tracks, and never on each other's.
    if ((kind === "metro" || kind === "rail" || kind === "tram") && track !== own) continue;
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
    best = { point: [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s], away, own: track === own, inLane };
  }
  return best;
}

/** Height of what traffic runs on, as drawn: a bridge's deck, a tunnel's track or else the ground. */
export function surfaceAt(point: PathPoint, kind?: Traffic): number {
  if (isDeep(point)) return (point[2]! + DEEP) * groundScale();
  const ground = heightAt([point[0], point[1]]);
  // SL's lines have been laid on the bridges; GPS can be some meters off.
  const deck = kind && onDeck(point, kind)[2];
  if (deck === undefined) return ground;
  // The tracks' bed goes in under higher ground at a tunnel's mouth.
  return kind !== "bus" && kind !== "ferry" ? deck * groundScale() : Math.max(ground, deck * groundScale());
}

/** A position with the height of the bridge it's on, for deck.gl's layers. */
export function onDeck(point: PathPoint, kind: Traffic): PathPoint {
  if (point.length === 3) return point;
  const deck = nearest(point, kind, kind === "regional" ? SNAP_M : 3);
  return deck ? [point[0], point[1], deck.point[2]] : point;
}

/** Whether a street goes over a point, or passes within some meters of it on a bridge. */
export const streetOver = (point: Point, meters: number): boolean => nearest(point, "bus", meters) !== null;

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
  const deckAt = (n: number) => (n <= steps ? nearest(at(n), kind, SNAP_M, heading) : undefined);
  const out: Laid[] = [];
  let [before, here]: (Found | null | undefined)[] = [undefined, deckAt(1)];
  for (let n = 1; n <= steps; n++) {
    const next = deckAt(n + 1);
    // The last point before a bridge and the first after it too, so the line only climbs there.
    if (here || before || next || n === steps) {
      const point = at(n);
      const deck = here?.point;
      const inLane = here && (kind === "bus" || kind === "metro" || kind === "rail") && here.away < here.inLane;
      if (deck && inLane) out.push({ share: n / steps, point: [...point, deck[2]] });
      else out.push({ share: n / steps, point: deck ?? point, shift: deck && [deck[0] - point[0], deck[1] - point[1]] });
    }
    [before, here] = [here, next];
  }
  return out;
}

type RGB = [number, number, number];
/** Road decks have the color the map's streets get in each light, in the sun. */
const COLORS: Record<Light, Record<Part, RGB>> = {
  day: { deck: [163, 161, 164], track: [222, 224, 228], walk: [202, 200, 194], gold: [206, 172, 98], side: [205, 208, 213], pillar: [188, 192, 198] },
  night: { deck: [83, 84, 93], track: [42, 45, 55], walk: [36, 39, 54], gold: [92, 78, 54], side: [66, 70, 84], pillar: [34, 36, 45] },
  dawn: { deck: [165, 153, 146], track: [208, 194, 184], walk: [204, 184, 161], gold: [204, 163, 92], side: [192, 180, 172], pillar: [174, 161, 153] },
  dusk: { deck: [96, 93, 101], track: [58, 57, 69], walk: [63, 57, 69], gold: [122, 100, 68], side: [84, 81, 97], pillar: [48, 47, 60] },
};

/** The bridges in 3D, under the lines and vehicles on them. */
export function bridgeLayers(light: Light, shown: boolean, beforeId: string) {
  const layers = [
    { id: "bridges", data: faces, extensions: groundLift },
    { id: "bridges-golden", data: golden, extensions: groundRise },
    { id: "bridge-roads", data: strips, extensions: LIFT_ROADS },
  ];
  return layers.map((layer) => new SolidPolygonLayer<Face>({
    ...layer,
    ...{ slot: "middle", beforeId },
    visible: shown && groundScale() > 0,
    getPolygon: (d) => d.polygon,
    getFillColor: (d) => COLORS[light][d.part],
    _full3d: true,
    parameters: { cullMode: "none" },
    material: false,
    updateTriggers: { getFillColor: light },
  }));
}
