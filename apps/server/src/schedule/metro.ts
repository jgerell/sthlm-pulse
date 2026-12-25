// The metro and the commuter trains on their real tracks. SL's lines wander some meters
// beside them and cross each other, and the commuter trains' take a short cut over the
// houses at Tomteboda. metro.json and rail.json have each line's track in both directions
// with where the trains stop, in the middle of the platforms (see scripts/metro.py and rail.py).
import { readFile } from "node:fs/promises";

const M_LAT = 111_320;
const M_LON = 56_800;

interface Track {
  line: string;
  coords: number[];
  stops: Map<string, number>;
  /** Meters along the track at each point. */
  along: number[];
}

export interface Stop {
  /** SL's meters along the line. */
  dist: number;
  name: string;
}

/** A line's track from its first stop to its last, with SL's distances; null when it isn't known. */
export type LayTrack = (line: string, stops: Stop[]) => { coords: number[]; dist: number[] } | null;

export async function loadTracks(file: "metro.json" | "rail.json"): Promise<LayTrack> {
  const rows = JSON.parse(await readFile(new URL(`./${file}`, import.meta.url), "utf8")) as
    { line: string; coords: number[]; stops: [string, number][] }[];
  const tracks = rows.map(({ line, coords, stops }): Track => {
    const along = [0];
    for (let i = 2; i < coords.length; i += 2) {
      along.push(along[along.length - 1]! + Math.hypot((coords[i]! - coords[i - 2]!) * M_LON, (coords[i + 1]! - coords[i - 1]!) * M_LAT));
    }
    return { line, coords, stops: new Map(stops), along };
  });

  /** How many of the stops from the first on a track passes, in order. */
  const passes = ({ stops: known }: Track, stops: Stop[]): number => {
    let count = 0;
    let at = -1;
    for (const { name } of stops) {
      const next = known.get(name) ?? -1;
      if (next <= at) break;
      at = next;
      count++;
    }
    return count;
  };

  return (line, called) => {
    // Trains are said to pass Kymlinge, which never opened.
    const stops = called.filter(({ name }) => tracks.some((t) => t.stops.has(name)));
    if (stops.length < 2) return null;
    const out = { coords: [] as number[], dist: [] as number[] };
    // Some trains change from one line's track to another's, so there can be several stretches.
    for (let first = 0; first < stops.length - 1;) {
      const left = stops.slice(first);
      const best = tracks
        .map((track) => ({ track, count: passes(track, left), own: track.line === line ? 1 : 0 }))
        .reduce((a, b) => (b.count > a.count || (b.count === a.count && b.own > a.own) ? b : a));
      if (best.count < 2) return null;
      const laid = follow(best.track, left.slice(0, best.count));
      out.coords.push(...laid.coords.slice(first ? 2 : 0));
      out.dist.push(...laid.dist.slice(first ? 1 : 0));
      first += best.count - 1;
    }
    return out;
  };
}

/** A stretch of a track from one stop to another. */
function follow({ coords, along, stops: known }: Track, stops: Stop[]): { coords: number[]; dist: number[] } {
  const out = { coords: [] as number[], dist: [] as number[] };
  const at = stops.map(({ name }) => known.get(name)!);
  let i = 0;
  stops.forEach(({ dist }, k) => {
    // The track's points since the last stop, by their share of the way.
    while (i < along.length && along[i]! < at[k]! - 0.5) {
      if (k > 0 && along[i]! > at[k - 1]! + 0.5) {
        const share = (along[i]! - at[k - 1]!) / (at[k]! - at[k - 1]!);
        out.coords.push(coords[i * 2]!, coords[i * 2 + 1]!);
        out.dist.push(stops[k - 1]!.dist + (dist - stops[k - 1]!.dist) * share);
      }
      i++;
    }
    const next = Math.min(Math.max(1, i), along.length - 1);
    const share = Math.min(1, Math.max(0, (at[k]! - along[next - 1]!) / (along[next]! - along[next - 1]!)));
    for (const axis of [0, 1]) {
      const [a, b] = [coords[(next - 1) * 2 + axis]!, coords[next * 2 + axis]!];
      out.coords.push(a + (b - a) * share);
    }
    out.dist.push(dist);
  });
  return out;
}
