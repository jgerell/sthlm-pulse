// The metro's stations: those in the open as 3D models with tracks, platforms, roofs
// and name signs. They're built from cross-sections of the real tracks and platforms
// (scripts/metro.py). Gamla stan is made after photos, with the bridge over Söderström
// and the tunnels at both ends.
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { footprints, onDeck, streetOver } from "./bridges";
import { groundScale, groundVersion, trueHeight } from "./ground";
import type { Mesh } from "./models";
import type { Light } from "./daylight";

type RGB = readonly [number, number, number];
type Vec = [number, number, number];

interface Section {
  name: string;
  /** The track it's square to, every STEP_M meters, as steps in millionths of a degree. */
  track: number[];
  /** The first row of each track, and its decimeters to the right from there. */
  lanes: number[][];
  /** Left and right edges in decimeters from a row on, and where there's a roof. */
  platforms: { from: number; edges: number[]; roof: string }[];
}

interface Crossing {
  from: number;
  track: number[];
  heights: number[];
  lanes: number[][];
}

const M_LAT = 40.03e6 / 360;
const metersEast = (lat: number) => M_LAT * Math.cos((lat * Math.PI) / 180);

const STEP_M = 5;
/** Rows on either side of the middle, and how many more points the track has at each end. */
const HALF_ROWS = 21;
const EXTRA = 15;
/** Platforms are as high as the floors of the drawn trains, which are 1.4 times their size. */
export const PLATFORM_M = 1.5;
const HEAD_M = 5.1;

let sections: Section[] = [];
let crossing: Crossing | null = null;

/** The mouths of the tunnels at both ends of the open stretch at Gamla stan. */
export const mouths: { at: [number, number]; toward: [number, number] }[] = [];

function decode(steps: number[]): [number, number][] {
  const out: [number, number][] = [];
  let [lon, lat] = [0, 0];
  for (let i = 0; i < steps.length; i += 2) {
    lon += steps[i]!;
    lat += steps[i + 1]!;
    out.push([lon / 1e6, lat / 1e6]);
  }
  return out;
}

export async function loadStations(): Promise<void> {
  if (sections.length) return;
  const { default: data } = await import("./data/metro-stations.json");
  sections = [data.gamlaStan, ...data.open];
  crossing = data.gamlaStan.crossing;
  const track = decode(crossing.track);
  mouths.push({ at: track[0]!, toward: track[3]! }, { at: track[track.length - 1]!, toward: track[track.length - 4]! });
  const edge = (side: 0 | 3) => track.map((_, i) => aside(track, i, crossing!.lanes[side]![i]! / 10 + (side ? 3 : -3)));
  const ring = [...edge(0).slice(4, -4), ...edge(3).slice(4, -4).reverse()];
  footprints.track.push([[...ring, ring[0]!]]);
}

/** The ground that has to go at Gamla stan. */
export function stationCut(): Float32Array {
  const track = decode(crossing!.track);
  // The bed is some meters wider to the east.
  return Float32Array.from(track.flatMap((_, i) => [...aside(track, i, 2), crossing!.heights[i]! / 100 - 0.9]));
}

/** The tracks along the outdoor platforms, where no house can stand. */
export function openTracks(): [number, number][][] {
  return sections.flatMap(({ track, lanes }) => {
    const points = decode(track);
    return lanes.map(([from, ...offsets]) => offsets.map((right, i) => aside(points, i + from! + EXTRA, right / 10)));
  });
}

/** All the tracks drawn here, also those of the crossing at Gamla stan. */
export function stationLanes(): [number, number][][] {
  if (!crossing) return [];
  const points = decode(crossing.track);
  return [...openTracks(), ...crossing.lanes.map((lane) => lane.map((right, i) => aside(points, i, right / 10)))];
}

const offsetsAt = (lanes: number[][], row: number): number[] =>
  lanes.flatMap(([from, ...offsets]) => (offsets[row - from!] === undefined ? [] : [offsets[row - from!]! / 10]));

/** East and north of the way ahead at a point of a track. */
function headingAt(track: [number, number][], i: number): [number, number] {
  const [a, b] = [track[Math.max(0, i - 1)]!, track[Math.min(track.length - 1, i + 1)]!];
  const [east, north] = [(b[0] - a[0]) * metersEast(a[1]), (b[1] - a[1]) * M_LAT];
  const length = Math.hypot(east, north) || 1;
  return [east / length, north / length];
}

function aside(track: [number, number][], i: number, right: number): [number, number] {
  const [lon, lat] = track[i]!;
  const [east, north] = headingAt(track, i);
  return [lon + (north * right) / metersEast(lat), lat - (east * right) / M_LAT];
}

// --- Meshes ------------------------------------------------------------------

const SUN: Vec = [-0.45, -0.55, 0.7];
const shade = (color: RGB, f: number): RGB => [color[0] * f, color[1] * f, color[2] * f];
const mix = (a: number, b: number, f: number) => a + (b - a) * f;

/** Flat faces, lit from the southwest, with colors of their own. */
export class Faces {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  readonly spots: number[] = [];

