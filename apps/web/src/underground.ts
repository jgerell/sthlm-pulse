// Riding along underground: once a train has gone down into its tunnel, the city is
// painted over and the camera follows behind the train through the rock, at the
// height the tracks really have. The tunnel is a mesh built around the train as it
// goes: a lit rock vault with two tracks, which opens up into a hall at stations.
import type { CustomLayerInterface } from "mapbox-gl/esm";
import { onDeck } from "./bridges";
import { groundScale, groundVersion, trueHeight } from "./ground";
import type { Mesh } from "./models";
import type { PlacedCar } from "./ride";
import { addSign, Faces, mouths as sharedMouths, signHalf, signPicture } from "./stations";
import { DEEP, isDeep } from "./tunnels";
import { locate, type Travel } from "./trips";

type RGB = readonly [number, number, number];
type Vec = [number, number, number];

/** deck.gl's own meters per degree, so the tunnel fits the cars in it. */
const M_LAT = 40.03e6 / 360;
const metersEast = (lat: number) => M_LAT * Math.cos((lat * Math.PI) / 180);

/**
 * The scene is lifted up over the ground, since Mapbox's camera can't go into it, but
 * the tracks no further than this: what's near the camera is cut off, and more so high up.
 */
const OVER_GROUND_M = 18;

/** Trains run on the left; the other track is this far to the right, for models 1.4 times their size. */
const OTHER_TRACK_M = 5;
const MIDDLE_M = OTHER_TRACK_M / 2;

/** Within this distance from its mouth a tunnel comes to its own height. */
const MEET_M = 130;
/** Ground this far above the track is in the way of a mouth, and how far out one is moved at most. */
const CLEAR_M = 3;
const LONGEST_CUT_M = 120;
const ROAD_IN_THE_WAY_M = 16;
/** Outside a mouth the ground's own height takes over within this distance. */
const APRON_M = 45;

/** A path by distance along it. */
interface Track {
  path: Travel["path"];
  at: number[];
  /** Real height above the sea at each point. */
  up: number[];
  deep: boolean[];
  /** Where the train stops. */
  stops: number[];
  mouths: Mouth[];
  /** The ground it was worked out from. */
  version: number;
}

interface Mouth {
  s: number;
  /** Where the timetable's line goes in, and the height of the track from there out to the mouth. */
  from: number;
  level: number;
  /** 1 when the tunnel lies ahead of it, -1 when behind. */
  inward: 1 | -1;
  portal?: TunnelPiece;
  /** One of those at Gamla stan, for four tracks and drawn with the station. */
  shared?: boolean;
}

const known = new WeakMap<Travel["path"], Track>();

function trackOf({ path, timestamps }: Travel): Track {
  const found = known.get(path);
  if (found?.version === groundVersion()) return found;
  const at = [0];
  const stops = [0];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const length = Math.hypot((b[0] - a[0]) * metersEast(a[1]), (b[1] - a[1]) * M_LAT);
    at.push(at[i - 1]! + length);
    if (length < 0.5 && timestamps[i]! - timestamps[i - 1]! >= 5) stops.push(at[i]!);
  }
  stops.push(at[at.length - 1]!);
  const track: Track = {
    path, at, stops, mouths: [],
    version: groundVersion(),
    deep: path.map(isDeep),
    up: path.map((p) => {
      if (isDeep(p)) return p[2]! + DEEP;
      return Math.max(trueHeight(...mercator(p[0], p[1])), p[2] ?? 0);
    }),
  };
  const moved: Mouth[] = [];
  for (let i = 1; i < path.length; i++) {
    if (track.deep[i] !== track.deep[i - 1]) track.mouths.push(track.deep[i] ? { s: at[i]!, from: at[i]!, level: 0, inward: 1 } : { s: at[i - 1]!, from: at[i - 1]!, level: 0, inward: -1 });
  }
  const placed = placeShared(track);
  for (const mouth of track.mouths) {
    // In the height data a mouth is often still inside the hill: the tunnel goes on to where the ground is clear.
    const { s, inward } = mouth;
    const outside = (d: number) => s - d * inward;
    const levelFrom = (d: number) => [15, 25, 35, 45].reduce((sum, more) => sum + spotAt(track, outside(d + more)).up, 0) / 4;
    const clear = (d: number) => {
      const level = levelFrom(d);
      return [0, 5, 10].every((more) => groundBeside(track, outside(d + more)) < level + CLEAR_M) &&
        // A road right over the mouth would be in the camera's way.
        [-12, -6, 0, 6, 12, 18, 24].every((more) => {
          const over = roadOver(track, outside(d + more)) - level;
          return !(over > 1 && over < ROAD_IN_THE_WAY_M);
        });
    };
    const known = placed.get(mouth);
    let d = known === undefined ? 0 : (s - known) * inward;
    while (known === undefined && d < LONGEST_CUT_M && !clear(d) && !spotAt(track, outside(d + 45)).deep) d += 3;
    moved.push({ ...mouth, s: outside(d), from: s, level: levelFrom(Math.max(0, d)), shared: known !== undefined });
  }
  track.mouths = moved;
  for (const { s, from, level, inward } of track.mouths) {
    const drawnOut = (from - s) * inward;
    // A long way out, the tunnel gets to the mouth's height there instead.
    if (drawnOut > MEET_M) continue;
    const step = level - track.up[at.indexOf(from)]!;
    const start = drawnOut < 0 ? s : from;
    for (let i = 0; i < at.length; i++) {
      const into = (at[i]! - start) * inward;
      if (track.deep[i] && into < MEET_M && (at[i]! - from) * inward >= 0) track.up[i]! += step * (1 - smooth(into / MEET_M));
    }
  }
  known.set(path, track);
  return track;
}

