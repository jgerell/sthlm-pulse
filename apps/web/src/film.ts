// Film mode: the interface steps aside and the camera cuts between shots on its
// own, riding behind a train, circling a boat or gliding over the city.
import type { Map as MapLibreMap } from "maplibre-gl";
import type { PathPoint } from "./bridges";
import type { ColorKey } from "./palette";

type Point = [number, number];

/** A vehicle the camera can film. */
export interface Subject {
  /** Vehicles of the same group aren't filmed twice in a row. */
  group: string;
  colorKey: ColorKey;
  /** Where it is, or will be `ahead` seconds from now; null when it's gone. */
  position(ahead?: number): PathPoint | null;
  /** Fetches what the caption needs, giving a function for its text at any moment. */
  caption(): Promise<() => Caption>;
}

export interface Caption {
  badge: string;
  title: string;
  sub: string;
}

interface Shot {
  kind: "chase" | "orbit" | "glide";
  subject: Subject | null;
  /** Glides pan from one place to another. */
  path: [Point, Point] | null;
  lengthMs: number;
  zoom: number;
  bearing: number;
  /** Degrees per second; the direction alternates at random. */
  turn: number;
}

interface Host {
  map: MapLibreMap;
  /** Vehicles worth filming right now. */
  subjects(): Subject[];
  /** Called at each cut, with the vehicle in the new shot (or null for a view of the city). */
  onShot(subject: Subject | null): void;
  /** Darkens the picture for a cut, or brings it back. */
  setDark(dark: boolean): void;
  /** Reduced motion: the camera follows but doesn't turn. */
  still: boolean;
}

const FADE_MS = 700;
// The new place's map tiles get this long to load behind the dark.
const LOAD_MIN_MS = 500;
const LOAD_MAX_MS = 4000;
/**
 * How far a vehicle must get during its shot, and in its first seconds: one
 * standing at a stop makes a dull film.
 */
const MIN_RIDE_M = 110;
const MIN_START_M = 12;

/** Flights over the parts of the city that look best from above. */
const GLIDES: [Point, Point][] = [
  [[18.035, 59.324], [18.085, 59.326]], // Riddarfjärden to Skeppsholmen
  [[18.058, 59.342], [18.072, 59.314]], // Norrmalm to Södermalm
  [[18.115, 59.327], [18.06, 59.322]], // Djurgården to Gamla stan
  [[18.0, 59.312], [18.045, 59.33]], // Liljeholmen to Kungsholmen
];

const M_PER_DEG_LAT = 111_320;
const metersBetween = (a: PathPoint, b: PathPoint) =>
  Math.hypot((b[0] - a[0]) * M_PER_DEG_LAT * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * M_PER_DEG_LAT);

/** Compass direction from a to b, in degrees. */
function heading(a: PathPoint, b: PathPoint): number {
  const x = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180);
  return (Math.atan2(x, b[1] - a[1]) * 180) / Math.PI;
}

/** The shortest way round from one direction to another, -180 to 180. */
const angleBetween = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
const pick = <T>(items: T[]): T | undefined => items[Math.floor(Math.random() * items.length)];
const smooth = (f: number) => f * f * (3 - 2 * f);