  quad(points: [Vec, Vec, Vec, Vec], color: RGB, lit = true): void {
    const [a, b, , d] = points;
    const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [d[0] - a[0], d[1] - a[1], d[2] - a[2]]] as [Vec, Vec];
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as Vec;
    const length = Math.hypot(...normal) || 1;
    // Seen from either side, so what faces up counts as the outside.
    const toSun = (normal[0] * SUN[0] + normal[1] * SUN[1] + Math.abs(normal[2]) * SUN[2]) / length;
    const light = lit ? 0.8 + 0.22 * toSun : 1;
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.positions.push(...points[i]!);
      this.colors.push(...shade(color, light));
      this.spots.push(0, 0);
    }
  }

  /** A quad with a picture: its corners from the lower left, counterclockwise, and the picture's rows. */
  picture(points: [Vec, Vec, Vec, Vec], top: number, bottom: number): void {
    const corners = [[0, bottom], [1, bottom], [1, top], [0, top]];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.positions.push(...points[i]!);
      this.colors.push(1, 1, 1);
      this.spots.push(...corners[i]!);
    }
  }

  mesh(): Mesh {
    const count = this.positions.length / 3;
    return {
      attributes: {
        POSITION: { value: new Float32Array(this.positions), size: 3 },
        NORMAL: { value: new Float32Array(count * 3).fill(1), size: 3 },
        COLOR_0: { value: new Float32Array(this.colors), size: 3 },
        TEXCOORD_0: { value: new Float32Array(this.spots), size: 2 },
      },
    };
  }
}

/** Puts things in place along a track: meters along it from its middle, to the right, and above the rails. */
type Place = (along: number, right: number, up: number) => Vec;

/** A block, given by where it starts and ends along the track, across it and in height. */
export function block(faces: Faces, place: Place, [s0, s1]: [number, number], [r0, r1]: [number, number], [z0, z1]: [number, number], color: RGB, lit = true): void {
  const p = (s: 0 | 1, r: 0 | 1, z: 0 | 1) => place(s ? s1 : s0, r ? r1 : r0, z ? z1 : z0);
  faces.quad([p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], color, lit);
  faces.quad([p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)], shade(color, 0.7), lit);
  faces.quad([p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], color, lit);
  faces.quad([p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)], color, lit);
  faces.quad([p(0, 0, 0), p(0, 1, 0), p(0, 1, 1), p(0, 0, 1)], color, lit);
  faces.quad([p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)], color, lit);
}

export const BALLAST: RGB = [0.5, 0.47, 0.44];
export const SLEEPER: RGB = [0.36, 0.33, 0.3];
export const STEEL: RGB = [0.72, 0.73, 0.76];
const PAVING: RGB = [0.68, 0.67, 0.65];
const EDGE: RGB = [0.93, 0.92, 0.88];
const CONCRETE: RGB = [0.7, 0.69, 0.66];
const ROOF: RGB = [0.42, 0.42, 0.43];
const UNDERSIDE: RGB = [0.6, 0.58, 0.55];
const GLASS: RGB = [0.45, 0.56, 0.62];
const WOOD: RGB = [0.72, 0.52, 0.32];
const LAMP: RGB = [1, 0.95, 0.82];
const BRICK: RGB = [0.62, 0.33, 0.24];
const GIRDER: RGB = [0.36, 0.42, 0.42];
const DARK: RGB = [0.05, 0.05, 0.06];

/** The color of posts and beams, from photos of the stations; the others get one of the usual. */
const PAINT: Record<string, RGB> = {
  "Gamla stan": [0.45, 0.53, 0.5],
  "Telefonplan": [0.93, 0.78, 0.35],
  "Hallunda": [0.45, 0.68, 0.25],
  "Ängbyplan": [0.5, 0.17, 0.16],
  "Sandsborg": [0.5, 0.17, 0.16],
  "Bandhagen": [0.2, 0.42, 0.33],
};
const USUAL_PAINT: RGB[] = [[0.5, 0.17, 0.16], [0.24, 0.4, 0.33], [0.32, 0.36, 0.4], [0.78, 0.78, 0.75]];
const paintOf = (name: string): RGB => PAINT[name] ?? USUAL_PAINT[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % USUAL_PAINT.length]!;

export const SLEEPER_EVERY_M = 1.25;
const SIGN_EVERY_M = 30;
const LAMP_EVERY_M = 20;
/** Roofs are at least this many rows long. */
const ROOF_ROWS = 9;
/** Along Gamla stan's platforms the roof goes from its northern end to this row. */
const GAMLA_STAN_ROOF_TO = 29;

interface Built {
  position: Vec;
  /** The ground part goes under the lines and dots, the rest over them. */
  bed: Mesh;
  body: Mesh;
  /** Lamps, as bright at night. */
  glow: Mesh;
  signs: Mesh;
}

interface Parts {
  bed: Faces;
  body: Faces;
  glow: Faces;
  signs: Faces;
}