/** The mouths that are drawn with Gamla stan's station, and where they are along the track. */
function placeShared(track: Track): Map<Mouth, number> {
  const placed = new Map<Mouth, number>();
  const end = track.at[track.at.length - 1]!;
  for (const { at, toward } of sharedMouths) {
    const [s, open] = [nearestOn(track, at, 0, end), nearestOn(track, toward, 0, end)];
    if (s === null || open === null) continue;
    const near = track.mouths
      .filter((mouth) => mouth.inward === Math.sign(s - open) && Math.abs(mouth.s - s) < 150)
      .sort((a, b) => Math.abs(a.s - s) - Math.abs(b.s - s))[0];
    if (near) placed.set(near, s);
  }
  return placed;
}

interface Spot {
  lon: number;
  lat: number;
  up: number;
  deep: boolean;
}

/** The highest ground beside the track, where the camera and the other track are. */
function groundBeside(track: Track, s: number): number {
  const { lon, lat } = spotAt(track, s);
  const [east, north] = headingAt(track, s);
  return Math.max(...[-4, MIDDLE_M, 9].map((right) => trueHeight(...mercator(lon + (north * right) / metersEast(lat), lat - (east * right) / M_LAT))));
}

const mercator = (lon: number, lat: number): [number, number] =>
  [lon / 360 + 0.5, 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)];

/** Height of a road's bridge over the track, or NaN. */
function roadOver(track: Track, s: number): number {
  const { lon, lat } = spotAt(track, s);
  return onDeck([lon, lat], "bus")[2] ?? NaN;
}

/** The point at a distance along the track; past the ends it goes straight on. */
function spotAt({ path, at, up, deep, mouths }: Track, s: number): Spot {
  let [low, high] = [1, at.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle]! < s) low = middle + 1;
    else high = middle;
  }
  // Points on the same place have no direction.
  let i = low;
  while (i > 1 && at[i]! - at[i - 1]! < 0.5) i--;
  const [a, b] = [path[i - 1]!, path[i]!];
  const f = (s - at[i - 1]!) / (at[i]! - at[i - 1]! || 1);
  const inside = Math.min(1, Math.max(0, f));
  const [lon, lat] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const cut = mouths.find((mouth) => (mouth.from - s) * mouth.inward > 0 && (s - mouth.s) * mouth.inward > 0);
  if (cut) {
    const length = Math.abs(cut.from - cut.s);
    const inner = length > MEET_M ? up[at.indexOf(cut.from)]! : cut.level;
    return { lon, lat, up: mix(cut.level, inner, smooth(Math.abs(s - cut.s) / length)), deep: true };
  }
  const opened = mouths.find((mouth) => (s - mouth.from) * mouth.inward > 0 && (mouth.s - s) * mouth.inward > 0);
  if (opened) return { lon, lat, up: opened.level, deep: false };
  if (deep[i - 1]! && deep[i]!) return { lon, lat, up: mix(up[i - 1]!, up[i]!, inside), deep: true };
  // In the open the track follows the ground between its points too, or a bridge over it.
  const deck = a[2] === undefined || b[2] === undefined || deep[i - 1] || deep[i] ? -Infinity : mix(a[2], b[2], inside);
  let height = Math.max(trueHeight(...mercator(lon, lat)), deck);
  // It comes to a mouth at the mouth's height.
  for (const mouth of mouths) {
    const outer = mouth.inward > 0 ? Math.min(mouth.s, mouth.from) : Math.max(mouth.s, mouth.from);
    const out = (outer - s) * mouth.inward;
    if (out >= 0 && out < APRON_M) height = mix(mouth.level, height, smooth(out / APRON_M));
  }
  return { lon, lat, up: height, deep: false };
}

