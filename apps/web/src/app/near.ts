// What's around the view: far more is on the map than a phone can draw in every picture.
import type { PathPoint } from "../bridges";
import { around } from "./carModels";
import type { Line } from "./state";

const M_LAT = 111_320;
const M_LON = 56_800;
const FARTHEST_M = 60_000;
/** The box reaches this many times as far as the view, so it's seldom made anew. */
const ROOM = 1.5;
const LEAST_M = 2000;

interface Box { west: number; south: number; east: number; north: number; half: number; version: number }
let box: Box = { west: 0, south: 0, east: 0, north: 0, half: 0, version: 0 };

/** A box around the view, the same one until the view gets out of it or is far smaller. */
export function nearBox(zoom: number): Box {
  const { here: [lon, lat], reach } = around(zoom, FARTHEST_M);
  const [x, y] = [reach / M_LON, reach / M_LAT];
  const inside = lon - x >= box.west && lon + x <= box.east && lat - y >= box.south && lat + y <= box.north;
  const half = Math.max(LEAST_M, reach * ROOM);
  if (inside && box.half < half * 2) return box;
  const [w, h] = [half / M_LON, half / M_LAT];
  return (box = { west: lon - w, east: lon + w, south: lat - h, north: lat + h, half, version: box.version + 1 });
}

/** The stretches of a line that pass through a box, or the line itself when it's all inside. */
function cut(path: PathPoint[], { west, south, east, north }: Box): PathPoint[][] {
  const out: PathPoint[][] = [];
  let from = -1;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const passes = !(a[0] < west && b[0] < west) && !(a[0] > east && b[0] > east) && !(a[1] < south && b[1] < south) && !(a[1] > north && b[1] > north);
    if (passes && from < 0) from = i - 1;
    if (passes || from < 0) continue;
    out.push(path.slice(from, i));
    from = -1;
  }
  if (from === 0) return [path];
  if (from > 0) out.push(path.slice(from));
  return out;
}

/** The parts of a list in the box: the same list as long as nothing has changed, or deck.gl loads it anew. */
function nearPart<T>(pick: (item: T, box: Box) => T[]): (items: T[], box: Box) => T[] {
  let [of, version, part]: [T[] | null, number, T[]] = [null, 0, []];
  return (items, there) => {
    if (items !== of || version !== there.version) [of, version, part] = [items, there.version, items.flatMap((item) => pick(item, there))];
    return part;
  };
}
export const nearLines = nearPart<Line>((line, there) => cut(line.path, there).map((path) => ({ ...line, path })));
export const nearRails = nearPart<PathPoint[]>(cut);
const spots = () => nearPart<{ position: [number, number] }>((spot, { west, south, east, north }) =>
  (spot.position[0] > west && spot.position[0] < east && spot.position[1] > south && spot.position[1] < north ? [spot] : []));
export const nearStations = spots() as <T extends { position: [number, number] }>(items: T[], box: Box) => T[];
export const nearLabels = spots() as <T extends { position: [number, number] }>(items: T[], box: Box) => T[];