function buildStation(section: Section): Built {
  const track = decode(section.track);
  const flat = groundScale() === 0;
  const own = section === sections[0] ? crossing : null;
  const levels = track.map((_, i) => {
    if (flat) return 0;
    if (own) {
      const row = Math.min(own.heights.length - 1, Math.max(0, i - EXTRA + (-HALF_ROWS * STEP_M - own.from) / STEP_M));
      return own.heights[row]! / 100;
    }
    const heights = offsetsAt(section.lanes, Math.min(HALF_ROWS * 2, Math.max(0, i - EXTRA))).map((right) => {
      const [lon, lat] = aside(track, i, right);
      return onDeck([lon, lat], "metro")[2] ?? trueHeight(lon / 360 + 0.5, 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI));
    });
    return heights.reduce((sum, h) => sum + h, 0) / (heights.length || 1);
  });
  const middle = EXTRA + HALF_ROWS;
  const [origin, base] = [track[middle]!, levels[middle]!];
  const place = placer(track, levels.map((level) => level - base), middle, origin);
  const parts: Parts = { bed: new Faces(), body: new Faces(), glow: new Faces(), signs: new Faces() };
  if (!own || flat) layTracks(parts.bed, place, section.lanes, -HALF_ROWS, STEP_M);
  if (!own) layBed(parts.bed, place, section);
  const under = (along: number, right: number): boolean => {
    const [x, y] = place(along, right, 0);
    return !own && streetOver([origin[0] + x / metersEast(origin[1]), origin[1] + y / M_LAT], OVERHEAD_M);
  };
  for (const platform of section.platforms) buildPlatform(parts, place, section, platform, under);
  if (own) {
    // Low panels between the two middle tracks.
    for (let s = -60; s < 78; s += 6) {
      const right = 2.35;
      block(parts.body, place, [s, s + 4.6], [right - 0.08, right + 0.08], [0.1, 1.15], BRICK);
    }
  }
  return {
    position: [origin[0], origin[1], base],
    bed: parts.bed.mesh(), body: parts.body.mesh(), glow: parts.glow.mesh(), signs: parts.signs.mesh(),
  };
}

/** Places along a track with heights at its points, STEP_M apart, from its middle point. */
function placer(track: [number, number][], levels: number[], middle: number, origin: [number, number]): Place {
  const perLon = metersEast(origin[1]);
  const spots = track.map(([lon, lat], i) => {
    const [east, north] = headingAt(track, i);
    return { x: (lon - origin[0]) * perLon, y: (lat - origin[1]) * M_LAT, east, north, level: levels[i]! };
  });
  return (along, right, up) => {
    const at = Math.min(spots.length - 1.001, Math.max(0, middle + along / STEP_M));
    const [a, b] = [spots[Math.floor(at)]!, spots[Math.floor(at) + 1]!];
    const f = at - Math.floor(at);
    const [east, north] = [mix(a.east, b.east, f), mix(a.north, b.north, f)];
    return [mix(a.x, b.x, f) + north * right, mix(a.y, b.y, f) - east * right, mix(a.level, b.level, f) + up];
  };
}

/** Rails and sleepers. Lanes are lists of offsets, from a row `first` rows from the middle. */
function layTracks(faces: Faces, place: Place, lanes: number[][], first: number, step: number): void {
  for (const [from, ...offsets] of lanes) {
    const at = (s: number) => {
      const row = Math.min(offsets.length - 1.001, Math.max(0, s / step - first - from!));
      return mix(offsets[Math.floor(row)]!, offsets[Math.floor(row) + 1]!, row % 1) / 10;
    };
    const [start, end] = [(first + from!) * step, (first + from! + offsets.length - 1) * step];
    const strip = (s: number, next: number, left: number, right: number, up: number, color: RGB) =>
      faces.quad([place(s, at(s) + left, up), place(next, at(next) + left, up), place(next, at(next) + right, up), place(s, at(s) + right, up)], color);
    for (let s = start; s < end; s += SLEEPER_EVERY_M) strip(s, s + 0.45, -1.7, 1.7, -0.06, SLEEPER);
    for (let s = start; s < end; s += step) for (const side of [-1, 1]) strip(s, s + step, side - 0.09, side + 0.09, 0.05, STEEL);
  }
}

/** The ballast under a station's tracks, with its sides. */
function layBed(faces: Faces, place: Place, { lanes, platforms }: Section): void {
  const sides = (row: number): [number, number] => {
    const all = offsetsAt(lanes, row);
    for (const { from, edges } of platforms) {
      const left = edges[(row - from) * 2];
      if (row >= from && left !== undefined) all.push(left / 10 + 2.6, edges[(row - from) * 2 + 1]! / 10 - 2.6);
    }
    return [Math.min(...all) - 2.6, Math.max(...all) + 2.6];
  };
  for (let row = 0; row < HALF_ROWS * 2; row++) {
    const [s, next] = [(row - HALF_ROWS) * STEP_M, (row + 1 - HALF_ROWS) * STEP_M];
    const [[l, r], [ln, rn]] = [sides(row), sides(row + 1)];
    faces.quad([place(s, l, -0.15), place(next, ln, -0.15), place(next, rn, -0.15), place(s, r, -0.15)], BALLAST);
    faces.quad([place(s, l - 1, -1.6), place(next, ln - 1, -1.6), place(next, ln, -0.15), place(s, l, -0.15)], BALLAST);
    faces.quad([place(s, r + 1, -1.6), place(next, rn + 1, -1.6), place(next, rn, -0.15), place(s, r, -0.15)], BALLAST);
  }
}

/** Streets this close to a point of a platform, in meters, go over it. */
const OVERHEAD_M = 9;