/** East and north of the way ahead at a distance along the track, as a unit vector. */
function headingAt(track: Track, s: number, reach = 6): [number, number] {
  const [a, b] = [spotAt(track, s - reach), spotAt(track, s + reach)];
  const [east, north] = [(b.lon - a.lon) * metersEast(a.lat), (b.lat - a.lat) * M_LAT];
  const length = Math.hypot(east, north) || 1;
  return [east / length, north / length];
}

/** How far along its track a vehicle is at time t. */
function progress(travel: Travel, track: Track, t: number): number | null {
  const here = locate(travel, t);
  if (!here) return null;
  const a = track.path[here.index - 1]!;
  return track.at[here.index - 1]! + Math.hypot((here.point[0] - a[0]) * metersEast(a[1]), (here.point[1] - a[1]) * M_LAT);
}

/** How far below the ground a vehicle is right now, in meters; 0 in the open, or when the ground is flat. */
export function depthAt(travel: Travel, t: number): number {
  const here = locate(travel, t);
  if (!here || !isDeep(here.point) || groundScale() === 0) return 0;
  const [lon, lat, height] = here.point;
  const ground = trueHeight(lon / 360 + 0.5, 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI));
  return Math.max(0, ground - height! - DEEP);
}

// --- The mesh ----------------------------------------------------------------

const ROCK: RGB = [0.42, 0.4, 0.39];
const GRAVEL: RGB = [0.2, 0.19, 0.19];
const SLEEPER: RGB = [0.33, 0.31, 0.29];
const STEEL: RGB = [0.72, 0.73, 0.76];
const PLATFORM: RGB = [0.62, 0.62, 0.61];
const EDGE: RGB = [0.95, 0.93, 0.86];
const LAMP: RGB = [1, 0.95, 0.82];

/** How bright deck.gl draws a mesh with these normals. */
const MESH_LIGHT = 0.7;
/** What can be seen through a mouth from inside: colors, and how far. */
export interface Outside {
  sky: RGB;
  ground: RGB;
}
const OUTSIDE_M = 380;
const STEP_M = 5;
const LAMP_EVERY_M = 25;
const SLEEPER_EVERY_M = 1.7;
const BEHIND_M = 80;
const AHEAD_M = 620;
/** The mesh is built anew when the train has come this far. */
const REBUILD_M = 120;
/** The vault from its left foot to its right, as shares of its half width and its height. */
const VAULT: [number, number][] = [
  [-1, 0], [-1.04, 0.22], [-1, 0.45], [-0.86, 0.68], [-0.58, 0.87], [-0.22, 0.98],
  [0.22, 0.98], [0.58, 0.87], [0.86, 0.68], [1, 0.45], [1.04, 0.22], [1, 0],
];
const TUNNEL = { half: 6.4, height: 9.6 };
const HALL = { half: 13.5, height: 13 };
const PLATFORM_M = 1.5;

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, f: number) => a + (b - a) * f;
/** The same roughness every time for the same piece of rock. */
const rough = (n: number, k: number) => { const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x) - 0.5; };

export interface TunnelPiece {
  mesh: Mesh;
  /** What's on it, when it's a station's signs. */
  picture?: HTMLCanvasElement;
  position: [number, number, number];
}

/** The station at a place, if there is one. */
export type NameAt = (lon: number, lat: number) => string | undefined;

/** A hall has its name once on each wall, this far in and so many times the size of an outdoor sign, to be read from behind the train. */
const NAME_IN_M = 22;
const NAME_SCALE = 2.4;