export function createFilm({ map, subjects, onShot, setDark, still }: Host) {
  let shot: Shot | null = null;
  let phase: "load" | "run" | "out" = "load";
  let phaseAt = 0;
  let runAt = 0;
  let lastFrame = 0;
  let shots = 0;
  let lastGroup = "";

  function nextShot(): Shot {
    // Opens over the city, then returns there between every few vehicles.
    const moving = shots++ % 4 === 0 ? [] : subjects().filter((s) => {
      const [here, soon, later] = [s.position(), s.position(4), s.position(18)];
      return here && soon && later && metersBetween(here, soon) > MIN_START_M && metersBetween(here, later) > MIN_RIDE_M;
    });
    // Buses are everywhere, so they only star when nothing else is out.
    const all = [...new Set(moving.map((s) => s.group))];
    const rarer = all.filter((g) => g !== "bus");
    const groups = rarer.length ? rarer : all;
    const group = pick(groups.filter((g) => g !== lastGroup)) ?? groups[0];
    const subject = pick(moving.filter((s) => s.group === group)) ?? null;
    const turn = still ? 0 : Math.random() < 0.5 ? -1 : 1;
    if (!subject) {
      const path = GLIDES[Math.floor(shots / 4) % GLIDES.length]!;
      return { kind: "glide", subject: null, path, lengthMs: 16_000, zoom: 13.7, bearing: heading(...path) + turn * 25, turn: turn * 1.2 };
    }
    lastGroup = subject.group;
    const ahead = heading(subject.position()!, subject.position(4)!);
    return Math.random() < 0.6
      ? { kind: "chase", subject, path: null, lengthMs: 20_000, zoom: 16, bearing: ahead + turn * 22, turn }
      : { kind: "orbit", subject, path: null, lengthMs: 18_000, zoom: 15.2, bearing: ahead + turn * 70, turn: turn * 3 };
  }

  /** Moves the camera to where the shot has it now; false when its vehicle is gone. */
  function aim(s: Shot, dt: number, progress: number): boolean {
    const here = s.subject ? s.subject.position() : null;
    if (s.subject && !here) return false;
    if (s.kind === "chase") {
      // Eases round behind the vehicle through the bends, a little to one side.
      const soon = s.subject!.position(4);
      if (!still && soon && metersBetween(here!, soon) > 8) {
        s.bearing += angleBetween(s.bearing, heading(here!, soon) + s.turn * 16) * Math.min(1, dt * 0.5);
      }
    } else {
      s.bearing += s.turn * dt;
    }
    const along = smooth(Math.min(1, progress));
    const center: Point = here ? [here[0], here[1]] : [
      s.path![0][0] + (s.path![1][0] - s.path![0][0]) * along,
      s.path![0][1] + (s.path![1][1] - s.path![0][1]) * along,
    ];
    map.jumpTo({
      center,
      zoom: s.zoom + (still ? 0 : 0.35 * along),
      pitch: s.kind === "orbit" ? 54 : 60,
      bearing: s.bearing,
      // The vehicle rides low in the picture, with the way ahead above it.
      padding: { top: s.kind === "chase" ? map.getContainer().clientHeight * 0.28 : 0, bottom: 0, left: 0, right: 0 },
    });
    return true;
  }

  function cut(now: number): void {
    shot = nextShot();
    phase = "load";
    phaseAt = now;
    onShot(shot.subject);
  }

  return {
    get running() {
      return shot !== null;
    },
    start(now: number): void {
      shots = 0;
      lastFrame = now;
      setDark(true);
      shot = nextShot();
      phase = "out";
      phaseAt = now;
      // The first cut waits for the dark; until then the view stays put.
      shot.lengthMs = 0;
      shots = 0;
    },
    stop(): void {
      shot = null;
      setDark(false);
    },
    /** Called every frame while running. */
    frame(now: number): void {
      if (!shot) return;
      const dt = Math.min((now - lastFrame) / 1000, 0.1);
      lastFrame = now;
      if (phase === "out" && now - phaseAt >= FADE_MS) return cut(now);
      // Opening fade: nothing to film yet.
      if (shot.lengthMs === 0) return;
      const present = aim(shot, dt, phase === "load" ? 0 : (now - runAt) / shot.lengthMs);
      const waited = now - phaseAt;
      if (phase === "load" && ((waited > LOAD_MIN_MS && map.areTilesLoaded()) || waited > LOAD_MAX_MS)) {
        phase = "run";
        runAt = now;
        setDark(false);
      } else if (phase === "run" && (!present || now - runAt > shot.lengthMs - FADE_MS)) {
        phase = "out";
        phaseAt = now;
        setDark(true);
      }
    },
  };
}