function buildPlatform({ bed, body, glow, signs }: Parts, place: Place, { name }: Section, { from, edges, roof }: Section["platforms"][number], under: (along: number, right: number) => boolean): void {
  const rows = edges.length / 2;
  const first = (from - HALF_ROWS) * STEP_M;
  const last = first + (rows - 1) * STEP_M;
  const across = (s: number): [number, number] => {
    const row = Math.min(rows - 1.001, Math.max(0, (s - first) / STEP_M));
    const [i, f] = [Math.floor(row), row % 1];
    return [mix(edges[i * 2]!, edges[i * 2 + 2]!, f) / 10, mix(edges[i * 2 + 1]!, edges[i * 2 + 3]!, f) / 10];
  };
  const center = (s: number) => (across(s)[0] + across(s)[1]) / 2;
  const width = (s: number) => across(s)[1] - across(s)[0];
  const paint = paintOf(name);
  const top = PLATFORM_M;

  for (let s = first; s < last; s += STEP_M) {
    const next = s + STEP_M;
    const [[l, r], [ln, rn]] = [across(s), across(next)];
    bed.quad([place(s, l, top), place(next, ln, top), place(next, rn, top), place(s, r, top)], PAVING);
    // Pale edges, and the ribbed line before them.
    for (const [inner, outer, color] of [[0.05, 0.75, EDGE], [1, 1.25, shade(PAVING, 0.8)]] as const) {
      if (width(s) < 3) break;
      bed.quad([place(s, l + inner, top + 0.03), place(next, ln + inner, top + 0.03), place(next, ln + outer, top + 0.03), place(s, l + outer, top + 0.03)], color);
      bed.quad([place(s, r - outer, top + 0.03), place(next, rn - outer, top + 0.03), place(next, rn - inner, top + 0.03), place(s, r - inner, top + 0.03)], color);
    }
    for (const [a, b] of [[l, ln], [r, rn]] as const) bed.quad([place(s, a, -0.2), place(next, b, -0.2), place(next, b, top), place(s, a, top)], shade(CONCRETE, 0.75));
  }
  for (const s of [first, last]) {
    const [l, r] = across(s);
    bed.quad([place(s, l, -0.2), place(s, r, -0.2), place(s, r, top), place(s, l, top)], shade(CONCRETE, 0.75));
  }

  const [roofFrom, roofTo] = name === "Gamla stan" ? [first, Math.min(last, (GAMLA_STAN_ROOF_TO - HALF_ROWS) * STEP_M)] : besideStreets(roofOver(roof, first, last), (s) => under(s, center(s)));
  if (name === "Gamla stan") sawtooth(body, glow, place, across, roofFrom, roofTo);
  else canopy(body, glow, place, across, roofFrom, roofTo, paint);
  // One row of posts, or two on a wide platform.
  for (let s = roofFrom + 4; s <= roofTo - 3; s += 8) {
    const half = width(s) > 8 ? width(s) / 2 - 2.6 : 0;
    for (const right of half ? [center(s) - half, center(s) + half] : [center(s)]) {
      block(body, place, [s - 0.16, s + 0.16], [right - 0.16, right + 0.16], [top, HEAD_M + top], paint);
    }
  }
  // The way down to the ticket hall, in glass, at the roof's outer end.
  const outer = Math.abs(roofFrom - first) < Math.abs(last - roofTo) ? roofFrom + 5 : roofTo - 14;
  const hall = Math.min(4.4, width(outer + 4) - 3);
  if (hall > 1.8 && roofTo - roofFrom > 14 && name !== "Gamla stan") {
    const at = center(outer + 4);
    block(body, place, [outer, outer + 9], [at - hall / 2, at + hall / 2], [top, top + 3.9], GLASS);
    block(body, place, [outer - 0.2, outer + 9.2], [at - hall / 2 - 0.15, at + hall / 2 + 0.15], [top + 3.9, top + 4.15], paint);
    block(body, place, [outer - 0.1, outer + 9.1], [at - hall / 2 - 0.05, at + hall / 2 + 0.05], [top, top + 0.9], shade(CONCRETE, 0.85));
  }
  // Lamps where there is no roof, each with a name sign on every other post.
  let lamps = 0;
  for (let s = first + 8; s < last - 4; s += LAMP_EVERY_M) {
    if (s > roofFrom - 6 && s < roofTo + 6 || under(s, center(s))) continue;
    const at = center(s);
    block(body, place, [s - 0.1, s + 0.1], [at - 0.1, at + 0.1], [top, top + 6.4], paint);
    const arm = Math.min(1.7, width(s) / 2);
    block(body, place, [s - 0.06, s + 0.06], [at - arm, at + arm], [top + 6.3, top + 6.42], paint);
    for (const side of [-1, 1]) block(glow, place, [s - 0.22, s + 0.22], [at + side * arm - 0.45, at + side * arm + 0.45], [top + 6.1, top + 6.3], LAMP, false);
    if (lamps++ % 2 === 0) nameSign(body, signs, place, s, at, top + 3.7, name);
  }
  for (let s = roofFrom + 8; s < roofTo - 4; s += SIGN_EVERY_M) nameSign(body, signs, place, s, center(s), top + 3.75, name);
  for (let s = first + 14; s < last - 8; s += 26) {
    if (width(s) < 3.6 || (s > outer - 4 && s < outer + 12)) continue;
    const at = center(s) + 0.55;
    block(body, place, [s, s + 2.6], [at - 0.35, at + 0.35], [top + 0.5, top + 0.62], WOOD);
    block(body, place, [s, s + 2.6], [at - 0.42, at - 0.32], [top + 0.62, top + 1.15], WOOD);
    for (const leg of [s + 0.3, s + 2.2]) block(body, place, [leg, leg + 0.1], [at - 0.3, at + 0.3], [top, top + 0.5], ROOF);
  }
}