function buildPiece(track: Track, from: number, to: number, trainLength: number, tint: RGB, outside: Outside, nameAt: NameAt): TunnelPiece[] {
  const origin = spotAt(track, (from + to) / 2);
  const perLon = metersEast(origin.lat);
  const positions: number[] = [];
  const colors: number[] = [];
  const quad = (points: [Vec, Vec, Vec, Vec], shades: [RGB, RGB, RGB, RGB]) => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      positions.push(...points[i]!);
      colors.push(...shades[i]!);
    }
  };
  /** A point beside the track: meters to the right of it and above it. */
  const frames = new Map<number, { spot: Spot; east: number; north: number }>();
  const place = (s: number, right: number, up: number): Vec => {
    let frame = frames.get(s);
    if (!frame) {
      const [east, north] = headingAt(track, s);
      frames.set(s, (frame = { spot: spotAt(track, s), east, north }));
    }
    const { spot, east, north } = frame;
    return [(spot.lon - origin.lon) * perLon + north * right, (spot.lat - origin.lat) * M_LAT - east * right, spot.up + up];
  };

  const platform = trainLength / 2 + 8;
  const stops = track.stops.filter((s) => s > from - 200 && s < to + 200 && spotAt(track, s).deep);
  /** From 0 in the tunnel to 1 in a station's hall. */
  const hallAt = (s: number) => Math.max(0, ...stops.map((stop) => smooth((platform + 12 - Math.abs(s - stop)) / 10)));
  /** Pools of light around the lamps; halls are bright all through. */
  const lightAt = (s: number) => {
    const away = Math.abs(((s % LAMP_EVERY_M) + LAMP_EVERY_M) % LAMP_EVERY_M - LAMP_EVERY_M / 2);
    return mix(0.2 + 0.75 * Math.exp(-(away ** 2) / 28), 1.12, hallAt(s));
  };
  const lit = (color: RGB, light: number): RGB => [color[0] * light, color[1] * light, color[2] * light];

  const first = Math.floor(from / STEP_M);
  let end = Math.ceil(to / STEP_M);
  // The tunnel stops where the track comes out into the open.
  const train = from + BEHIND_M;
  for (let n = Math.ceil(train / STEP_M); n < end; n++) {
    if (!spotAt(track, n * STEP_M).deep && n * STEP_M < track.at[track.at.length - 1]!) end = n;
  }
  const ring = (n: number): Vec[] => {
    const s = n * STEP_M;
    const hall = hallAt(s);
    const [half, height] = [mix(TUNNEL.half, HALL.half, hall), mix(TUNNEL.height, HALL.height, hall)];
    return VAULT.map(([x, z], k) => {
      const bump = k === 0 || k === VAULT.length - 1 ? 0 : rough(n, k) * mix(0.75, 1.1, hall);
      return place(s, MIDDLE_M + x * half + Math.sign(x) * bump, z * height + bump * 0.5);
    });
  };
  const rockAt = (n: number, k: number): RGB => {
    const s = n * STEP_M;
    const hall = hallAt(s);
    // Halls are painted in the line's color, like many of the real ones.
    const paint = hall * (0.35 + 0.5 * smooth(0.5 + rough(Math.floor(n / 2), k + 40) * 1.4));
    const grain = 1 + rough(n, k + 20) * 0.3;
    // Lighter by the lamps on the walls, darker up in the vault.
    const [, z] = VAULT[k]!;
    const light = lightAt(s) * mix(1.1 - 0.75 * Math.abs(z - 0.5), 1, hall) * grain;
    return lit([mix(ROCK[0], tint[0], paint), mix(ROCK[1], tint[1], paint), mix(ROCK[2], tint[2], paint)], light);
  };

  for (let n = first; n < end; n++) {
    const [near, far] = [ring(n), ring(n + 1)];
    for (let k = 1; k < VAULT.length; k++) {
      quad([near[k - 1]!, far[k - 1]!, far[k]!, near[k]!], [rockAt(n, k - 1), rockAt(n + 1, k - 1), rockAt(n + 1, k), rockAt(n, k)]);
    }
    const [s, next] = [n * STEP_M, (n + 1) * STEP_M];
    const [here, there] = [lightAt(s), lightAt(next)];
    const strip = (left: number, right: number, up: number, color: RGB) =>
      quad([place(s, left, up), place(next, left, up), place(next, right, up), place(s, right, up)],
        [lit(color, here), lit(color, there), lit(color, there), lit(color, here)]);
    const half = Math.max(TUNNEL.half, mix(TUNNEL.half, HALL.half, hallAt(s)), mix(TUNNEL.half, HALL.half, hallAt(next))) + 1;
    strip(MIDDLE_M - half, MIDDLE_M + half, -0.12, GRAVEL);
    for (const center of [0, OTHER_TRACK_M]) for (const side of [-1, 1]) strip(center + side - 0.07, center + side + 0.07, 0.06, STEEL);

    if (hallAt(s) === 1 && hallAt(next) === 1) {
      for (const [edge, wall] of [[-2.6, MIDDLE_M - HALL.half], [OTHER_TRACK_M + 2.6, MIDDLE_M + HALL.half]] as const) {
        const inward = Math.sign(wall - edge);
        strip(edge, wall + inward, PLATFORM_M, PLATFORM);
        strip(edge + inward * 0.5, edge + inward * 0.8, PLATFORM_M + 0.02, EDGE);
        const face = lit(PLATFORM, 0.55);
        quad([place(s, edge, -0.12), place(next, edge, -0.12), place(next, edge, PLATFORM_M), place(s, edge, PLATFORM_M)], [face, face, face, face]);
        for (const [at, other] of [[s, s - STEP_M], [next, next + STEP_M]] as const) {
          if (hallAt(other) === 1) continue;
          quad([place(at, edge, -0.12), place(at, wall + inward, -0.12), place(at, wall + inward, PLATFORM_M), place(at, edge, PLATFORM_M)], [face, face, face, face]);
        }
        // A row of lights over each platform.
        const over = (edge + wall) / 2;
        quad([place(s + 0.6, over - 0.25, 8.4), place(next - 0.6, over - 0.25, 8.4), place(next - 0.6, over + 0.25, 8.4), place(s + 0.6, over + 0.25, 8.4)], [LAMP, LAMP, LAMP, LAMP]);
      }
    }
  }
  const stop = end * STEP_M;
  for (let s = Math.ceil(from / LAMP_EVERY_M) * LAMP_EVERY_M + LAMP_EVERY_M / 2; s < stop - 2; s += LAMP_EVERY_M) {
    if (hallAt(s) > 0) continue;
    for (const side of [-1, 1]) {
      const right = MIDDLE_M + side * (TUNNEL.half - 0.9);
      quad([place(s - 0.9, right, 5.4), place(s + 0.9, right, 5.4), place(s + 0.9, right, 5.8), place(s - 0.9, right, 5.8)], [LAMP, LAMP, LAMP, LAMP]);
    }
  }
  for (let s = Math.ceil(from / SLEEPER_EVERY_M) * SLEEPER_EVERY_M; s < stop - 1; s += SLEEPER_EVERY_M) {
    const color = lit(SLEEPER, lightAt(s));
    for (const center of [0, OTHER_TRACK_M]) {
      quad([place(s, center - 1.7, 0), place(s + 0.5, center - 1.7, 0), place(s + 0.5, center + 1.7, 0), place(s, center + 1.7, 0)], [color, color, color, color]);
    }
  }
  // Outside the mouth: ground, the tracks on it and the sky, so the train can be seen going out.
  if (stop < to - STEP_M) {
    const [east, north] = headingAt(track, stop, 14);
    const from = place(stop, 0, 0);
    const flat = (color: RGB): [RGB, RGB, RGB, RGB] => [color, color, color, color];
    let edge = stop;
    for (; edge < stop + OUTSIDE_M && edge < track.at[track.at.length - 1]! && (edge === stop || !spotAt(track, edge).deep); edge += STEP_M) {
      const [a, b] = [place(edge, 0, -0.2), place(edge + STEP_M, 0, -0.2)];
      const beside = ([x, y, z]: Vec, right: number): Vec => [x + north * right, y - east * right, z];
      quad([beside(a, -400), beside(b, -400), beside(b, 400), beside(a, 400)], flat(outside.ground));
      for (const center of [0, OTHER_TRACK_M]) {
        for (const side of [-1, 1]) {
          const [left, right] = [center + side - 0.07, center + side + 0.07];
          quad([place(edge, left, 0.06), place(edge + STEP_M, left, 0.06), place(edge + STEP_M, right, 0.06), place(edge, right, 0.06)], flat(STEEL));
        }
      }
    }
    const horizon = (angle: number, up: number): Vec => {
      const [ahead, right] = [Math.cos(angle) * OUTSIDE_M, Math.sin(angle) * OUTSIDE_M];
      return [from[0] + east * ahead + north * right, from[1] + north * ahead - east * right, from[2] + up];
    };
    for (let k = -6; k < 6; k++) {
      const [a, b] = [(k * Math.PI) / 12, ((k + 1) * Math.PI) / 12];
      quad([horizon(a, -60), horizon(b, -60), horizon(b, 300), horizon(a, 300)], flat(outside.sky));
    }
  }

  const position: Vec = [origin.lon, origin.lat, 0];
  const pieces: TunnelPiece[] = [{ position, mesh: meshOf(positions, colors) }];
  for (const at of stops) {
    const { lon, lat } = spotAt(track, at);
    const name = nameAt(lon, lat);
    if (!name) continue;
    const signs = new Faces();
    const middle = at - platform + NAME_IN_M;
    if (middle < from || middle > to) continue;
    for (const wall of [MIDDLE_M - HALL.half + 0.9, MIDDLE_M + HALL.half - 0.9]) {
      addSign(signs, (along, side, up) => place(middle + along * NAME_SCALE, wall + side, 5.4 + up * NAME_SCALE), signHalf(name), "along");
    }
    pieces.push({ position, mesh: signs.mesh(), picture: signPicture(name) });
  }
  return pieces;
}

