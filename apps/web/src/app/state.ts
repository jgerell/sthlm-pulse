// What the site knows and shows, the choices saved in the browser, and the map itself.
import { Map as MapboxMap } from "mapbox-gl/esm";
import type { Alert, Delays, Mode, Network, StationDetails, TripDetails } from "../api";
import { createBoarding } from "../boarding";
import type { PathPoint } from "../bridges";
import type { Light } from "../daylight";
import type { FerryTrip } from "../ferries";
import { type ColorKey, MODE_ORDER, MODES, type Theme, THEME_ORDER, type ThemeChoice } from "../palette";
import type { Moment } from "../replay";
import type { AnimatedTrip } from "../trips";

const THEME_STORAGE_KEY = "sthlm-pulse:theme";
// Bump the version when the defaults change, so earlier saved choices don't hide them.
const LINES_STORAGE_KEY = "sthlm-pulse:lines:v2";
export const SIDEBAR_STORAGE_KEY = "sthlm-pulse:sidebar";
export const STATIONS_STORAGE_KEY = "sthlm-pulse:stations";
export const PLAYER_STORAGE_KEY = "sthlm-pulse:player";
export const WARNINGS_STORAGE_KEY = "sthlm-pulse:warnings";
export const GROUND_STORAGE_KEY = "sthlm-pulse:ground";
const OTHER_LINES_STORAGE_KEY = "sthlm-pulse:other-lines";
export const HINT_STORAGE_KEY = "sthlm-pulse:hint";

/** Where the map opens, and where "Återställ kartvyn" returns to. */
export const START_VIEW = {
  center: [18.0686, 59.3293] as [number, number],
  zoom: window.innerWidth < 640 ? 10.4 : 11.5,
  pitch: 40,
  bearing: -12,
};
export const STATION_VIEW_ZOOM = 14.5;
export const MAX_PITCH = 60;

// Must match the breakpoint in style.css.
export const smallScreen = window.matchMedia("(max-width: 640px)");

export interface Line {
  path: PathPoint[];
  /** The same from far off, where its small bends are less than a pixel. */
  farPath: PathPoint[];
  colorKey: ColorKey;
  mode: Mode;
}

export interface Dot {
  id: number;
  position: PathPoint;
  colorKey: ColorKey;
  mode: Mode;
}

export const state = {
  network: null as Network | null,
  lines: [] as Line[],
  trips: new Map<number, AnimatedTrip>(),
  visibleTrips: [] as AnimatedTrip[],
  enabled: new Set<Mode>(MODE_ORDER),
  /** Modes whose route lines are drawn (set in the settings panel). */
  lineModes: loadLineModes(),
  themeChoice: loadThemeChoice(),
  /** The city's light and the interface's colors, both from the choice (`applyTheme`). */
  light: "night" as Light,
  theme: "dark" as Theme,
  /** Following the real clock. False after picking a time or fast-forwarding. */
  live: true,
  speed: 1,
  /** Time stands still; play resumes at the same speed. */
  paused: false,
  simTime: 0,
  /** When live: simTime = liveOffset + performance.now() / 1000. */
  liveOffset: 0,
  loadedUntil: null as number | null,
  fetching: false,
  /** After a failed fetch, wait until this time (performance.now) before retrying. */
  retryAt: 0,
  retryDelayMs: 1000,
  /** Bumped on every time jump so responses for an old window are dropped. */
  epoch: 0,
  scrubbing: false,
  /** Clicked vehicle; details arrive from the server shortly after. */
  selected: null as { id: number; details: TripDetails | null; failed?: boolean } | null,
  /** Camera follows the selected vehicle. */
  following: false,
  /** Realtime: seconds late per trip id, and canceled trips. Empty without realtime. */
  delays: new Map<number, number>(),
  canceled: new Set<number>(),
  /** Vehicles running late are ringed on the map (from "I tid just nu"). */
  showLate: false,
  /** Latest delays response, for the realtime figures in "Idag i siffror". */
  realtime: null as Delays | null,
  /** Active disruptions, acute first. */
  alerts: [] as Alert[],
  /** Bumped when alerts change, so the warning icons are rebuilt. */
  alertsVersion: 0,
  /** Alert descriptions opened in the info card, by header. */
  expandedAlerts: new Set<string>(),
  /** Station markers and names on the map. */
  showStations: loadFlag(STATIONS_STORAGE_KEY),
  /** Warning icons at stations with disruptions. */
  showWarnings: loadFlag(WARNINGS_STORAGE_KEY),
  /** Hills in 3D, and shaded slopes. */
  showGround: loadFlag(GROUND_STORAGE_KEY),
  /** Clicked station; only one of selected, station, liveSelected, ferrySelected and about is set at a time. */
  station: null as { id: number; details: StationDetails | null; failed?: boolean } | null,
  /** The card shows what the site is. */
  about: false,
  /** The card's disruptions are opened. */
  alertsOpen: false,
  /** Regional and long-distance trains (GPS, live mode only) switched on. */
  showRegional: true,
  /** Large ships (AIS, live mode only). */
  showShips: true,
  /** Clicked GPS vehicle, by its live id. */
  liveSelected: null as string | null,
  /** Trafikverket's road ferries for the day, and their routes. */
  ferries: [] as FerryTrip[],
  /** Pairs buses with the ferries they cross on; null until the ferries have loaded. */
  board: null as ReturnType<typeof createBoarding> | null,
  ferryRoutes: [] as [number, number][][],
  showFerries: true,
  /** Route lines under "Övrig trafik": the railways regional trains use, and the ferry routes. */
  otherLines: loadOtherLines(),
  /** Main railway lines in the region, loaded the first time they're shown. */
  railLines: [] as PathPoint[][],
  /** Clicked ferry crossing, by its id. */
  ferrySelected: null as number | null,
  /** The day replay's coming captions while it plays. */
  replay: null as Moment[] | null,
};

export let map: MapboxMap | null = null;
export function setMap(made: MapboxMap): void {
  map = made;
}

function loadThemeChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_ORDER.find((t) => t === saved) ?? "clock";
  } catch {
    return "clock";
  }
}

function loadLineModes(): Set<Mode> {
  const defaults = MODE_ORDER.filter((m) => MODES[m].linesByDefault);
  try {
    const saved = JSON.parse(localStorage.getItem(LINES_STORAGE_KEY) ?? "null");
    if (Array.isArray(saved)) return new Set(MODE_ORDER.filter((m) => saved.includes(m)));
  } catch {
    // Fall through to defaults.
  }
  return new Set(defaults);
}

/** On/off map options, on unless switched off. */
function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

export function saveFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? "on" : "off");
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

function loadOtherLines(): { regional: boolean; ferries: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(OTHER_LINES_STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") return { regional: saved.regional !== false, ferries: saved.ferries !== false };
  } catch {
    // Fall through to defaults.
  }
  return { regional: true, ferries: true };
}

export function saveOtherLines(): void {
  try {
    localStorage.setItem(OTHER_LINES_STORAGE_KEY, JSON.stringify(state.otherLines));
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

export function saveLineModes(): void {
  try {
    localStorage.setItem(LINES_STORAGE_KEY, JSON.stringify([...state.lineModes]));
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage can be unavailable (private mode); the theme just won't persist.
  }
}