/** Where the roof goes: the longest on the map, and at least some meters, or else over the middle. */
function roofOver(roof: string, first: number, last: number): [number, number] {
  let best: [number, number] = [0, -1];
  for (const { index, 0: run } of roof.matchAll(/1+/g)) if (run.length > best[1] - best[0] + 1) best = [index, index + run.length - 1];
  let [a, b] = best[1] < 0 ? [Math.floor(roof.length / 2) - 5, Math.floor(roof.length / 2) + 5] : best;
  while (b - a < ROOF_ROWS && (a > 1 || b < roof.length - 2)) {
    // Toward the middle of the platform.
    if (a > 1 && (a + b > roof.length || b >= roof.length - 2)) a--;
    else b++;
  }
  return [Math.max(first + 1, first + a * STEP_M), Math.min(last - 1, first + b * STEP_M)];
}

/** The longest part of a roof that has no street right above it. */
function besideStreets([from, to]: [number, number], under: (s: number) => boolean): [number, number] {
  let best: [number, number] = [from, from];
  let start = from;
  for (let s = from; s <= to; s += 1) {
    if (under(s)) start = s + 1;
    else if (s - start > best[1] - best[0]) best = [start, s];
  }
  return best;
}

/** A flat roof whose sides turn up a little, with a painted edge and lights under it. */
function canopy(body: Faces, glow: Faces, place: Place, across: (s: number) => [number, number], from: number, to: number, paint: RGB): void {
  const low = PLATFORM_M + HEAD_M;
  const spread = (s: number): [number, number, number] => {
    const [l, r] = across(s);
    return [l + 0.1, (l + r) / 2, r - 0.1];
  };
  for (let s = from; s < to; s += STEP_M) {
    const next = Math.min(to, s + STEP_M);
    const [[l, m, r], [ln, mn, rn]] = [spread(s), spread(next)];
    for (const [a, an, b, bn] of [[l, ln, m, mn], [r, rn, m, mn]] as const) {
      body.quad([place(s, a, low + 0.75), place(next, an, low + 0.75), place(next, bn, low + 0.4), place(s, b, low + 0.4)], ROOF);
      body.quad([place(s, a, low + 0.35), place(next, an, low + 0.35), place(next, bn, low), place(s, b, low)], UNDERSIDE);
      body.quad([place(s, a, low + 0.3), place(next, an, low + 0.3), place(next, an, low + 0.8), place(s, a, low + 0.8)], paint);
    }
    const half = Math.min(1.6, (r - l) / 4);
    for (const side of [-1, 1]) glow.quad([place(s + 0.6, m + side * half - 0.1, low - 0.06), place(next - 0.6, mn + side * half - 0.1, low - 0.06), place(next - 0.6, mn + side * half + 0.1, low - 0.06), place(s + 0.6, m + side * half + 0.1, low - 0.06)], LAMP, false);
  }
  for (const s of [from, to]) {
    const [l, m, r] = spread(s);
    for (const a of [l, r]) body.quad([place(s, a, low + 0.3), place(s, m, low - 0.05), place(s, m, low + 0.45), place(s, a, low + 0.8)], paint);
  }
}

/** Gamla stan's roof: tilted bays, each ending in a dark upright edge. */
const BAY_M = 7.5;
function sawtooth(body: Faces, glow: Faces, place: Place, across: (s: number) => [number, number], from: number, to: number): void {
  const low = PLATFORM_M + 4.2;
  const edge: RGB = [0.28, 0.27, 0.27];
  const sheet: RGB = [0.56, 0.54, 0.51];
  for (let s = from; s < to - 1; s += BAY_M) {
    const next = Math.min(to, s + BAY_M);
    const [[l, r], [ln, rn]] = [across(s), across(next)].map(([a, b]) => [a + 0.05, b - 0.05]) as [[number, number], [number, number]];
    const at = (f: number): [number, number, number] => [mix(l, ln, f), mix(r, rn, f), low + 0.2 + f * 0.9];
    // Seams in the sheet metal.
    for (let n = 0; n < 8; n++) {
      const [[a, b, up], [an, bn, upNext]] = [at(n / 8), at((n + 1) / 8)];
      const [here, there] = [mix(s, next, n / 8), mix(s, next, (n + 1) / 8)];
      body.quad([place(here, a, up), place(there, an, upNext), place(there, bn, upNext), place(here, b, up)], shade(sheet, n % 2 ? 1 : 0.93));
    }
    body.quad([place(s, l, low), place(next, ln, low), place(next, rn, low), place(s, r, low)], shade(ROOF, 0.8));
    block(body, place, [next - 0.3, next], [ln - 0.15, rn + 0.15], [low - 0.05, low + 1.45], edge);
    for (const [a, an] of [[l, ln], [r, rn]] as const) body.quad([place(s, a, low), place(next, an, low), place(next, an, low + 1.1), place(s, a, low + 0.2)], edge);
    for (const f of [0.28, 0.72]) glow.quad([place(s + 0.5, mix(l, r, f) - 0.1, low - 0.05), place(next - 0.5, mix(ln, rn, f) - 0.1, low - 0.05), place(next - 0.5, mix(ln, rn, f) + 0.1, low - 0.05), place(s + 0.5, mix(l, r, f) + 0.1, low - 0.05)], LAMP, false);
  }
}