function meshOf(positions: number[], colors: number[]): Mesh {
  const count = positions.length / 3;
  return {
    attributes: {
      POSITION: { value: new Float32Array(positions), size: 3 },
      // Lit by its own colors, but a normal can't be nothing.
      NORMAL: { value: new Float32Array(count * 3).fill(1), size: 3 },
      COLOR_0: { value: new Float32Array(colors).map((c) => Math.min(1 / MESH_LIGHT, c)), size: 3 },
      TEXCOORD_0: { value: new Float32Array(count * 2), size: 2 },
    },
  };
}

/** The tunnel around one ridden train. The metro's lines are its real tracks, so its trains stay on them in the open. */
export function createTunnel(trainLength: number, color: RGB, seen: Outside, onTracks: boolean, nameAt: NameAt) {
  const tint: RGB = [color[0] / 255, color[1] / 255, color[2] / 255];
  // The mesh is drawn at this share of its colors.
  const bright = (rgb: RGB) => rgb.map((c) => c / 255 / MESH_LIGHT) as unknown as RGB;
  const outside = { sky: bright(seen.sky), ground: bright(seen.ground) };
  /** What was last built, and for where. */
  let piece: { path: Travel["path"]; from: number; data: TunnelPiece[] } | null = null;
  /** How far above its real height the scene is drawn right now. */
  let lift = 0;
  const lifted = (pieces: TunnelPiece[]) => pieces.map(({ position: [lon, lat], ...rest }): TunnelPiece => ({ ...rest, position: [lon, lat, lift] }));
  return {
    /** Lifts the scene over the ground by the camera, and says how far. */
    rise(travel: Travel, t: number, distance: number): number {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null) return lift;
      const behind = cameraAt(s, trainLength, distance);
      const { lon, lat } = spotAt(track, behind);
      return (lift = Math.max(0, trueHeight(...mercator(lon, lat)) * groundScale()) + OVER_GROUND_M - levelAt(track, behind));
    },
    /** The stretch of tunnel to draw at time t. */
    pieces(travel: Travel, t: number): TunnelPiece[] {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null) return lifted(piece?.data ?? []);
      const from = s - trainLength / 2 - BEHIND_M;
      if (piece?.path !== travel.path || Math.abs(from - piece.from) > REBUILD_M) {
        piece = { path: travel.path, from, data: buildPiece(track, from, from + BEHIND_M + trainLength + AHEAD_M, trainLength, tint, outside, nameAt) };
      }
      return lifted(piece.data);
    },
    /** Puts the cars near the ridden train on the tunnel's two tracks; those elsewhere are left out. */
    place(cars: PlacedCar[], travel: Travel, t: number): PlacedCar[] {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null) return [];
      return cars.flatMap((car) => {
        const along = nearestOn(track, car.position, s - trainLength / 2 - BEHIND_M, s + trainLength + AHEAD_M);
        if (along === null || (onTracks && !sharesTunnel(track, car, along))) return [];
        return [put(track, car, along, 1, lift)];
      });
    },
    /** Where the tunnel's camera is, behind the train and over the space between the tracks. */
    pose(travel: Travel, t: number, look: number, distance: number): ClosePose | null {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null) return null;
      const behind = cameraAt(s, trainLength, distance);
      const deep = isDeepAt(track, behind);
      const away = deep ? 0 : Math.min(...track.mouths.map((mouth) => Math.abs(mouth.s - behind)));
      const weight = 1 - smooth((away - 10) / DESCENT_M);
      const spot = spotAt(track, behind);
      const [east, north] = headingAt(track, behind, 14);
      const eye: [number, number] = [spot.lon + (north * MIDDLE_M) / metersEast(spot.lat), spot.lat - (east * MIDDLE_M) / M_LAT];
      const [toEast, toNorth] = headingAt(track, behind + AIM_M / 2, AIM_M / 2);
      const heading = Math.atan2(toEast, toNorth) + look;
      const level = levelAt(track, behind);
      return {
        weight, below: deep, eye,
        eyeUp: level + EYE_M,
        target: [eye[0] + (Math.sin(heading) * AIM_M) / metersEast(spot.lat), eye[1] + (Math.cos(heading) * AIM_M) / M_LAT],
        targetUp: levelAt(track, behind + AIM_M) + 1.2,
      };
    },
    /** The portals near the ridden train, as seen from the open. */
    portals(travel: Travel, t: number): TunnelPiece[] {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null) return [];
      return track.mouths.filter((mouth) => !mouth.shared && Math.abs(mouth.s - s) < PORTALS_WITHIN_M).map((mouth) => (mouth.portal ??= buildPortal(track, mouth)));
    },
    /** Whether a car on a track beside the ridden train's is in the tunnel with it, out of sight from the open. */
    hides(car: PlacedCar, travel: Travel, t: number): boolean {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      const along = s === null ? null : nearestOn(track, car.position, s - 1200, s + 1200);
      return along !== null && isDeepAt(track, along);
    },
    /**
     * In the open, brings the line's trains over to the portal's two tracks as they
     * come near it, and leaves out cars that have gone in. Null for a car elsewhere.
     */
    settle(car: PlacedCar, travel: Travel, t: number): PlacedCar | "gone" | null {
      const track = trackOf(travel);
      const s = progress(travel, track, t);
      if (s === null || !track.mouths.length) return null;
      const along = nearestOn(track, car.position, s - 1200, s + 1200);
      if (along === null) return null;
      const { away, shared } = track.mouths
        .map((mouth) => ({ away: Math.abs(mouth.s - along), shared: mouth.shared }))
        .reduce((a, b) => (b.away < a.away ? b : a));
      if (isDeepAt(track, along)) return away > PORTAL_LENGTH_M - 8 ? "gone" : shared ? { ...car, height: levelAt(track, along), pitch: 0 } : put(track, car, along, 1);
      if (shared) return car;
      const nearMouth = 1 - smooth((away - 30) / (DESCENT_M - 30));
      if (onTracks) return put(track, car, along, nearMouth);
      // Meeting trains keep to their own track in the open too.
      return put(track, car, along, nearMouth, 0, 1 - smooth((Math.abs(along - s) - 600) / 500));
    },
  };
}

