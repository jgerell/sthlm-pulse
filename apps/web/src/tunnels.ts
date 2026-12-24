// Where the railways run in tunnels, from OpenStreetMap, and how high above the
// sea the tracks lie there. The heights follow the stations' own (Swedish
// Wikipedia gives most platforms' height or depth) and the ground at the mouths,
// with no steeper slopes in between than trains can climb.
import type { Mode } from "./api";
import type { PathPoint } from "./bridges";

type Railway = "metro" | "local" | "city" | "rail";
type Point = [number, number];
type Deep = [number, number, number];

/** The tunnels each kind of train uses: only commuter trains run through Citybanan. */
const USED_BY: Partial<Record<Mode | "regional", Railway[]>> = {
  metro: ["metro"],
  tram: ["local"],
  rail: ["rail", "city"],
  regional: ["rail"],
};

/**
 * On a path, a point in a tunnel has its height minus this: lines and dots, which
 * lie on the ground or a bridge above it, then stay on the ground.
 */
export const DEEP = 1000;
export const isDeep = (point: Readonly<PathPoint>): boolean => point.length === 3 && point[2] < -DEEP / 2;

/**
 * Slussen's bus terminal is inside the rock, north of Katarinavägen, which goes up
 * slantwise past it. Buses go into the rock and come out of it at these longitudes.
 */
const TERMINAL = { west: 18.0732, east: 18.0763, south: 59.3189, slant: 0.102, north: 59.31965, mouthIn: 18.08053, mouthOut: 18.07902 };
/** The ground outside its mouths. */
export const TERMINAL_FLOOR = 3.3;
/** The way in and the way out, from the mouth to a place well inside the rock. */
export const TERMINAL_WAYS: [mouth: Point, inside: Point][] = [
  [[TERMINAL.mouthIn, 59.318336], [18.078932, 59.318534]],
  [[TERMINAL.mouthOut, 59.318722], [18.077787, 59.318929]],
];
/** How high above the sea the buses are in there. */
export const TERMINAL_UP = 4;
export const inTerminal = ([lon, lat]: readonly number[]): boolean =>
  lon! > TERMINAL.west && lon! < TERMINAL.east && lat! < TERMINAL.north && lat! > TERMINAL.south + (TERMINAL.east - lon!) * TERMINAL.slant;
/** Where a line that starts or ends in the terminal goes through the rock's side. */
export const terminalMouth = (starts: boolean): number => (starts ? TERMINAL.mouthOut : TERMINAL.mouthIn);

const M_LAT = 111_320;
const M_LON = 56_800;
/** The timetable's tracks can lie this far beside the real ones, in meters. */
const SNAP_M = 45;

// Tunnels are kept as cells of about 17 m on a grid, for quick lookups.
const CELL_LON = 0.0003;
const CELL_LAT = 0.00015;
// Their tracks in cells of about 45 m.
const WIDE_LON = 0.0008;
const WIDE_LAT = 0.0004;
const cell = (column: number, row: number) => column * 1e6 + row;

const cells = new Map<Railway, Set<number>>();
const tracks = new Map<Railway, Map<number, [Deep, Deep][]>>();

export async function loadTunnels(): Promise<void> {
  if (cells.size > 0) return;
  const { default: tunnels } = await import("./data/tunnels.json");
  for (const [railway, lines] of Object.entries(tunnels) as [Railway, number[][]][]) {
    const set = new Set<number>();
    const near = new Map<number, [Deep, Deep][]>();
    for (const line of lines) {
      for (let i = 3; i < line.length; i += 3) {
        const [a, b] = [line.slice(i - 3, i) as Deep, line.slice(i, i + 3) as Deep];
        const [x, y] = [a[0] / CELL_LON, a[1] / CELL_LAT];
        const [dx, dy] = [b[0] / CELL_LON - x, b[1] / CELL_LAT - y];
        const steps = Math.ceil(Math.hypot(dx, dy) * 2) || 1;
        for (let step = 0; step <= steps; step++) {
          const [column, row] = [Math.floor(x + (dx * step) / steps), Math.floor(y + (dy * step) / steps)];
          // The timetable's tracks can be some meters off, so the neighbors count too.
          for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) set.add(cell(column + i, row + j));
        }
        for (let c = Math.floor(Math.min(a[0], b[0]) / WIDE_LON) - 1; c <= Math.max(a[0], b[0]) / WIDE_LON + 1; c++) {
          for (let r = Math.floor(Math.min(a[1], b[1]) / WIDE_LAT) - 1; r <= Math.max(a[1], b[1]) / WIDE_LAT + 1; r++) {
            const there = near.get(cell(c, r));
            if (there) there.push([a, b]);
            else near.set(cell(c, r), [[a, b]]);
          }
        }
      }
    }
    tracks.set(railway, near);
    cells.set(railway, set);
  }
}

/** Whether a vehicle of a kind is in a tunnel there. False until the tunnels have loaded. */
export function isUnderground(kind: Mode | "regional", [lon, lat]: Readonly<PathPoint>): boolean {
  const at = cell(Math.floor(lon / CELL_LON), Math.floor(lat / CELL_LAT));
  return USED_BY[kind]?.some((railway) => cells.get(railway)?.has(at)) ?? false;
}

/**
 * The track in a tunnel that a line heading some way (in meters) follows at a
 * point, with its height above the sea. Lines cross at different depths, so a
 * track near the height it had before comes first.
 */
export function trackInTunnel([lon, lat]: Point, kind: Mode, heading: Point, before?: number): Deep | null {
  const at = cell(Math.floor(lon / WIDE_LON), Math.floor(lat / WIDE_LAT));
  let best: { cost: number; point: Deep } | null = null;
  for (const railway of USED_BY[kind] ?? []) {
    for (const [a, b] of tracks.get(railway)?.get(at) ?? []) {
      const [dx, dy] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
      const length = Math.hypot(dx, dy);
      if (!length || Math.abs(heading[0] * dx + heading[1] * dy) < 0.8 * length * Math.hypot(...heading)) continue;
      const [px, py] = [(lon - a[0]) * M_LON, (lat - a[1]) * M_LAT];
      const along = (px * dx + py * dy) / length ** 2;
      if (along * length < -3 || (along - 1) * length > 3) continue;
      const f = Math.min(1, Math.max(0, along));
      const away = Math.hypot(px - dx * f, py - dy * f);
      if (away > SNAP_M) continue;
      const point: Deep = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      const cost = away + (before === undefined ? 0 : Math.min(60, Math.abs(point[2] - before) * 5));
      if (!best || cost < best.cost) best = { cost, point };
    }
  }
  return best?.point ?? null;
}