/** Dark signs with white names, one along the platform for the trains and one across it, both readable from either side. */
function nameSign(body: Faces, signs: Faces, place: Place, s: number, right: number, up: number, name: string): void {
  const half = signHalf(name);
  addSign(signs, (along, side, z) => place(s + along, right + side, up + z), half, "along");
  addSign(signs, (along, side, z) => place(s + 3.2 + along, right + side, up + z), Math.min(half, 1.9), "across");
  block(body, place, [s - half, s + half], [right - 0.07, right + 0.07], [up - 0.42, up + 0.42], [0.16, 0.16, 0.18]);
}

export const SIGN_UP_M = 0.4;
/** Half the length of a name's sign at the platforms. */
export const signHalf = (name: string): number => Math.min(3.4, 0.9 + name.length * 0.15);

/** Both sides of a sign with a station's name, around a point. */
export function addSign(signs: Faces, at: Place, half: number, way: "along" | "across"): void {
  const up = SIGN_UP_M * (way === "across" ? half / 1.9 : 1);
  const p = (x: number, side: number, z: number): Vec => (way === "along" ? at(x, side * 0.09, z) : at(-side * 0.09, x, z));
  // Read from the right of the track, and from the left; or from behind, and from ahead.
  for (const side of [1, -1]) {
    const [a, b] = way === "along" ? [-half * -side, half * -side].map((x) => -x) : [-half * side, half * side];
    signs.picture([p(a!, side, -up), p(b!, side, -up), p(b!, side, up), p(a!, side, up)], 0, 1);
  }
}

// --- The bridge at Gamla stan --------------------------------------------------

/** The bridge starts this far from the station, is steel to the other shore, and then of concrete. */
const WATER_FROM = 122;
const STEEL_TO = 330;
/**
 * The mouths: how high over the rails they are open, how thick the roof is and how far in it can be seen.
 * The southern one is under Södermalmstorg, whose paving lies on its roof (SQUARE in quays.ts, MOUTH in scripts/slussen.py).
 */
const NORTH_MOUTH = { open: 8.2, roof: 1.5, length: 42 };
const SOUTH_MOUTH = { open: 5, roof: 1.1, length: 15 };

function buildCrossing(): Built {
  const { track: steps, heights, lanes, from } = crossing!;
  const track = decode(steps);
  const middle = -from / STEP_M;
  const [origin, base] = [track[middle]!, heights[middle]! / 100];
  const place = placer(track, heights.map((h) => h / 100 - base), middle, origin);
  /** Down to the water, or below the ground. */
  const down = (s: number) => -(heights[Math.min(heights.length - 1, Math.max(0, Math.round(middle + s / STEP_M)))]! / 100) - 1;
  const parts: Parts = { bed: new Faces(), body: new Faces(), glow: new Faces(), signs: new Faces() };
  const { bed, body } = parts;
  const rows = track.length - 1;
  const last = (rows - middle) * STEP_M;
  const sides = (s: number): [number, number] => {
    const row = Math.min(rows - 0.001, Math.max(0, middle + s / STEP_M));
    const at = (lane: number[]) => mix(lane[Math.floor(row)]!, lane[Math.floor(row) + 1]!, row % 1) / 10;
    return [at(lanes[0]!) - 3, at(lanes[3]!) + 3];
  };
  layTracks(bed, place, lanes.map((lane) => [0, ...lane]), -middle, STEP_M);
  for (let s = from; s < last; s += STEP_M) {
    const next = s + STEP_M;
    const [[l, r], [ln, rn]] = [sides(s), sides(next)];
    const strip = (faces: Faces, a: number, an: number, b: number, bn: number, za: number, zb: number, color: RGB) =>
      faces.quad([place(s, a, za), place(next, an, za), place(next, bn, zb), place(s, b, zb)], color);
    bed.quad([place(s, l, -0.15), place(next, ln, -0.15), place(next, rn, -0.15), place(s, r, -0.15)], BALLAST);
    const overWater = s >= WATER_FROM;
    const steel = overWater && s < STEEL_TO;
    const foot = overWater ? -1.7 : down(s);
    for (const [a, an, out] of [[l, ln, -1], [r, rn, 1]] as const) {
      strip(bed, a, an, a, an, foot, 0.25, steel ? GIRDER : CONCRETE);
      strip(bed, a - out * 0.35, an - out * 0.35, a, an, 0.25, 0.25, shade(CONCRETE, 1.08));
      strip(bed, a - out * 0.35, an - out * 0.35, a - out * 0.35, an - out * 0.35, -0.15, 0.25, CONCRETE);
      if (overWater) {
        // A walkway's railing.
        for (const up of [0.75, 1.25]) strip(body, a, an, a, an, up, up + 0.07, STEEL);
        for (const post of [s, s + 2.5]) block(body, place, [post - 0.04, post + 0.04], [a - 0.04, a + 0.04], [0.25, 1.3], STEEL);
        if (steel) for (const rib of [s + 0.6, s + 3.1]) block(body, place, [rib, rib + 0.12], [Math.min(a, a + out * 0.22), Math.max(a, a + out * 0.22)], [-1.7, 0.1], shade(GIRDER, 0.85));
      } else if (out < 0 || !besideRoad(s)) {
        // Upright bars toward the streets.
        for (let bar = s; bar < next; bar += 0.62) block(body, place, [bar, bar + 0.16], [a - 0.05, a + 0.05], [0.25, 2.7], [0.58, 0.6, 0.62]);
      }
    }
    if (overWater) strip(bed, l, ln, r, rn, -1.7, -1.7, shade(steel ? GIRDER : CONCRETE, 0.6));
  }
  // Three broad piers side by side in the water, and round ones on the southern quay.
  for (let s = WATER_FROM + 12; s < last - 8; s += s < STEEL_TO ? 21 : 15) {
    const [l, r] = sides(s);
    for (const f of [0.14, 0.5, 0.86]) {
      const at = mix(l, r, f);
      const [half, thick] = s < STEEL_TO ? [2.6, 0.7] : [0.7, 0.7];
      block(bed, place, [s - thick, s + thick], [at - half, at + half], [down(s), -1.6], CONCRETE);
    }
  }
  coveredRoad(body, place, (s) => sides(s)[1]);
  mouth(parts, place, from, -1, sides(from), down(from), NORTH_MOUTH);
  mouth(parts, place, last, 1, sides(last), down(last), SOUTH_MOUTH);
  return { position: [origin[0], origin[1], base], bed: bed.mesh(), body: body.mesh(), glow: parts.glow.mesh(), signs: parts.signs.mesh() };
}