/** Where along the track the tunnel's camera is. */
const cameraAt = (s: number, trainLength: number, distance: number) => s - trainLength / 2 - 24 * Math.min(1.8, distance);

/** A camera position close behind the train, and how far the view has come over to it. */
export interface ClosePose {
  /** From 0 far from any tunnel to 1 in one. */
  weight: number;
  below: boolean;
  eye: [number, number];
  eyeUp: number;
  target: [number, number];
  targetUp: number;
}

/** Whether a car runs in the ridden train's tunnel: behind or ahead on its track, or meeting it on the next one. */
function sharesTunnel(track: Track, car: PlacedCar, along: number): boolean {
  const spot = spotAt(track, along);
  const [east, north] = headingAt(track, along);
  const [x, y] = [(car.position[0] - spot.lon) * metersEast(spot.lat), (car.position[1] - spot.lat) * M_LAT];
  const aside = Math.abs(x * north - y * east);
  const yaw = (car.yaw * Math.PI) / 180;
  return aside < (Math.cos(yaw) * east + Math.sin(yaw) * north > 0 ? 3 : 15);
}

/** Puts a car on the nearer of the two tracks, wholly or a share of the way. */
function put(track: Track, car: PlacedCar, along: number, share: number, lift = 0, aside = share): PlacedCar {
  const spot = spotAt(track, along);
  const [east, north] = headingAt(track, along);
  const yaw = (car.yaw * Math.PI) / 180;
  const same = Math.cos(yaw) * east + Math.sin(yaw) * north > 0;
  const right = same ? 0 : OTHER_TRACK_M;
  const [lon, lat] = [spot.lon + (north * right) / metersEast(spot.lat), spot.lat - (east * right) / M_LAT];
  const slope = (Math.atan2(levelAt(track, along + 8) - levelAt(track, along - 8), 16) * 180) / Math.PI;
  const turn = (Math.atan2(north, east) * 180) / Math.PI + (same ? 0 : 180) - car.yaw;
  return {
    ...car,
    position: [mix(car.position[0], lon, Math.max(share, aside)), mix(car.position[1], lat, Math.max(share, aside))],
    yaw: car.yaw + (((turn % 360) + 540) % 360 - 180) * share,
    pitch: mix(car.pitch, same ? -slope : slope, share),
    height: mix(car.height, levelAt(track, along), share) + lift,
  };
}