/**
 * Centralbron, where it goes in under a roof on the station's west side: how far
 * out the roof reaches at some distances along the tracks. The real road runs in
 * under the ground there too, across the tracks.
 */
const ROAD_ROOF: [number, number][] = [[-50, 16.6], [-20, 19.8], [10, 24.6], [40, 30.6], [72, 38.4]];
const ROAD_ROOF_M = 4.4;
const besideRoad = (s: number) => s >= ROAD_ROOF[0]![0] && s < ROAD_ROOF[ROAD_ROOF.length - 1]![0] - 1;

function coveredRoad(faces: Faces, place: Place, station: (s: number) => number): void {
  const outer = (s: number) => {
    const i = Math.max(1, ROAD_ROOF.findIndex(([at]) => at >= s));
    const [[a, ra], [b, rb]] = [ROAD_ROOF[i - 1]!, ROAD_ROOF[i]!];
    return Math.max(station(s) + 0.1, mix(ra, rb, (s - a) / (b - a)));
  };
  const [first, last, top] = [ROAD_ROOF[0]![0], ROAD_ROOF[ROAD_ROOF.length - 1]![0], ROAD_ROOF_M];
  for (let s = first; s < last; s += 4) {
    const next = Math.min(last, s + 4);
    const [l, ln, r, rn] = [station(s), station(next), outer(s), outer(next)];
    faces.quad([place(s, l, top), place(next, ln, top), place(next, rn, top), place(s, r, top)], shade(PAVING, 1.1));
    faces.quad([place(s, l, 0), place(next, ln, 0), place(next, ln, top), place(s, l, top)], CONCRETE);
    faces.quad([place(s, r, -5), place(next, rn, -5), place(next, rn, top), place(s, r, top)], CONCRETE);
    for (const [a, b] of [[l, ln], [r, rn]] as const) for (const up of [0.6, 1.1]) faces.quad([place(s, a, top + up), place(next, b, top + up), place(next, b, top + up + 0.08), place(s, a, top + up + 0.08)], STEEL);
  }
  const [l, r] = [station(last), outer(last)];
  faces.quad([place(last, l, top - 0.9), place(last, r, top - 0.9), place(last, r, top), place(last, l, top)], shade(CONCRETE, 1.05));
  faces.quad([place(last - 5, l, -5), place(last - 5, r, -5), place(last - 5, r, top), place(last - 5, l, top)], DARK, false);
  for (const at of [l + 0.4, (l + r) / 2 - 1.2, r - 0.4]) block(faces, place, [last - 5, last], [at - 0.4, at + 0.4], [-5, top - 0.9], CONCRETE);
}