/** Whether a distance along the track is in a tunnel. */
const isDeepAt = (track: Track, s: number) => spotAt(track, Math.min(track.at[track.at.length - 1]!, Math.max(0, s))).deep;

/** Height of the track, evened out so that bumps in the ground don't shake the view. */
function levelAt(track: Track, s: number): number {
  let [sum, weights] = [0, 0];
  for (let d = -24; d <= 24; d += 4) {
    const weight = 28 - Math.abs(d);
    sum += spotAt(track, s + d).up * weight;
    weights += weight;
  }
  return sum / weights;
}

/** The camera comes down to the track, and up again, over this distance from a mouth. */
const DESCENT_M = 210;
const PORTALS_WITHIN_M = 1200;
const PORTAL_LENGTH_M = 30;
const CONCRETE: RGB = [0.72, 0.71, 0.69];

/** A concrete portal around a tunnel's mouth, dark inside. */
function buildPortal(track: Track, mouth: Mouth): TunnelPiece {
  const origin = spotAt(track, mouth.s);
  const level = levelAt(track, mouth.s);
  const [east, north] = headingAt(track, mouth.s, 14);
  const positions: number[] = [];
  const colors: number[] = [];
  /** Meters into the tunnel, right of the track and up. */
  const place = (into: number, right: number, up: number): Vec => {
    const s = into * mouth.inward;
    return [east * s + north * right, north * s - east * right, up];
  };
  const quad = (points: [Vec, Vec, Vec, Vec], color: RGB) => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      positions.push(...points[i]!);
      colors.push(...color);
    }
  };
  const [left, right, top, foot] = [MIDDLE_M - 9.5, MIDDLE_M + 9.5, 12, -6];
  const arch = VAULT.map(([x, z]): [number, number] => [MIDDLE_M + x * TUNNEL.half, z * TUNNEL.height]);
  const shade = (f: number): RGB => [CONCRETE[0] * f, CONCRETE[1] * f, CONCRETE[2] * f];
  const middle = (arch.length - 1) / 2;
  for (let k = 1; k < arch.length; k++) {
    const [a, b] = [arch[k - 1]!, arch[k]!];
    // The wall around the opening, the arch's thickness, and the dark a little way in.
    const out = ([x, z]: [number, number], n: number): Vec =>
      n === 0 || n === arch.length - 1 ? place(0, n ? right : left, foot) : z < TUNNEL.height * 0.6 ? place(0, n > middle ? right : left, z) : place(0, n === 3 ? left : n === 8 ? right : x, top);
    quad([place(0, ...a), out(a, k - 1), out(b, k), place(0, ...b)], shade(1));
    quad([place(0, ...a), place(2.5, ...a), place(2.5, ...b), place(0, ...b)], shade(0.45));
    quad([place(2.5, MIDDLE_M, 0), place(2.5, ...a), place(2.5, ...b), place(2.5, MIDDLE_M, 0)], [0, 0, 0]);
  }
  quad([place(2.5, MIDDLE_M - 7, 0), place(2.5, MIDDLE_M + 7, 0), place(2.5, MIDDLE_M + 7, foot), place(2.5, MIDDLE_M - 7, foot)], [0, 0, 0]);
  const end = PORTAL_LENGTH_M;
  quad([place(0, left, top), place(end, left, top), place(end, right, top), place(0, right, top)], shade(0.92));
  for (const side of [left, right]) quad([place(0, side, foot), place(end, side, foot), place(end, side, top), place(0, side, top)], shade(0.75));
  quad([place(end, left, foot), place(end, right, foot), place(end, right, top), place(end, left, top)], shade(0.75));
  return { position: [origin.lon, origin.lat, level], mesh: meshOf(positions, colors) };
}

const EYE_M = 7.4;
const AIM_M = 45;
/** Cars further than this from the ridden train's track run in another tunnel. */
const SAME_TUNNEL_M = 22;

/** How far along the track, between two distances, a position is nearest; null when it isn't near. */
function nearestOn({ path, at }: Track, position: [number, number], from: number, to: number): number | null {
  let best = SAME_TUNNEL_M;
  let found: number | null = null;
  const perLon = metersEast(position[1]);
  for (let i = 1; i < path.length; i++) {
    if (at[i]! < from || at[i - 1]! > to) continue;
    const [a, b] = [path[i - 1]!, path[i]!];
    const [ax, ay] = [(a[0] - position[0]) * perLon, (a[1] - position[1]) * M_LAT];
    const [dx, dy] = [(b[0] - a[0]) * perLon, (b[1] - a[1]) * M_LAT];
    const f = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const away = Math.hypot(ax + dx * f, ay + dy * f);
    if (away < best) [best, found] = [away, at[i - 1]! + (at[i]! - at[i - 1]!) * f];
  }
  return found;
}

// --- The layer that paints the city over -------------------------------------

/** Everything drawn after this layer stands alone in the dark, when it's on. */
export class Darkness implements CustomLayerInterface {
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;
  on = false;

  constructor(readonly id: string) {}

  render(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (!this.on) return;
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }
}