/** Where the four tracks go in under a roof. `into` is the way in along the track. */
function mouth({ body }: Parts, place: Place, s: number, into: 1 | -1, [l, r]: [number, number], foot: number, { open, roof, length }: typeof NORTH_MOUTH): void {
  const at: Place = (inward, right, up) => {
    // The track's direction at the mouth, straight on.
    const [a, b] = [place(s, right, up), place(s - into * 10, right, up)];
    return [a[0] + ((a[0] - b[0]) * inward) / 10, a[1] + ((a[1] - b[1]) * inward) / 10, a[2]];
  };
  const [left, right, top] = [l - 1.6, r + 1.6, open + roof];
  const middle = (l + r) / 2;
  const quad = (points: [number, number, number][], color: RGB, lit = true) => body.quad(points.map((p) => at(...p)) as [Vec, Vec, Vec, Vec], color, lit);
  quad([[0, left, open], [0, right, open], [0, right, top], [0, left, top]], shade(CONCRETE, 1.05));
  for (const [a, b] of [[left, l], [middle - 0.45, middle + 0.45], [r, right]] as const) block(body, at, [0, 1.6], [a, b], [foot, open], CONCRETE);
  // The roof and walls get darker inside.
  for (let n = 0; n < 4; n++) {
    const [d, next, dim] = [n * 2.5, (n + 1) * 2.5, 0.5 - n * 0.14];
    quad([[d, l, open], [next, l, open], [next, r, open], [d, r, open]], shade(CONCRETE, dim), false);
    quad([[d, l, -0.14], [next, l, -0.14], [next, r, -0.14], [d, r, -0.14]], shade(BALLAST, dim + 0.15), false);
    for (const side of [l, r]) quad([[d, side, -0.2], [next, side, -0.2], [next, side, open], [d, side, open]], shade(CONCRETE, dim), false);
  }
  quad([[10, l, -0.2], [10, r, -0.2], [10, r, open], [10, l, open]], DARK, false);
  quad([[0, left, top], [length, left, top], [length, right, top], [0, right, top]], shade(CONCRETE, 0.95));
  for (const side of [left, right]) quad([[0, side, foot], [length, side, foot], [length, side, top], [0, side, top]], shade(CONCRETE, 0.9));
  quad([[length, left, foot], [length, right, foot], [length, right, top], [length, left, top]], shade(CONCRETE, 0.9));
  for (const side of [left + 0.2, right - 0.2]) quad([[0, side, top], [length, side, top], [length, side, top + 1], [0, side, top + 1]], STEEL);
}

// --- Signs ---------------------------------------------------------------------

const pictures = new Map<string, HTMLCanvasElement>();
let fontReady = false;
void document.fonts.load("600 90px Barlow").finally(() => {
  fontReady = true;
  pictures.clear();
});

/** A station's name as on its signs. */
export function signPicture(name: string): HTMLCanvasElement {
  const found = pictures.get(name);
  if (found) return found;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [1024, 128];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#26272b";
  context.fillRect(0, 0, 1024, 128);
  context.fillStyle = "#fff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = "600 92px Barlow, sans-serif";
  // The signs have the names' proportions, but the pictures all have the same.
  const shape = (1024 / 128) / (signHalf(name) / SIGN_UP_M);
  context.translate(512, 68);
  context.scale(shape, 1);
  context.fillText(name, 0, 0, 960 / shape);
  if (fontReady) pictures.set(name, canvas);
  return canvas;
}

// --- Layers ----------------------------------------------------------------------

/** Colors as they are: the light is in them already. */
export const EVEN_LIGHT = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] as [number, number, number] };

export const STATIONS_FROM_ZOOM = 14.6;
const CROSSING_FROM_ZOOM = 13;
const built = new Map<string, { key: string; station: Built }>();
function stationOf(name: string, build: () => Built): Built {
  const key = `${groundVersion()}|${groundScale() === 0}`;
  const found = built.get(name);
  if (found?.key === key) return found.station;
  const station = build();
  built.set(name, { key, station });
  return station;
}

const DAY: [number, number, number] = [255, 255, 255];
export const PAINTED: Record<Light, [number, number, number]> = { dawn: [206, 196, 198], day: DAY, dusk: [140, 130, 146], night: [104, 108, 124] };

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

/** What goes under the lines and vehicles, and what goes over them. */
export function stationLayers({ light, zoom, center, reach, ride, place }: View) {
  const [under, over]: [SimpleMeshLayer[], SimpleMeshLayer[]] = [[], []];
  const away = ([lon, lat]: [number, number]) => Math.hypot((lon - center[0]) * 56_800, (lat - center[1]) * M_LAT);
  const scale = groundScale();
  const part = (id: string, position: Vec, mesh: Mesh, lit: boolean, texture?: HTMLCanvasElement) => new SimpleMeshLayer<Vec>({
    id: `station-${id}`,
    ...place,
    data: [position],
    mesh,
    ...(texture && { texture }),
    parameters: { cullMode: "none" },
    getPosition: ([lon, lat, up]) => [lon, lat, up * scale],
    getColor: lit ? PAINTED[light] : DAY,
    material: EVEN_LIGHT,
    updateTriggers: { getColor: light, getPosition: [scale, position[2]] },
  });
  const show = (id: string, name: string, { position, bed, body, glow, signs }: Built) => {
    under.push(part(`${id}-bed`, position, bed, true));
    over.push(part(`${id}-body`, position, body, true), part(`${id}-glow`, position, glow, false));
    // The bridge has none.
    if (id !== "crossing") over.push(part(`${id}-signs`, position, signs, false, signPicture(name)));
  };
  if (crossing && zoom >= CROSSING_FROM_ZOOM && scale > 0 && away(decode(crossing.track.slice(0, 2))[0]!) < reach + 600) {
    show("crossing", "Slussen", stationOf("crossing", buildCrossing));
  }
  if (zoom < STATIONS_FROM_ZOOM && !ride) return { under, over };
  for (const section of sections) {
    if (away([section.track[0]! / 1e6, section.track[1]! / 1e6]) > reach + 250) continue;
    show(section.name, section.name, stationOf(section.name, () => buildStation(section)));
  }
  return { under, over };
}
