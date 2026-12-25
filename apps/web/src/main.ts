import "mapbox-gl/dist/mapbox-gl.css";
import "./style.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { TripsLayer } from "@deck.gl/geo-layers";
import { AttributionControl, LngLat, Map as MapboxMap, setAccessToken, setWorkerCount, type SourceSpecification } from "mapbox-gl/esm";
import { basemapConfig, buildCity, clearStations, clearTrack, HOUSES_LAYER, raiseHouses, setCityLight, showFlatBridges, showLandmarks, STYLE } from "./city";
import { bridgeLayers, layOnBridges, loadBridges, onDeck, surfaceAt, trackBeds, underBridges, type PathPoint } from "./bridges";
import { densify, GROUND_CHANNEL, GROUND_PROVIDER, GROUND_TILE_SIZE, groundLift, groundScale, hasGround, holdGround, layStreets, updateGround, warmGround } from "./ground";
import { loadQuays, quayLayers, underTerminal } from "./quays";
import { loadRocks, rockLayers } from "./rocks";
import { treeLayers, TREES_FROM_ZOOM } from "./trees";
import { isDeep, isUnderground, loadTunnels } from "./tunnels";
import { matchingView } from "./mapView";
import { trackLayers } from "./tracks";
import { loadStations, openTracks, stationCut, stationLayers } from "./stations";
import { BUS_STOPS_FROM_ZOOM, busStopLayers, setBusStops, type BusStop } from "./busStops";
import { createTunnel, Darkness, depthAt, type Outside, type TunnelPiece } from "./underground";
import {
  fetchAlerts,
  fetchDelays,
  fetchFerries,
  fetchLive,
  fetchNetwork,
  fetchStation,
  fetchTripDetails,
  fetchTrips,
  MODE_BITS,
  type Alert,
  type Delays,
  type Mode,
  type Network,
  type StationDetails,
  type TripDetails,
} from "./api";
import { delayBadge, escapeHtml, formatClock, formatHm } from "./format";
import {
  badgeStyle,
  color,
  colorKey,
  MODE_ORDER,
  MODES,
  THEME_BY_LIGHT,
  THEME_LABELS,
  THEME_ORDER,
  THEMES,
  type ColorKey,
  type Theme,
  type ThemeChoice,
} from "./palette";
import { lightAt, type Light } from "./daylight";
import { ABOUT_HTML, CARD_ERROR, cardHeader, followButton } from "./card";
import { cardAlertsHtml, statsHtml, warningTooltipHtml, type StatTarget } from "./info";
import { morph } from "./morph";
import { dayMoments, REPLAY_END, REPLAY_SPEED, REPLAY_START, type Moment } from "./replay";
import { getModel, type ModelKey } from "./models";
import { buildFor, BUILDS, createRideCamera, DECK_M, isAlong, placeCars, shipBuild, speedAt, stretchOf, trainBuild, trainLength, type Build, type PlacedCar } from "./ride";
import { buildIndex, setupSearch, type SearchHit } from "./search";
import { preload, startPreloading } from "./preload";
import { createQuality, limitPixels } from "./quality";
import { createFilm, type Subject } from "./film";
import { ferryAt, actualTime, createBoarding, timetableTime } from "./boarding";
import { ferryCardHtml, type FerryTrip } from "./ferries";
import { advanceTracks, liveCardHtml, liveTime, tracks, updateTracks, type LiveTrack } from "./live";
import { PICTOGRAMS, REGIONAL_PICTOGRAM, ROAD_FERRY_PICTOGRAM, SHIP_PICTOGRAM } from "./pictograms";
import { STATION_ICON as STATION_BADGE, stationCardHtml, upcomingTrips, type Realtime } from "./stationCard";
import { applyDelay, buildAnimatedTrip, layShape, onGround, partOf, positionAt, shapePath, thin, type AnimatedTrip, type Travel } from "./trips";

const CHUNK_S = 3600;
const MIN_LOOKAHEAD_S = 20 * 60;

const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>`;
const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5a.8.8 0 0 0-1.2.7Z" /></svg>`;
// Delays are cheap to fetch from our server, which itself polls SL every 2 min.
const DELAYS_POLL_MS = 60_000;
// Load trips that ended this long ago by the timetable, in case they're running late.
const DELAY_LOOKBACK_S = 90 * 60;
// Our server refreshes alerts from SL every 15 min at most.
const ALERTS_POLL_MS = 5 * 60_000;
// The server asks Trafikverket at most every 10 s, so asking it more often gains nothing.
const LIVE_POLL_MS = 10_000;
const FERRIES_POLL_MS = 30 * 60_000;
const THEME_STORAGE_KEY = "sthlm-pulse:theme";
// Bump the version when the defaults change, so earlier saved choices don't hide them.
const LINES_STORAGE_KEY = "sthlm-pulse:lines:v2";
const SIDEBAR_STORAGE_KEY = "sthlm-pulse:sidebar";
const STATIONS_STORAGE_KEY = "sthlm-pulse:stations";
const PLAYER_STORAGE_KEY = "sthlm-pulse:player";
const WARNINGS_STORAGE_KEY = "sthlm-pulse:warnings";
const GROUND_STORAGE_KEY = "sthlm-pulse:ground";
const OTHER_LINES_STORAGE_KEY = "sthlm-pulse:other-lines";
const HINT_STORAGE_KEY = "sthlm-pulse:hint";

/** Where the map opens, and where "Återställ kartvyn" returns to. */
const START_VIEW = {
  center: [18.0686, 59.3293] as [number, number],
  zoom: window.innerWidth < 640 ? 10.4 : 11.5,
  pitch: 40,
  bearing: -12,
};
const STATION_VIEW_ZOOM = 14.5;
const MAX_PITCH = 60;

// Must match the breakpoint in style.css.
const smallScreen = window.matchMedia("(max-width: 640px)");

// Nor written, or the houses would no longer hide the vehicles behind them.
const NO_DEPTH = { depthCompare: "always", depthWriteEnabled: false, cullMode: "none" } as const;
/** Mapbox may leave the back of things undrawn. */
const BOTH_SIDES = { cullMode: "none" } as const;

interface Line {
  path: PathPoint[];
  /** The same from far off, where its small bends are less than a pixel. */
  farPath: PathPoint[];
  colorKey: ColorKey;
  mode: Mode;
}

interface Dot {
  id: number;
  position: PathPoint;
  colorKey: ColorKey;
  mode: Mode;
}

interface StationDot {
  id: number;
  position: [number, number];
  name: string;
  modes: number;
  /** Served by anything other than buses. */
  major: boolean;
}

// Stations appear once you've zoomed in, so the overview stays clean: rail,
// metro, tram and ferry first, then bus stops, which are far more numerous.
const STATION_ZOOM = 13;
const BUS_STOP_ZOOM = 14;
const LABEL_ZOOM = 13;
/** From here on the lines have all their bends. */
const NEAR_LINES_ZOOM = 13;
const BUS_LABEL_ZOOM = 16;

const state = {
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

let map: MapboxMap | null = null;

// --- Theme -----------------------------------------------------------------

function loadThemeChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_ORDER.find((t) => t === saved) ?? "clock";
  } catch {
    return "clock";
  }
}

/** The light the map should have now: the chosen theme's, or the sun's at the time shown. */
function wantedLight(): Light {
  if (state.themeChoice !== "clock") return state.themeChoice === "light" ? "day" : "night";
  // Before the clock has started it's the time it will start at.
  const { seconds } = stockholmNow();
  const ahead = state.epoch > 0
    ? state.simTime - realServiceTime(state.network!.serviceDate)
    : (sharedTime() ?? seconds) - seconds;
  return lightAt(Date.now() + ahead * 1000);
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

function saveFlag(key: string, on: boolean): void {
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

function saveOtherLines(): void {
  try {
    localStorage.setItem(OTHER_LINES_STORAGE_KEY, JSON.stringify(state.otherLines));
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

/**
 * The main railway lines regional and long-distance trains run on, from
 * OpenStreetMap (© OpenStreetMap contributors, ODbL), simplified. Lines only
 * SL uses are left out, since SL's own lines are drawn already.
 */
async function loadRailLines(): Promise<void> {
  if (state.railLines.length) return;
  const [{ default: flat }] = await Promise.all([import("./data/regional-rail.json"), loadBridges()]);
  state.railLines = (flat as number[][]).map((line) => {
    const path: [number, number][] = [];
    for (let i = 0; i < line.length; i += 2) path.push([line[i]!, line[i + 1]!]);
    return densify(path).flatMap((b, i, all): PathPoint[] => (i ? layOnBridges(all[i - 1]!, b, "regional").map(({ point }) => point) : [b]));
  });
}

function saveLineModes(): void {
  try {
    localStorage.setItem(LINES_STORAGE_KEY, JSON.stringify([...state.lineModes]));
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

function saveTheme(choice: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage can be unavailable (private mode); the theme just won't persist.
  }
}

const GROUND_SOURCE = "ground";
/** The houses wait this long for the ground's heights before they're built on flat ground. */
const GROUND_WAIT_MS = 15_000;
let groundWanted = 0;

/** Raises the map as it's zoomed in. Called every frame. */
function raiseGround(map: MapboxMap): void {
  const before = groundScale();
  updateGround(map, state.showGround);
  const scale = groundScale();
  groundWanted ||= performance.now();
  const raised = state.showGround && (hasGround() || performance.now() - groundWanted < GROUND_WAIT_MS);
  raiseHouses(map, raised, scale);
  showLandmarks(map);
  // Takes most of a second, and Mapbox loads its tiles again: as soon as the map is shown, while
  // it's still far out, and not once the ground is there.
  if (revealed) showFlatBridges(map, !raised);
  if (scale === before) return;
  // Null rather than undefined, or Mapbox's own hills come back.
  if (scale === 0) return void map.setTerrain(null);
  if (!map.getSource(GROUND_SOURCE)) {
    holdGround(map, GROUND_SOURCE);
    map.addSource(GROUND_SOURCE, {
      type: "raster-dem",
      provider: GROUND_PROVIDER,
      url: `ground://${GROUND_CHANNEL}`,
      tileSize: GROUND_TILE_SIZE,
      encoding: "terrarium",
    } as SourceSpecification);
  }
  map.setTerrain({ source: GROUND_SOURCE, exaggeration: scale });
}

/** Bridges stand up from this zoom level. */
const BRIDGES_FROM_ZOOM = 13;
/** The rock is in facets from this one: from further out they are only dark spots. */
const ROCKS_FROM_ZOOM = 15;

/** Topmost on the map: what's between these two layers is all there is to see in a tunnel. */
function addDarkness(map: MapboxMap): void {
  map.addLayer(darkness);
  map.addLayer(new Darkness(TUNNEL_TOP));
}
const TUNNEL_TOP = "tunnel-top";
const darkness = new Darkness("tunnel-darkness");

function applyTheme(map: MapboxMap | null): void {
  state.light = wantedLight();
  state.theme = THEME_BY_LIGHT[state.light];
  document.documentElement.dataset.theme = state.theme;
  for (const b of els.themeButtons) {
    const active = b.dataset.themeOption === state.themeChoice;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  paintSwatches();
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content =
    getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();

  if (map) setCityLight(map, state.light);
  if (ride) ride.tunnel = ride.dig();
}

/** How long the light before stays over the map while the new one is painted, at least and at most. */
const LIGHT_WAIT_MS = [500, 1500] as const;
let changingLight = false;

/** Changes the theme with the city's light fading over to the next. */
function changeLight(map: MapboxMap | null): void {
  if (!map || wantedLight() === state.light) return applyTheme(map);
  if (changingLight) return;
  changingLight = true;
  const { lightLast } = els;
  keepNextPicture(map, lightLast, () => {
    document.documentElement.dataset.changing = "";
    applyTheme(map);
    const from = performance.now();
    const fadeOnceDone = () => {
      const waited = performance.now() - from;
      if (waited < LIGHT_WAIT_MS[0] || (waited < LIGHT_WAIT_MS[1] && !map.areTilesLoaded())) return void requestAnimationFrame(fadeOnceDone);
      delete lightLast.dataset.on;
      delete document.documentElement.dataset.changing;
      changingLight = false;
    };
    fadeOnceDone();
  });
}

// --- Time ------------------------------------------------------------------

const stockholmFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Stockholm",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hourCycle: "h23",
});

/** Days since 1970 for a YYYYMMDD service date. */
function dayNumber(serviceDate: string): number {
  return Math.round(Date.UTC(
    Number(serviceDate.slice(0, 4)),
    Number(serviceDate.slice(4, 6)) - 1,
    Number(serviceDate.slice(6, 8)),
  ) / 86_400_000);
}

/** Today's date in Stockholm and the seconds since midnight there. */
function stockholmNow(): { date: string; seconds: number } {
  const now = new Date();
  const p = Object.fromEntries(stockholmFormat.formatToParts(now).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}${p.month}${p.day}`,
    seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) + now.getMilliseconds() / 1000,
  };
}

/** Real Stockholm time as seconds since midnight of the network's service date. */
function realServiceTime(serviceDate: string): number {
  const { date, seconds } = stockholmNow();
  return (dayNumber(date) - dayNumber(serviceDate)) * 86_400 + seconds;
}

/** The time of day in a shared link. */
function sharedTime(): number | null {
  const time = /^(\d\d):(\d\d)$/.exec(hashValue("tid") ?? "");
  return time && (Number(time[1]) % 24) * 3600 + (Number(time[2]) % 60) * 60;
}

function goLive(): void {
  if (!state.network) return;
  state.replay = null;
  state.live = true;
  state.speed = 1;
  state.paused = false;
  state.liveOffset = realServiceTime(state.network.serviceDate) - performance.now() / 1000;
  state.simTime = state.liveOffset + performance.now() / 1000;
  resetTrips();
  updateControls();
  setHash("tid", null);
  void refreshLive();
}

/** Leaves live mode, saying what disappears with it rather than letting it vanish. */
function leaveLive(): void {
  hideLate();
  if (state.live && liveShown().length) setNote("Regionaltåg och fartyg syns bara live.", { ms: 5000 });
  state.live = false;
}

/** Plays the day from early morning to midnight, then returns to now. */
function startReplay(): void {
  if (!state.network) return;
  dismissHint();
  hideLate();
  void selectTrip(null);
  state.live = false;
  state.paused = false;
  state.speed = REPLAY_SPEED;
  state.simTime = REPLAY_START;
  state.replay = dayMoments(state.network);
  resetTrips();
  updateControls();
}

const CAPTION_MS = 5000;

/** Called every frame of the replay: shows the captions as their time comes. */
function advanceReplay(): void {
  if (!state.replay) return;
  while (state.replay[0] && state.replay[0].time <= state.simTime) setNote(state.replay.shift()!.text, { ms: CAPTION_MS });
  if (state.simTime < REPLAY_END) return;
  goLive();
  setNote("Det var dygnet. Nu är kartan live igen.", { ms: 6000 });
}

/** Stops the captions but stays where the clock is. */
function endReplay(): void {
  if (!state.replay) return;
  state.replay = null;
  setNote(null);
}

/** Jumps to a time of day (seconds since midnight) and leaves live mode. */
function jumpTo(t: number): void {
  leaveLive();
  if (state.replay) {
    endReplay();
    state.speed = 1;
  }
  setHash("tid", formatHm(t));
  state.simTime = t;
  resetTrips();
  updateControls();
}

/**
 * Starts loading trips from the current time again. Already loaded trips are
 * kept (so small scrubs don't flicker) and evictFinishedTrips() drops the rest.
 */
function resetTrips(): void {
  state.epoch++;
  state.loadedUntil = null;
  evictFinishedTrips();
}

/**
 * Trail length in simulated seconds. Short, so trails only hint at direction;
 * longer when fast-forwarding so they stay visible.
 */
function trailLength(): number {
  // Beyond the fastest speed button, longer trails would only smear.
  const speed = Math.min(state.speed, 300);
  return 60 * speed ** 0.45;
}

// --- Data ------------------------------------------------------------------

/** The ground can be worked out before there is a map to raise. */
function useShapes(network: Network): void {
  for (const shape of network.shapes) layShape(shape, network.routes[shape.route]!.mode);
  // The ground is level under everything that runs on it.
  const onLand = network.shapes.filter((s) => network.routes[s.route]!.mode !== "ferry");
  layStreets(onLand.flatMap(onGround), trackBeds(), stationCut(), Float32Array.from([...underBridges(), ...underTerminal()]));
}

function useNetwork(network: Network): void {
  state.network = network;
  state.lines = buildLines(network);
  stationDots = network.stations.map((s, id) => ({
    id,
    position: [s.lon, s.lat],
    name: s.name,
    modes: s.modes,
    major: (s.modes & ~MODE_BITS.bus) !== 0,
  }));
  setBusStops(network);
  stationCache.key = "";
  drawActivity(network.activity);
  searchIndex = buildIndex(network);
}

/**
 * The server has moved on to a new service day, so trip ids and shape indexes
 * from the old network no longer match. Load the new network and start over,
 * keeping the same wall-clock time.
 */
async function switchNetwork(): Promise<void> {
  const old = state.network!;
  const network = await fetchNetwork();
  const dayShift = (dayNumber(network.serviceDate) - dayNumber(old.serviceDate)) * 86_400;
  useShapes(network);
  useNetwork(network);
  state.trips.clear();
  state.delays.clear();
  state.canceled.clear();
  state.realtime = null;
  state.board = null;
  void refreshDelays();
  void refreshAlerts();
  void refreshFerries();
  void selectTrip(null);
  renderStats();
  if (state.live) {
    goLive();
  } else {
    state.simTime -= dayShift;
    resetTrips();
  }
}

async function ensureTrips(): Promise<void> {
  const network = state.network;
  if (!network || state.fetching || performance.now() < state.retryAt) return;

  if (state.loadedUntil !== null && state.simTime + lookahead() < state.loadedUntil) return;

  const from = state.loadedUntil ?? state.simTime - DELAY_LOOKBACK_S;
  const to = (state.loadedUntil ?? state.simTime) + CHUNK_S;
  const epoch = state.epoch;
  state.fetching = true;
  try {
    const { serviceDate, trips } = await fetchTrips(from, to);
    state.retryDelayMs = 1000;
    if (serviceDate !== network.serviceDate) {
      await switchNetwork();
      return;
    }
    if (epoch !== state.epoch) return; // the user jumped elsewhere meanwhile
    for (const trip of trips) {
      if (state.trips.has(trip.id)) continue;
      const animated = buildAnimatedTrip(trip, network);
      if (!animated) continue;
      applyDelay(animated, state.delays.get(trip.id) ?? 0);
      state.trips.set(trip.id, animated);
    }
    state.loadedUntil = to;
    boardFerries();
    refreshVisibleTrips();
    hideLoading();
  } catch (err) {
    // Back off (1 s, 2 s, 4 s ... up to 30 s) instead of retrying every frame.
    console.error(err);
    state.retryAt = performance.now() + state.retryDelayMs;
    state.retryDelayMs = Math.min(state.retryDelayMs * 2, 30_000);
  } finally {
    state.fetching = false;
  }
}

/** How far ahead of the current time trips are loaded: 10 real seconds of playback. */
function lookahead(): number {
  return Math.max(MIN_LOOKAHEAD_S, state.speed * 10);
}

/** Drops trips that have ended, or that start far ahead after a jump back in time. */
function evictFinishedTrips(): void {
  const cutoff = state.simTime - trailLength();
  // The ferry a bus came on may have been held for it, and so may its way back.
  const afterFerry = 900;
  // Keep everything that was loaded ahead; at high speeds that is more than an hour.
  const horizon = state.simTime + lookahead() + 2 * CHUNK_S;
  let removed = false;
  for (const [id, trip] of state.trips) {
    if (trip.end < cutoff - (trip.boarding ? afterFerry : 0) || trip.start > horizon) {
      state.trips.delete(id);
      removed = true;
    }
  }
  if (removed) refreshVisibleTrips();
}

/** Fetches realtime delays and shifts the loaded trips to match. */
async function refreshDelays(): Promise<void> {
  try {
    const rt = await fetchDelays();
    // A new day is picked up by ensureTrips(); these ids belong to the other network.
    if (rt.serviceDate !== state.network?.serviceDate) return;
    state.delays.clear();
    for (let i = 0; i < rt.delays.length; i += 2) state.delays.set(rt.delays[i]!, rt.delays[i + 1]!);
    state.canceled = new Set(rt.canceled);
    state.realtime = rt;
    renderStats();
    for (const trip of state.trips.values()) applyDelay(trip, state.delays.get(trip.id) ?? 0);
    boardFerries();
    refreshVisibleTrips();
  } catch (err) {
    console.error(err);
  }
}

async function refreshAlerts(): Promise<void> {
  try {
    const { serviceDate, alerts } = await fetchAlerts();
    if (serviceDate !== state.network?.serviceDate) return;
    state.alerts = alerts;
    state.alertsVersion++;
  } catch (err) {
    console.error(err);
  }
}

/** Loads the day's ferry crossings; they follow a timetable, like SL's trips. */
async function refreshFerries(): Promise<void> {
  try {
    const ferries = await fetchFerries();
    if (!state.network || ferries.serviceDate !== state.network.serviceDate) return;
    state.board = createBoarding(ferries, state.network.shapes);
    boardFerries();
    refreshVisibleTrips();
    state.ferryRoutes = ferries.routes.map((r) => densify(r.path));
  } catch (err) {
    console.error(err);
  }
}

/** Puts the loaded buses on their ferries; again whenever trips or delays change. */
function boardFerries(): void {
  if (state.board) state.ferries = state.board(state.trips.values(), state.canceled);
}

function selectedFerry(): FerryTrip | undefined {
  return state.ferrySelected === null ? undefined : state.ferries.find((f) => f.id === state.ferrySelected);
}

/** Ferries on the water or at the quay at the current time. */
function ferryDots(): FerryTrip[] {
  // Someone riding a bus sees what it's standing on, even with ferries switched off.
  const riding = ride && state.selected && state.trips.get(state.selected.id)?.boarding;
  if (!state.showFerries && !riding) return [];
  return steadyFerries(state.ferries.filter((f) => f.start <= state.simTime && state.simTime <= f.end));
}

/** The same list as long as it holds the same things: with a new one, deck.gl loads all its lines anew. */
function steady<T>(): (items: T[]) => T[] {
  let last: T[] = [];
  return (items) => {
    if (items.length !== last.length || items.some((item, i) => item !== last[i])) last = items;
    return last;
  };
}
const steadyLines = steady<Line>();
const steadyTrip = steady<AnimatedTrip>();
const steadyFerries = steady<FerryTrip>();
const shownLines = () => steadyLines(state.lines.filter((l) => state.enabled.has(l.mode) && state.lineModes.has(l.mode)));
const only = (trip: AnimatedTrip) => steadyTrip([trip]);

/** Fetches GPS vehicles; they're only shown live, so nothing is fetched otherwise. */
async function refreshLive(): Promise<void> {
  if (!state.live || !(state.showRegional || state.showShips) || document.hidden) return;
  try {
    updateTracks(await fetchLive());
    liveVersion++;
  } catch (err) {
    console.error(err);
  }
}

/** Bumped when new GPS fixes arrive, so trails are rebuilt. */
let liveVersion = 0;

/** GPS vehicles drawn right now: only in live mode, and only when switched on. */
function liveShown(): LiveTrack[] {
  if (!state.live) return [];
  return [...tracks.values()].filter((t) => liveKindShown(t.vehicle.kind));
}

function liveKindShown(kind: LiveTrack["vehicle"]["kind"]): boolean {
  return kind === "ship" ? state.showShips : state.showRegional;
}

/** Ships are drawn larger, as the big vessels they are. */
const LIVE_STYLE = {
  train: { colorKey: "regional", radius: MODES.rail.dotRadius, trailWidth: MODES.rail.trailWidth },
  ship: { colorKey: "ship", radius: 4.6, trailWidth: 3 },
} as const;

function liveCount(kind: LiveTrack["vehicle"]["kind"]): number {
  let n = 0;
  for (const t of tracks.values()) if (t.vehicle.kind === kind) n++;
  return n;
}

function renderStats(): void {
  if (!state.network) return;
  morph(els.stats, statsHtml(state.network.stats, state.network.routes, state.realtime));
}

function refreshVisibleTrips(): void {
  state.visibleTrips = [...state.trips.values()]
    .filter((t) => state.enabled.has(t.mode) && !state.canceled.has(t.id))
    .sort((a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode));
}

type Trail = Pick<AnimatedTrip, "path" | "timestamps" | "colorKey" | "mode">;
const trailCache = { of: null as AnimatedTrip[] | null, from: 0, to: 0, trails: [] as Trail[] };

/** What the vehicles have just driven and are about to, cut out anew before they get to its end. */
function trails(): Trail[] {
  const from = state.simTime - trailLength();
  if (trailCache.of !== state.visibleTrips || from < trailCache.from || state.simTime > trailCache.to) {
    // At least a couple of real seconds ahead.
    const to = state.simTime + Math.max(60, state.speed * 2);
    trailCache.trails = state.visibleTrips.flatMap((trip) => {
      const part = partOf(trip, from, to);
      return part ? [{ ...part, colorKey: trip.colorKey, mode: trip.mode }] : [];
    });
    Object.assign(trailCache, { of: state.visibleTrips, from, to });
  }
  return trailCache.trails;
}

function buildLines(network: Network): Line[] {
  return network.shapes
    .map((shape) => {
      const route = network.routes[shape.route]!;
      const path = thin(shapePath(shape), 0.3, 40);
      return { path, farPath: thin(path, 5, 150), colorKey: colorKey(route), mode: route.mode };
    })
    .sort((a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode));
}

// --- Rendering -------------------------------------------------------------

/** Realtime lookups for the station card and the vehicles bound for a station. */
const realtime: Realtime = {
  delay: (trip) => state.delays.get(trip),
  canceled: (trip) => state.canceled.has(trip),
};

let stationDots: StationDot[] = [];
const stationCache = { key: "", stations: [] as StationDot[], labels: [] as StationDot[] };

/** Whether a station is drawn at this zoom, given the modes switched on. */
function stationFilter(zoom: number): { key: string; shown: (s: StationDot) => boolean } {
  const mask = [...state.enabled].reduce((m, mode) => m | MODE_BITS[mode], 0);
  const busStops = zoom >= BUS_STOP_ZOOM && (mask & MODE_BITS.bus) !== 0;
  return {
    key: `${mask}|${busStops}|${stationDots.length}`,
    shown: (s) =>
      (s.modes & mask & ~MODE_BITS.bus) !== 0 || (busStops && (s.modes & MODE_BITS.bus) !== 0),
  };
}

/**
 * Stations to draw at this zoom, for the modes switched on. Memoized, since
 * new arrays every frame would make deck.gl rebuild the layers.
 */
function visibleStations(zoom: number): { stations: StationDot[]; labels: StationDot[] } {
  if (!state.showStations || zoom < STATION_ZOOM) return { stations: [], labels: [] };
  const { key: filterKey, shown } = stationFilter(zoom);
  const labels = zoom >= BUS_LABEL_ZOOM ? 2 : zoom >= LABEL_ZOOM ? 1 : 0;
  const covered = coveredStations();
  const key = `${filterKey}|${labels}|${covered.map((s) => s.name)}`;
  if (key !== stationCache.key) {
    stationCache.stations = stationDots.filter((s) => shown(s) && !covered.includes(s));
    stationCache.labels = stationCache.stations.filter((s) => labels === 2 || (labels === 1 && s.major));
    stationCache.key = key;
  }
  return stationCache;
}

/** Stations the ridden vehicle stands on: their names would lie across it, and the caption has them. */
function coveredStations(): StationDot[] {
  const travel = ride?.travel();
  const here = travel && positionAt(travel, ride!.time());
  if (!here) return [];
  const kx = 111_320 * Math.cos((here[1] * Math.PI) / 180);
  return stationDots.filter(({ position: [lon, lat] }) => Math.hypot((lon - here[0]) * kx, (lat - here[1]) * 111_320) < 110);
}

interface WarningDot extends StationDot {
  /** At least one of the station's alerts is acute (a triangle, not an info icon). */
  acute: boolean;
}

const warningCache = { key: "", warnings: [] as WarningDot[] };

/**
 * Warning icons for stations with disruptions. Acute ones at rail, metro, tram
 * and ferry stations show from the overview; the rest appear with the stations
 * themselves (even with station markers switched off).
 */
function visibleWarnings(zoom: number): WarningDot[] {
  if (!state.showWarnings) return [];
  const overview = zoom < STATION_ZOOM;
  const { key: filterKey, shown } = stationFilter(zoom);
  const key = `${filterKey}|${overview}|${state.alertsVersion}`;
  if (key !== warningCache.key) {
    const acute = new Map<number, boolean>();
    for (const alert of state.alerts) {
      for (const s of alert.stations) acute.set(s, (acute.get(s) ?? false) || alert.acute);
    }
    warningCache.warnings = [...acute]
      .map(([id, isAcute]) => ({ ...stationDots[id]!, acute: isAcute }))
      .filter((s) => s.position && shown(s) && (s.acute || !overview));
    warningCache.key = key;
  }
  return warningCache.warnings;
}

const hex = ([r, g, b]: number[]) => `#${[r, g, b].map((c) => c!.toString(16).padStart(2, "0")).join("")}`;

/** Warning triangle (acute) or info circle, as an SVG data URL in the theme's colors. */
function warningIcon(theme: Theme, acute: boolean) {
  const { warning, stationRing, stationFill } = THEMES[theme];
  const bg = hex(stationFill);
  const shape = acute
    ? `<path d="M12 2.5 22.5 20.5H1.5Z" fill="${hex(warning)}" stroke="${bg}" stroke-width="1.6" stroke-linejoin="round"/>
       <path d="M12 9v5" stroke="${bg}" stroke-width="2.2" stroke-linecap="round"/>
       <circle cx="12" cy="17.1" r="1.3" fill="${bg}"/>`
    : `<circle cx="12" cy="12" r="9.5" fill="${hex(stationRing)}" stroke="${bg}" stroke-width="1.6"/>
       <path d="M12 11v5.5" stroke="${bg}" stroke-width="2.2" stroke-linecap="round"/>
       <circle cx="12" cy="7.6" r="1.3" fill="${bg}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24">${shape}</svg>`;
  return {
    id: `${acute ? "warning" : "info"}-${theme}`,
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width: 64,
    height: 64,
  };
}

/**
 * Size multipliers by zoom level. Lines thin out when zoomed out so the
 * network doesn't turn into a blob, and dots grow when zoomed in so single
 * vehicles are easy to follow. Applied as layer-wide scales, so no per-vehicle
 * attributes need recomputing when zooming.
 */
function zoomScales(zoom: number): { line: number; dot: number } {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  return {
    line: clamp(2 ** ((zoom - 12) * 0.6), 0.35, 1.8),
    dot: clamp(2 ** ((zoom - 12) * 0.55), 0.65, 3),
  };
}

/** A position without its height, for the camera. */
const onMap = ([lon, lat]: PathPoint): [number, number] => [lon, lat];

/** Where the clicked vehicle is right now, whatever kind it is. */
function selectedPosition(): PathPoint | null {
  if (filmSubject) return filmSubject.position();
  if (state.selected) {
    const trip = state.trips.get(state.selected.id);
    return trip ? positionAt(trip, state.simTime) : null;
  }
  if (state.liveSelected) return tracks.get(state.liveSelected)?.position ?? null;
  const ferry = selectedFerry();
  return ferry ? positionAt(ferry, state.simTime) : null;
}

function buildLayers(dots: Dot[], ferries: FerryTrip[], zoom: number) {
  const scale = zoomScales(zoom);
  // The film camera is close to the ground, where vehicles need more presence.
  if (film?.running) scale.dot *= 1.6;
  const live = ride ? liveShown().filter((t) => !isNearRide(t.position)) : liveShown();
  const models = ride ? null : modelsInView(dots, ferries, live, zoom);
  const cars = models?.cars ?? nearbyCars();
  if (ride) ride.cars = cars;
  /** A vehicle's dot shrinks away as its model grows. */
  const dotSize = (vehicle: object) => (models?.vehicles.has(vehicle) ? 1 - models.size : 1);
  if (ride) {
    // The nearest ones are 3D cars instead.
    dots = dots.filter((d) => !isNearRide(d.position));
    ferries = ferries.filter((f) => !isNearRide(positionAt(f, state.simTime)));
  }
  // Their list stays the same from frame to frame, so deck.gl has to be told.
  const ferrySizes = ferries.map(dotSize).join();
  const theme = state.theme;
  const settings = THEMES[theme];
  // beforeId is read by MapboxOverlay in interleaved mode but isn't in the
  // layer prop types, so it's passed through a spread.
  const under = { slot: "middle", extensions: groundLift };
  // On a ride, lines and trails lie on the ground: under the buildings, and drawn
  // before the cars that run on them.
  const ground = ride ? { ...under, beforeId: HOUSES_LAYER } : under;
  const lines = shownLines();
  const selected = state.selected ? state.trips.get(state.selected.id) : undefined;
  const ringPosition = ride ? null : selectedPosition();
  const ringColor: [number, number, number] = theme === "light" ? [28, 31, 38] : [255, 255, 255];
  const { stations, labels } = visibleStations(zoom);
  const warnings = visibleWarnings(zoom);
  const station = state.station ? stationDots[state.station.id] : undefined;
  // Vehicles about to depart from the clicked station.
  const bound = state.station?.details
    ? new Set(upcomingTrips(state.station.details, state.simTime, realtime))
    : null;
  const boundDots = bound ? dots.filter((d) => bound.has(d.id)) : [];
  const metro = ride?.below ? null : metroStations(zoom);
  return [
    ...rockLayers(state.light, zoom >= ROCKS_FROM_ZOOM, HOUSES_LAYER),
    ...treeLayers(map!, state.light, zoom >= TREES_FROM_ZOOM && !ride?.below, HOUSES_LAYER),
    ...quayLayers(state.light, zoom >= BRIDGES_FROM_ZOOM, HOUSES_LAYER),
    ...bridgeLayers(state.light, zoom >= BRIDGES_FROM_ZOOM, HOUSES_LAYER),
    ...(metro?.under ?? []),
    // Under SL's lines, which share some of the same tracks.
    new PathLayer<PathPoint[]>({
      id: "rail-lines",
      ...ground,
      // Too coarse for the film's close-ups.
      data: state.showRegional && state.otherLines.regional && !film?.running ? state.railLines : [],
      getPath: (d) => d,
      // Fainter than SL's own lines, which are the subject.
      getColor: [...color(theme, "regional"), 110],
      getWidth: 1.4,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    // Both are kept, as loading one takes longer than a picture.
    ...(["farPath", "path"] as const).map((which) => new PathLayer<Line>({
      id: which === "path" ? "lines" : "lines-far",
      ...ground,
      data: lines,
      visible: (which === "path") === (zoom >= NEAR_LINES_ZOOM),
      getPath: (d) => d[which],
      getColor: (d) => [...color(theme, d.colorKey), MODES[d.mode].lineAlpha],
      getWidth: (d) => MODES[d.mode].lineWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: [theme, lines.length] },
    })),
    // The clicked vehicle's whole route, so you can see where it's heading.
    new PathLayer<AnimatedTrip>({
      id: "selected-route",
      ...ground,
      data: selected ? only(selected) : [],
      getPath: (d) => d.path,
      getColor: (d) => [...color(theme, d.colorKey), 210],
      getWidth: 3,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 2,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme, getPath: selected?.path },
    }),
    new TripsLayer<Trail>({
      id: "trails",
      ...ground,
      data: trails(),
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: (d) => [
        ...color(theme, d.colorKey),
        Math.min(255, MODES[d.mode].trailAlpha * settings.trailAlphaScale),
      ],
      getWidth: (d) => MODES[d.mode].trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      currentTime: state.simTime,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new ScatterplotLayer<StationDot>({
      id: "stations",
      ...under,
      data: stations,
      getPosition: (d) => d.position,
      getRadius: (d) => (d.major ? 3.4 : 2.4),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 2,
      getFillColor: settings.stationFill,
      stroked: true,
      getLineColor: settings.stationRing,
      getLineWidth: (d) => (d.major ? 1.5 : 1),
      lineWidthUnits: "pixels",
      lineWidthMinPixels: 1,
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getFillColor: theme, getLineColor: theme },
    }),
    new TextLayer<StationDot>({
      id: "station-labels",
      ...under,
      data: labels,
      getPosition: (d) => d.position,
      getText: (d) => d.name,
      getSize: (d) => (d.major ? 12 : 10.5),
      getColor: settings.labelColor,
      // Clear of the marker, which grows with the zoom.
      getPixelOffset: [0, -(10 + 3.4 * scale.dot)],
      fontFamily: "Barlow, system-ui, sans-serif",
      fontWeight: 500,
      characterSet: "auto",
      fontSettings: { sdf: true, fontSize: 64, buffer: 14, radius: 20 },
      outlineWidth: 4,
      outlineColor: settings.stationFill,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme, getPixelOffset: scale.dot },
    }),
    new PathLayer<[number, number][]>({
      id: "ferry-routes",
      ...ground,
      data: state.showFerries && state.otherLines.ferries ? state.ferryRoutes : [],
      getPath: (d) => d,
      getColor: [...color(theme, "roadFerry"), MODES.ferry.lineAlpha + 40],
      getWidth: MODES.ferry.lineWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      capRounded: true,
      jointRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new TripsLayer<FerryTrip>({
      id: "ferry-trails",
      ...ground,
      data: ferries,
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: [...color(theme, "roadFerry"), Math.min(255, MODES.ferry.trailAlpha * settings.trailAlphaScale)],
      getWidth: MODES.ferry.trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      currentTime: state.simTime,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new ScatterplotLayer<FerryTrip>({
      id: "ferry-dots",
      ...under,
      billboard: true,
      data: ferries,
      getPosition: (d) => positionAt(d, state.simTime) ?? [0, 0],
      getFillColor: color(theme, "roadFerry"),
      getRadius: (d) => MODES.ferry.dotRadius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      stroked: true,
      getLineColor: settings.dotRing,
      getLineWidth: (d) => 1.5 * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getPosition: state.simTime, getFillColor: theme, getRadius: ferrySizes, getLineWidth: ferrySizes },
    }),
    new ScatterplotLayer<Dot>({
      id: "dots",
      ...under,
      data: dots,
      getPosition: (d) => onDeck(d.position, d.mode) as [number, number],
      getFillColor: (d) => color(theme, d.colorKey),
      getRadius: (d) => MODES[d.mode].dotRadius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      // Round however much the map is tilted, unlike the stations, which lie flat.
      billboard: true,
      stroked: true,
      getLineColor: (d) => (d.mode === "bus" ? settings.busRing : settings.dotRing),
      getLineWidth: (d) => MODES[d.mode].ringWidth * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
    }),
    new TripsLayer<LiveTrack>({
      id: "live-trails",
      ...ground,
      data: live,
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: (d) => [
        ...color(theme, LIVE_STYLE[d.vehicle.kind].colorKey),
        Math.min(255, MODES.rail.trailAlpha * settings.trailAlphaScale),
      ],
      getWidth: (d) => LIVE_STYLE[d.vehicle.kind].trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      // GPS vehicles run on their own clock, a little behind real time (see live.ts).
      currentTime: liveTime(),
      // Paths grow with every new fix, so deck.gl re-reads them when fixes arrive.
      updateTriggers: { getPath: liveVersion, getTimestamps: liveVersion, getColor: theme },
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<LiveTrack>({
      id: "live-dots",
      ...under,
      billboard: true,
      data: live,
      getPosition: (d) => (d.vehicle.kind === "train" ? onDeck(d.position, "regional") : d.position) as [number, number],
      getFillColor: (d) => color(theme, LIVE_STYLE[d.vehicle.kind].colorKey),
      getRadius: (d) => LIVE_STYLE[d.vehicle.kind].radius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      stroked: true,
      getLineColor: settings.dotRing,
      getLineWidth: (d) => 1.5 * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getPosition: state.simTime, getFillColor: theme },
    }),
    // On a ride drawn before the buildings, otherwise after them and the lines; either
    // way the buildings hide what's behind them.
    ...tunnelLayers(),
    ...(metro?.over ?? []),
    ...busStopPoles(zoom),
    ...portalLayers(),
    ...carLayers(cars, ride?.below ? { beforeId: TUNNEL_TOP } : ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" }),
    // Above the vehicles, so a disruption is never hidden under traffic.
    new IconLayer<WarningDot>({
      id: "warnings",
      ...under,
      data: warnings,
      getPosition: (d) => d.position,
      getIcon: (d) => warningIcon(theme, d.acute),
      getSize: (d) => (d.acute ? 15 : 12),
      sizeUnits: "pixels",
      // A badge at the station's lower right; the name is above it.
      getPixelOffset: [5 + 3.4 * scale.dot, 3 + 3.4 * scale.dot],
      // createImageBitmap can't decode SVG, so load the icons as plain images.
      loadOptions: { image: { type: "image" } },
      onIconError: (err) => console.error("Warning icon failed to load", err),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getIcon: theme, getPixelOffset: scale.dot },
    }),
    new ScatterplotLayer<Dot>({
      id: "late-rings",
      ...under,
      billboard: true,
      data: state.showLate ? dots.filter((d) => (state.delays.get(d.id) ?? 0) > LATE_S) : [],
      getPosition: (d) => d.position,
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 6,
      getFillColor: [settings.warning[0], settings.warning[1], settings.warning[2], 50],
      stroked: true,
      getLineColor: settings.warning,
      lineWidthUnits: "pixels",
      getLineWidth: 1.8,
      parameters: NO_DEPTH,
      updateTriggers: { getFillColor: theme, getLineColor: theme },
    }),
    new ScatterplotLayer<{ position: PathPoint; mode: Mode }>({
      id: "selected-ring",
      ...under,
      billboard: true,
      data: ringPosition ? [{ position: ringPosition, mode: selected?.mode ?? "rail" }] : [],
      getPosition: (d) => onDeck(d.position, selected ? d.mode : "regional") as [number, number],
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 7,
      filled: false,
      stroked: true,
      getLineColor: ringColor,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<StationDot>({
      id: "selected-station",
      ...under,
      data: station ? [station] : [],
      getPosition: (d) => d.position,
      getRadius: 8,
      radiusUnits: "pixels",
      filled: false,
      stroked: true,
      getLineColor: ringColor,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<Dot>({
      id: "station-bound",
      ...under,
      billboard: true,
      data: boundDots,
      getPosition: (d) => d.position,
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 6,
      filled: false,
      stroked: true,
      getLineColor: [...ringColor, 170],
      lineWidthUnits: "pixels",
      getLineWidth: 1.5,
      parameters: NO_DEPTH,
    }),
  ];
}

// --- UI --------------------------------------------------------------------

const els = {
  clock: document.getElementById("clock")!,
  total: document.getElementById("total")!,
  modes: document.getElementById("modes")!,
  otherModes: document.getElementById("other-modes")!,
  stats: document.getElementById("stats")!,
  mapOptions: document.getElementById("map-options")!,
  badge: document.getElementById("live-badge") as HTMLButtonElement,
  badgeLabel: document.querySelector<HTMLElement>("#live-badge span")!,
  themeOptions: document.getElementById("theme-options")!,
  sidebarToggle: document.getElementById("sidebar-toggle") as HTMLButtonElement,
  vehicle: document.getElementById("vehicle")!,
  themeButtons: [] as HTMLButtonElement[],
  slider: document.getElementById("time") as HTMLInputElement,
  activity: document.getElementById("activity")!,
  loading: document.getElementById("loading")!,
  speedButtons: [...document.querySelectorAll<HTMLButtonElement>("[data-speed]")],
  playToggle: document.getElementById("play-toggle") as HTMLButtonElement,
  playerHide: document.getElementById("player-hide") as HTMLButtonElement,
  playerShow: document.getElementById("player-show") as HTMLButtonElement,
  playerShowClock: document.getElementById("player-show-clock")!,
  player: document.getElementById("player")!,
  replay: document.getElementById("replay") as HTMLButtonElement,
  replayLabel: document.querySelector<HTMLElement>("#replay span")!,
  film: document.getElementById("film")!,
  filmOpen: document.getElementById("film-open") as HTMLButtonElement,
  filmDark: document.getElementById("film-dark")!,
  filmLast: document.getElementById("film-last") as HTMLCanvasElement,
  lightLast: document.getElementById("light-last") as HTMLCanvasElement,
  filmCaption: document.getElementById("film-caption")!,
  filmExit: document.getElementById("film-exit") as HTMLButtonElement,
  resetView: document.getElementById("reset-view") as HTMLButtonElement,
  note: document.getElementById("note")!,
  noteText: document.getElementById("note-text")!,
  noteClose: document.getElementById("note-close") as HTMLButtonElement,
};

let searchIndex: ReturnType<typeof buildIndex> = [];

// --- Notes above the player ------------------------------------------------

let noteTimer: ReturnType<typeof setTimeout> | undefined;
let hintShown = false;

/** Shows a line above the player: a caption, a hint or a heads-up. Null clears it. */
function setNote(text: string | null, { ms, closable = false }: { ms?: number; closable?: boolean } = {}): void {
  clearTimeout(noteTimer);
  hintShown = false;
  els.note.toggleAttribute("data-empty", !text);
  // Left in place while it fades out.
  if (text) els.noteText.textContent = text;
  els.noteClose.hidden = !closable;
  if (ms) noteTimer = setTimeout(() => setNote(null), ms);
}

/** Later than this counts as late; the server's on-time share uses the same limit. */
const LATE_S = 180;

/** Rings the vehicles running late right now, over the whole city. */
async function showLate(): Promise<void> {
  goLiveAgain();
  void selectTrip(null);
  state.showLate = true;
  map?.easeTo({ ...START_VIEW, duration: 900 });
  // Coming from another time of day, the vehicles out now are still on their way.
  for (let i = 0; i < 50 && state.loadedUntil === null; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  // Something else may have been picked meanwhile.
  if (!state.showLate) return;
  let late = 0;
  for (const trip of state.visibleTrips) {
    if ((state.delays.get(trip.id) ?? 0) > LATE_S && positionAt(trip, state.simTime)) late++;
  }
  const text = late ? `${late.toLocaleString("sv-SE")} fordon är mer än 3 minuter sena.` : "Inget fordon är mer än 3 minuter sent.";
  setNote(text, { closable: true });
}

function hideLate(): void {
  if (!state.showLate) return;
  state.showLate = false;
  setNote(null);
}

/** Tells a first-time visitor that the dots can be clicked. */
function showHint(): void {
  try {
    if (localStorage.getItem(HINT_STORAGE_KEY) === "seen") return;
  } catch {
    // Storage unavailable; showing it again does no harm.
  }
  const verb = window.matchMedia("(pointer: coarse)").matches ? "Tryck" : "Klicka";
  setNote(`${verb} på en prick för att se vart den är på väg, eller åka med.`, { closable: true });
  hintShown = true;
}

function dismissHint(): void {
  try {
    localStorage.setItem(HINT_STORAGE_KEY, "seen");
  } catch {
    // Storage unavailable; the hint just comes back next time.
  }
  if (hintShown) setNote(null);
}

// --- Shareable address -----------------------------------------------------

/** Reads a value from the address, e.g. #karta=…&tid=08:00&hallplats=Slussen. */
function hashValue(key: string): string | null {
  const part = location.hash.slice(1).split("&").find((p) => p.startsWith(`${key}=`));
  if (!part) return null;
  try {
    return decodeURIComponent(part.slice(key.length + 1));
  } catch {
    return null;
  }
}

const hashPending = new Map<string, string | null>();
let hashTimer: ReturnType<typeof setTimeout> | undefined;

/** Writes it back, in batches, since browsers limit how often the address may change. */
function setHash(key: string, value: string | null): void {
  hashPending.set(key, value);
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const parts = location.hash.slice(1).split("&").filter((p) => p && !hashPending.has(p.split("=")[0]!));
    for (const [k, v] of hashPending) if (v !== null) parts.push(`${k}=${encodeURIComponent(v).replace("%3A", ":")}`);
    hashPending.clear();
    history.replaceState(history.state, "", parts.length ? `#${parts.join("&")}` : location.pathname + location.search);
  }, 400);
}

const countEls = new Map<Mode, HTMLElement>();
/** Line-color stripes in the mode tiles, repainted when the theme changes. */
const swatchEls: [Mode, HTMLElement][] = [];

// Toggle icons drawn like the map itself: a vehicle is a dot with its trail
// fading behind it, a line is a route with stop rings, metro-map style.
const VEHICLE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 12h3.5" opacity="0.3" />
  <path d="M8.5 12h3" opacity="0.65" />
  <circle cx="17" cy="12" r="4" fill="currentColor" stroke="none" />
</svg>`;
const LINE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 19 6.6 14.9M10.6 13h2.8M17.4 11.1 21.5 7" />
  <circle cx="8.3" cy="13" r="2.4" />
  <circle cx="15.7" cy="13" r="2.4" />
</svg>`;

/** Mode rows in the sidebar, tinted with their mode's color when the theme changes. */
const modeRows = new Map<Mode, HTMLElement>();

const STATION_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <circle cx="12" cy="12" r="5" />
</svg>`;

const WARNING_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M12 4 21 19.5H3Z" stroke-linejoin="round" />
  <path d="M12 10v4" />
</svg>`;

const GROUND_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 18 6-10 4 6 2.5-3.5L21 18Z" /></svg>`;

interface MapOption {
  label: string;
  hint: string;
  /** Small marker before the label, as drawn on the map. */
  marker: string;
  icon: string;
  get(): boolean;
  set(on: boolean): void;
}

const MAP_OPTIONS: MapOption[] = [
  {
    label: "Hållplatser",
    hint: "Syns när du zoomar in",
    marker: `<span class="mode__icon" aria-hidden="true"></span>`,
    icon: STATION_ICON,
    get: () => state.showStations,
    set(on) {
      state.showStations = on;
      saveFlag(STATIONS_STORAGE_KEY, on);
      // A hidden station can't stay selected.
      if (!on && state.station) void selectTrip(null);
    },
  },
  {
    label: "Varningar",
    hint: "Akuta syns alltid, övriga när du zoomar in",
    marker: `<span class="mode__icon mode__icon--warning" aria-hidden="true"></span>`,
    icon: WARNING_ICON,
    get: () => state.showWarnings,
    set(on) {
      state.showWarnings = on;
      saveFlag(WARNINGS_STORAGE_KEY, on);
    },
  },
  {
    label: "Terräng",
    hint: "Höjder och backar",
    marker: `<span class="mode__icon mode__icon--ground" aria-hidden="true"></span>`,
    icon: GROUND_ICON,
    get: () => state.showGround,
    set(on) {
      state.showGround = on;
      saveFlag(GROUND_STORAGE_KEY, on);
    },
  },
];

/** Toggles for things on the map other than vehicles and lines. */
function buildMapOptions(): void {
  for (const option of MAP_OPTIONS) {
    const li = document.createElement("li");
    li.className = "mode mode--option";
    li.innerHTML = `
      ${option.marker}
      <span class="mode__text">
        <span class="mode__label">${option.label}</span>
        <span class="mode__count">${option.hint}</span>
      </span>
      <button type="button" class="chip" title="${option.label}" aria-label="Visa ${option.label.toLowerCase()}">${option.icon}</button>`;
    const button = li.querySelector("button")!;
    const render = () => {
      button.setAttribute("aria-pressed", String(option.get()));
      li.classList.toggle("is-off", !option.get());
    };
    button.addEventListener("click", () => {
      option.set(!option.get());
      render();
    });
    render();
    els.mapOptions.append(li);
  }
}

/** One row per mode, with toggles for its vehicles and its route lines. */
/** One of each kind. */
const KINDS: Record<Mode | OtherRow["kind"], string> = {
  bus: "en buss",
  metro: "ett tunnelbanetåg",
  tram: "en spårvagn",
  rail: "ett pendeltåg",
  ferry: "en båt",
  regional: "ett tåg",
  roadFerry: "en vägfärja",
  ship: "ett fartyg",
};

function buildModeList(): void {
  for (const mode of [...MODE_ORDER].reverse()) {
    const { label } = MODES[mode];
    const li = document.createElement("li");
    li.className = "mode";
    // The mode's pictogram over a stripe of its line colors.
    li.innerHTML = `
      <button type="button" class="mode__open" title="Visa ${KINDS[mode]}">
        <span class="mode__tile">${PICTOGRAMS[mode]}<span class="mode__swatches"></span></span>
        <span class="mode__text">
          <span class="mode__label">${label}</span>
          <span class="mode__count"><b>0</b> i trafik</span>
        </span>
      </button>
      <button type="button" class="chip" title="Fordon" aria-label="Visa fordon: ${label}">${VEHICLE_ICON}</button>
      <button type="button" class="chip" title="Linjer" aria-label="Visa linjer: ${label}">${LINE_ICON}</button>`;
    const [vehicles, lines] = li.querySelectorAll<HTMLButtonElement>(".chip");
    li.querySelector(".mode__open")!.addEventListener("click", () => void openKind(mode));

    const render = () => {
      vehicles!.setAttribute("aria-pressed", String(state.enabled.has(mode)));
      lines!.setAttribute("aria-pressed", String(state.lineModes.has(mode)));
      li.classList.toggle("is-off", !state.enabled.has(mode));
    };
    vehicles!.addEventListener("click", () => {
      if (!state.enabled.delete(mode)) state.enabled.add(mode);
      refreshVisibleTrips();
      render();
    });
    lines!.addEventListener("click", () => {
      if (!state.lineModes.delete(mode)) state.lineModes.add(mode);
      saveLineModes();
      render();
    });
    render();

    countEls.set(mode, li.querySelector(".mode__count b")!);
    swatchEls.push([mode, li.querySelector(".mode__swatches")!]);
    modeRows.set(mode, li);
    els.modes.append(li);
  }
  for (const row of OTHER_ROWS) els.otherModes.append(buildOtherRow(row));
}

/** A row under "Övrig trafik", with toggles for its vehicles and its route lines. */
interface OtherRow {
  kind: "regional" | "roadFerry" | "ship";
  label: string;
  pictogram: string;
  colorKey: ColorKey;
  get(): boolean;
  set(on: boolean): void;
  /** Whether its route lines are drawn; ships have none. */
  lines?: { get(): boolean; set(on: boolean): void };
  /** Filled in by buildOtherRow. */
  row?: HTMLElement;
  count?: HTMLElement;
}

const OTHER_ROWS: OtherRow[] = [
  {
    kind: "regional",
    label: "Regional- & fjärrtåg",
    pictogram: REGIONAL_PICTOGRAM,
    colorKey: "regional",
    get: () => state.showRegional,
    set(on) {
      state.showRegional = on;
      if (!on && state.liveSelected?.startsWith("train:")) void selectTrip(null);
      void refreshLive();
    },
    lines: {
      get: () => state.otherLines.regional,
      set(on) {
        state.otherLines.regional = on;
        if (on) void loadRailLines();
      },
    },
  },
  {
    kind: "roadFerry",
    label: "Vägfärjor",
    pictogram: ROAD_FERRY_PICTOGRAM,
    colorKey: "roadFerry",
    get: () => state.showFerries,
    set(on) {
      state.showFerries = on;
      if (!on && state.ferrySelected !== null) void selectTrip(null);
    },
    lines: {
      get: () => state.otherLines.ferries,
      set(on) {
        state.otherLines.ferries = on;
      },
    },
  },
  {
    kind: "ship",
    label: "Fartyg",
    pictogram: SHIP_PICTOGRAM,
    colorKey: "ship",
    get: () => state.showShips,
    set(on) {
      state.showShips = on;
      if (!on && state.liveSelected?.startsWith("ship:")) void selectTrip(null);
      void refreshLive();
    },
  },
];
const [REGIONAL_ROW, FERRY_ROW, SHIP_ROW] = OTHER_ROWS as [OtherRow, OtherRow, OtherRow];

function buildOtherRow(spec: OtherRow): HTMLElement {
  const li = document.createElement("li");
  li.className = "mode";
  li.innerHTML = `
    <button type="button" class="mode__open" title="Visa ${KINDS[spec.kind]}">
      <span class="mode__tile">${spec.pictogram}<span class="mode__swatches"><i></i></span></span>
      <span class="mode__text">
        <span class="mode__label">${escapeHtml(spec.label)}</span>
        <span class="mode__count"></span>
      </span>
    </button>
    <button type="button" class="chip" title="Fordon" aria-label="Visa fordon: ${escapeHtml(spec.label)}">${VEHICLE_ICON}</button>
    ${spec.lines ? `<button type="button" class="chip" title="Linjer" aria-label="Visa linjer: ${escapeHtml(spec.label)}">${LINE_ICON}</button>` : ""}`;
  const [vehicles, lines] = li.querySelectorAll<HTMLButtonElement>(".chip");
  li.querySelector(".mode__open")!.addEventListener("click", () => void openKind(spec.kind));
  const render = () => {
    vehicles!.setAttribute("aria-pressed", String(spec.get()));
    if (spec.lines) lines!.setAttribute("aria-pressed", String(spec.lines.get()));
    li.classList.toggle("is-off", !spec.get());
  };
  vehicles!.addEventListener("click", () => {
    spec.set(!spec.get());
    render();
  });
  lines?.addEventListener("click", () => {
    spec.lines!.set(!spec.lines!.get());
    saveOtherLines();
    render();
  });
  render();
  spec.row = li;
  spec.count = li.querySelector(".mode__count")!;
  return li;
}

function paintSwatches(): void {
  for (const [mode, el] of swatchEls) {
    el.innerHTML = MODES[mode].swatches
      .map((key) => `<i style="--c: rgb(${color(state.theme, key).join(",")})"></i>`)
      .join("");
  }
  for (const [mode, row] of modeRows) {
    row.style.setProperty("--c", `rgb(${color(state.theme, MODES[mode].swatches[0]!).join(",")})`);
  }
  for (const { row, colorKey: key } of OTHER_ROWS) {
    row?.style.setProperty("--c", `rgb(${color(state.theme, key).join(",")})`);
  }
}

function setupControls(getMap: () => MapboxMap | null): void {
  for (const button of els.speedButtons) {
    button.addEventListener("click", () => setSpeed(Number(button.dataset.speed)));
  }

  els.badge.addEventListener("click", goLiveAgain);
  els.playToggle.addEventListener("click", togglePause);
  els.replay.addEventListener("click", toggleReplay);
  els.filmOpen.addEventListener("click", startFilm);
  els.filmExit.addEventListener("click", () => {
    stopFilm();
    stopRide();
  });
  setupRideLook();
  document.getElementById("film-full")!.addEventListener("click", () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  });
  // Clicking or zooming the picture means you want the map back.
  els.film.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("button")) stopFilm();
  });
  els.film.addEventListener("wheel", (e) => {
    if (ride) ride.camera.zoom(Math.exp(e.deltaY * 0.0015));
    else stopFilm();
  }, { passive: true });
  els.film.addEventListener("pointermove", showFilmControls);
  els.noteClose.addEventListener("click", () => {
    if (state.showLate) hideLate();
    else dismissHint();
  });
  els.playerHide.addEventListener("click", () => {
    setPlayerHidden(true);
    els.playerShow.focus();
  });
  els.playerShow.addEventListener("click", () => {
    setPlayerHidden(false);
    els.playerHide.focus();
  });
  setPlayerHidden(playerHidden());
  els.resetView.addEventListener("click", () => {
    stopFollowing();
    getMap()?.easeTo({ ...START_VIEW, duration: 900 });
  });
  document.getElementById("about-open")!.addEventListener("click", () => {
    if (state.about) void selectTrip(null);
    else openAbout();
  });
  const { open: openSearch } = setupSearch(
    {
      toggle: document.getElementById("search-toggle") as HTMLButtonElement,
      panel: document.getElementById("search")!,
      input: document.getElementById("search-input") as HTMLInputElement,
      list: document.getElementById("search-list")!,
      empty: document.getElementById("search-empty")!,
    },
    () => searchIndex,
    openHit,
  );
  els.stats.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>("[data-target]");
    if (target) void openStat(target.dataset.target as StatTarget);
  });

  window.addEventListener("keydown", (e) => {
    const target = e.target as Element;
    if (e.ctrlKey || e.metaKey || e.altKey || target.closest('input[type="search"]')) return;
    if (ride) {
      if (e.key === "Escape") stopRide();
      else if (e.key === " " && !target.closest("button")) {
        e.preventDefault();
        togglePause();
      } else if (e.key === "ArrowLeft") ride.camera.turn(-0.25);
      else if (e.key === "ArrowRight") ride.camera.turn(0.25);
      showFilmControls();
      return;
    }
    if (film?.running) {
      if (e.key === "Escape" || e.key === "f") stopFilm();
      else showFilmControls();
      return;
    }
    if (e.key === "Escape") {
      if (sidebarOpen() && smallScreen.matches) setSidebarOpen(false);
      else if (els.vehicle.hidden && state.showLate) hideLate();
      else void selectTrip(null);
    } else if (e.key === " ") {
      // Space would press a focused button.
      if (target.closest("button, a")) return;
      e.preventDefault();
      togglePause();
    } else if (e.key === "/") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "l") {
      goLiveAgain();
    } else if (e.key === "d") {
      toggleReplay();
    } else if (e.key === "f") {
      startFilm();
    } else if (/^[1-4]$/.test(e.key)) {
      setSpeed(Number(els.speedButtons[Number(e.key) - 1]!.dataset.speed));
    }
  });

  renderSidebar();
  els.sidebarToggle.addEventListener("click", () => setSidebarOpen(!sidebarOpen()));
  // On a small screen the sidebar is a drawer over the map: start closed, and
  // close when the map behind it is touched.
  document.getElementById("map")!.addEventListener("pointerdown", () => {
    if (smallScreen.matches && sidebarOpen()) setSidebarOpen(false);
  });
  smallScreen.addEventListener("change", () => {
    if (smallScreen.matches) setSidebarOpen(false);
    else {
      renderSidebar();
      padMap(false);
    }
  });

  els.vehicle.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (target.closest(".vehicle__close")) return void selectTrip(null);
    const arrow = target.closest<HTMLElement>("[data-step]");
    if (arrow) {
      step(Number(arrow.dataset.step) as 1 | -1);
      // Opening the card moved it to the title.
      return arrow.focus({ preventScroll: true });
    }
    if (target.closest(".card-error__retry")) return void loadSelected();
    if (target.closest(".card-alerts__toggle")) {
      state.alertsOpen = !state.alertsOpen;
      updateVehicleCard();
    }
    const more = target.closest<HTMLElement>(".card-alert__more");
    if (more) {
      const header = more.dataset.alert!;
      if (!state.expandedAlerts.delete(header)) state.expandedAlerts.add(header);
      updateVehicleCard();
    }
    const departure = target.closest<HTMLElement>("button.departure");
    if (departure) void selectTrip(Number(departure.dataset.trip));
    if (target.closest(".vehicle__ride")) return startRide();
    if (target.closest(".vehicle__follow")) {
      if (state.following) stopFollowing();
      else startFollowing();
    }
  });

  for (const choice of THEME_ORDER) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.themeOption = choice;
    button.textContent = THEME_LABELS[choice];
    button.addEventListener("click", () => {
      state.themeChoice = choice;
      saveTheme(choice);
      changeLight(getMap());
    });
    els.themeButtons.push(button);
    els.themeOptions.append(button);
  }

  // Scrubbing reloads trips for the new time; ensureTrips() keeps up while dragging.
  els.slider.addEventListener("input", () => jumpTo(Number(els.slider.value)));
  els.slider.addEventListener("pointerdown", () => (state.scrubbing = true));
  window.addEventListener("pointerup", () => (state.scrubbing = false));
}

function playerHidden(): boolean {
  return document.documentElement.dataset.player === "hidden";
}

/** Slides the time strip away, leaving a small chip with the time to bring it back. */
function setPlayerHidden(hidden: boolean): void {
  if (hidden) document.documentElement.dataset.player = "hidden";
  else delete document.documentElement.dataset.player;
  els.playerHide.setAttribute("aria-expanded", String(!hidden));
  els.playerShow.setAttribute("aria-expanded", String(!hidden));
  padMap(true);
  try {
    if (hidden) localStorage.setItem(PLAYER_STORAGE_KEY, "hidden");
    else localStorage.removeItem(PLAYER_STORAGE_KEY);
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

function setSpeed(speed: number): void {
  if (speed !== 1) leaveLive();
  endReplay();
  state.speed = speed;
  state.paused = false;
  updateControls();
}

function goLiveAgain(): void {
  if (state.live) return;
  setNote(null);
  goLive();
}

function toggleReplay(): void {
  if (!state.replay) return startReplay();
  goLiveAgain();
}

function togglePause(): void {
  // Pausing leaves live mode: the clock stops at the moment shown.
  leaveLive();
  state.paused = !state.paused;
  updateControls();
}

function updateControls(): void {
  for (const b of els.speedButtons) {
    const active = Number(b.dataset.speed) === state.speed;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  els.replayLabel.textContent = state.replay ? "Avbryt uppspelningen" : "Spela upp dygnet";
  els.replay.classList.toggle("is-active", state.replay !== null);
  els.playToggle.innerHTML = state.paused ? PLAY_ICON : PAUSE_ICON;
  els.playToggle.setAttribute("aria-label", state.paused ? "Spela" : "Pausa");
  els.playToggle.title = `${state.paused ? "Spela" : "Pausa"} (mellanslag)`;
  els.playToggle.classList.toggle("is-paused", state.paused);
  els.badge.disabled = state.live;
  els.badge.classList.toggle("is-paused", !state.live);
  els.badgeLabel.textContent = state.live ? "Live" : "Tillbaka till live";
}

// --- Sidebar ---------------------------------------------------------------

function sidebarOpen(): boolean {
  return document.documentElement.dataset.sidebar !== "collapsed";
}

function setSidebarOpen(open: boolean): void {
  document.documentElement.dataset.sidebar = open ? "open" : "collapsed";
  // Small screens always start closed, so only remember the desktop choice.
  if (!smallScreen.matches) {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, open ? "open" : "collapsed");
    } catch {
      // Storage unavailable; the choice just won't persist.
    }
  }
  renderSidebar();
  padMap(true);
}

function renderSidebar(): void {
  const open = sidebarOpen();
  const label = open ? "Dölj inställningar och siffror" : "Visa inställningar och siffror";
  els.sidebarToggle.setAttribute("aria-expanded", String(open));
  els.sidebarToggle.setAttribute("aria-label", label);
  els.sidebarToggle.title = label;
  // The drawer covers what's behind it on a small screen, so Tab shouldn't go there.
  const covered = open && smallScreen.matches;
  els.player.inert = covered;
  els.vehicle.inert = covered;
}

/**
 * Pads the map by what the interface covers so its center (and a followed vehicle)
 * sits in the visible part. Animated together with the sidebar, the map glides
 * along as it opens and closes.
 */
function padMap(animate: boolean): void {
  if (!map) return;
  const left = !smallScreen.matches && sidebarOpen() ? document.getElementById("sidebar")!.offsetWidth : 0;
  // On a small screen the player covers the bottom third.
  const bottom = smallScreen.matches && !playerHidden() ? els.player.offsetHeight + 40 : 0;
  const padding = { top: 0, right: 0, bottom, left };
  if (animate) map.easeTo({ padding, duration: 300 });
  else map.setPadding(padding);
}

/** Draws the day's activity profile behind the time slider. */
function drawActivity(activity: number[]): void {
  const max = Math.max(...activity, 1);
  const n = activity.length;
  const points = activity.map((v, i) => `${i},${32 - (v / max) * 30}`).join(" ");
  const area = `M0,32 L${points} L${n - 1},32 Z`;
  const svg = (cls: string) =>
    `<svg class="${cls}" viewBox="0 0 ${n - 1} 32" preserveAspectRatio="none"><path d="${area}"/></svg>`;
  els.activity.innerHTML = svg("timeline__area") + svg("timeline__area timeline__area--played");
}

function updatePanel(counts: Map<Mode, number>, ferries: number): void {
  els.clock.textContent = formatClock(state.simTime);
  els.playerShowClock.textContent = formatHm(state.simTime);
  // Live time runs past midnight until the server has built the new day.
  const dayTime = ((state.simTime % 86_400) + 86_400) % 86_400;
  if (!state.scrubbing) els.slider.value = String(dayTime);
  els.slider.setAttribute("aria-valuetext", formatHm(dayTime));
  els.activity.style.setProperty("--progress", `${(dayTime / 86_400) * 100}%`);
  // After a jump in time, the few trips in so far say nothing about how many are out.
  const loaded = state.loadedUntil !== null;
  let total = 0;
  for (const mode of MODE_ORDER) {
    const n = counts.get(mode) ?? 0;
    // The total is what's on the map; each row still says how many are out.
    if (state.enabled.has(mode)) total += n;
    countEls.get(mode)!.textContent = loaded ? n.toLocaleString("sv-SE") : "–";
  }
  // GPS vehicles have no history, so outside live mode there's nothing to count.
  for (const [row, kind] of [[REGIONAL_ROW, "train"], [SHIP_ROW, "ship"]] as const) {
    if (state.live) {
      const n = liveCount(kind);
      if (liveKindShown(kind)) total += n;
      row.count!.innerHTML = `<b>${n.toLocaleString("sv-SE")}</b> i trafik`;
    } else {
      row.count!.textContent = "Syns bara live";
    }
  }
  total += ferries;
  FERRY_ROW.count!.innerHTML = `<b>${ferries.toLocaleString("sv-SE")}</b> i trafik`;
  els.total.textContent = loaded ? total.toLocaleString("sv-SE") : "–";
}

// --- Vehicle card ----------------------------------------------------------

/** Zoom used when starting to follow, unless the user is already closer. */
const FOLLOW_ZOOM = 14;
const FAR_M = 4000;

function startFollowing(): void {
  const position = selectedPosition();
  if (!map || !position) return;
  state.following = true;
  // Zoom around the vehicle, not the mouse, so it stays centered.
  map.scrollZoom.enable({ around: "center" });
  const center = LngLat.convert(onMap(position));
  const zoom = Math.max(map.getZoom(), FOLLOW_ZOOM);
  // One may be passed by at once when going from one to the next.
  if (!touring) preload(center);
  // A long way is flown higher up: sliding along the ground would fetch all the tiles on the way.
  if (map.getCenter().distanceTo(center) > FAR_M) map.flyTo({ center, zoom, duration: 1600 });
  else map.easeTo({ center, zoom, duration: 800 });
  updateVehicleCard();
}

function stopFollowing(): void {
  if (!state.following) return;
  state.following = false;
  map?.scrollZoom.enable();
  updateVehicleCard();
}

/** Called every frame: keeps the followed vehicle in the middle of the map. */
function followSelected(): void {
  if (!state.following || !map) return;
  const position = selectedPosition();
  if (!position) return;
  // Let the initial fly-in and zoom gestures finish before taking over again.
  if (map.isEasing() || map.isZooming() || map.isRotating()) return;
  map.jumpTo({ center: onMap(position) });
}

// --- Ride along ------------------------------------------------------------

let ride: {
  camera: ReturnType<typeof createRideCamera>;
  /** The vehicle's path right now, and the time on that path's clock. */
  travel(): Travel | undefined;
  time(): number;
  colorKey: ColorKey;
  viewBefore: { center: [number, number]; zoom: number; pitch: number; bearing: number };
  startedAt: number;
  /** When the camera first got there; 0 until then. */
  aimedAt: number;
  /** Everything drawn as models in the last frame. */
  cars: PlacedCar[];
  tunnel: ReturnType<typeof createTunnel>;
  /** Makes the tunnel, in the light there is outside. */
  dig: () => ReturnType<typeof createTunnel>;
  /** Whether the camera is in a tunnel, and when it last went through a mouth. */
  below: boolean | null;
  /** Waiting for the last picture of this side of a mouth. */
  crossing: boolean;
  throughAt: number;
} | null = null;

/** Meters around the camera's vehicle where others are drawn as models. */
const CARS_WITHIN_M = 2500;
const SAME_TUNNEL_M = 20;
const RIDE_MAX_PITCH = 85;
/** The sky low down and the ground, as seen from inside a tunnel. */
const OUTSIDE: Record<Light, Outside> = {
  dawn: { sky: [226, 204, 200], ground: [214, 204, 202] },
  day: { sky: [206, 224, 238], ground: [246, 246, 243] },
  dusk: { sky: [92, 78, 104], ground: [62, 56, 70] },
  night: { sky: [27, 31, 46], ground: [14, 14, 15] },
};
/** Longest wait behind the dark for a GPS vehicle's direction. */
const RIDE_WAIT_MS = 25_000;

/**
 * A GPS vehicle's fixes as a path to travel along. With a single fix, or a ship
 * lying still (whose fixes only drift about), the path is a meter long and
 * points the way the vehicle says it's facing.
 */
function trackTravel({ vehicle, path, timestamps, position }: LiveTrack): Travel {
  const still = vehicle.kind === "ship" && vehicle.speed !== null && vehicle.speed < 2;
  if ((path.length < 2 || still) && vehicle.bearing !== null) {
    const rad = (vehicle.bearing * Math.PI) / 180;
    const [lon, lat] = position;
    const behind: [number, number] = [
      lon - Math.sin(rad) / (111_320 * Math.cos((lat * Math.PI) / 180)),
      lat - Math.cos(rad) / 111_320,
    ];
    const end = timestamps[timestamps.length - 1]!;
    return { path: [behind, position], timestamps: [end - 1, end], start: end - 1, end };
  }
  return { path, timestamps, start: timestamps[0]!, end: timestamps[timestamps.length - 1]! };
}

/** The moment a GPS vehicle is drawn at: it waits at its first and latest fix. */
function trackTime(track: LiveTrack): number {
  const { start, end } = trackTravel(track);
  return Math.max(start, Math.min(liveTime(), end));
}

function tripBuild(trip: AnimatedTrip): Build {
  const route = state.network?.routes[trip.route];
  return buildFor(trip.mode, route?.desc ?? "", route?.name ?? "");
}
const trackBuild = ({ vehicle }: LiveTrack): Build =>
  vehicle.kind === "ship" ? shipBuild(vehicle.operator, vehicle.name, vehicle.length) : trainBuild(vehicle.name);

function isNearRide(position: PathPoint | null): boolean {
  if (!position || !map || !ride) return false;
  const travel = ride.travel();
  const here = travel && positionAt(travel, ride.time());
  if (!here) return false;
  return Math.hypot((position[0] - here[0]) * 56_800, (position[1] - here[1]) * 111_320) < CARS_WITHIN_M;
}

/** Whether a bus is inside the rock, in Slussen's terminal. */
const inRock = (kind: Mode | "regional", position: PathPoint | null): boolean => kind === "bus" && position !== null && isDeep(position);

function nearbyCars(): PlacedCar[] {
  const cars: PlacedCar[] = [];
  const ridden = ride?.travel();
  const riddenKind = kindOfRide();
  const add = (travel: Travel, t: number, build: Build, height = 0, kind?: Mode | "regional", sameLine = false) => {
    if (kind && inRock(kind, positionAt(travel, t))) return;
    const placed = placeCars(travel, t, build, height, kind);
    // The ridden train is shown wherever it runs, and so are whole trains it meets
    // in its tunnel. Others go out of sight car by car as they enter theirs.
    const shown = !kind || travel === ridden || !placed.some((car) => isUnderground(kind, car.position))
      || (ridden && kind === riddenKind && placed.every((car) => isAlong(ridden.path, car.position, SAME_TUNNEL_M)));
    for (const car of placed) {
      const settled = ridden && sameLine ? ride!.tunnel.settle(car, ridden, ride!.time()) : null;
      if (settled === "gone") continue;
      if (!settled && ridden && kind === "metro" && riddenKind === "metro" && ride!.tunnel.hides(car, ridden, ride!.time())) continue;
      if (settled) cars.push(settled);
      else if (shown || !isUnderground(kind, car.position)) cars.push(car);
    }
  };
  if (ride?.below && ridden) {
    // Only trains on the same line share its tunnel.
    for (const trip of state.visibleTrips) {
      if (trip.colorKey === ride.colorKey && isNearRide(positionAt(trip, state.simTime))) cars.push(...placeCars(trip, state.simTime, tripBuild(trip), 0, trip.mode));
    }
    return ride.tunnel.place(cars, ridden, ride.time());
  }
  const onRails = state.selected !== null && riddenKind !== "bus" && riddenKind !== "ferry";
  for (const trip of state.visibleTrips) {
    if (isNearRide(positionAt(trip, state.simTime))) add(trip, state.simTime, tripBuild(trip), DECK_M * (ferryAt(trip, state.simTime)?.up ?? 0), trip.mode, onRails && trip.colorKey === ride?.colorKey);
  }
  for (const ferry of ferryDots()) {
    if (isNearRide(positionAt(ferry, state.simTime))) add(ferry, state.simTime, ferry.bus ? BUILDS.roadFerryWithBus : BUILDS.roadFerry);
  }
  for (const track of liveShown()) {
    if (!isNearRide(track.position)) continue;
    add(trackTravel(track), trackTime(track), trackBuild(track), 0, track.vehicle.kind === "train" ? "regional" : undefined);
  }
  return cars;
}

/** From here vehicles are models on the map too, about when the houses have risen. */
const MODELS_FROM_ZOOM = 15.1;
/** Faster than this they'd only flicker by. */
const MODELS_MAX_SPEED = 60;
const MODELS_GROW_MS = 350;
let modelSize = 0;
let modelsAt = 0;

/** What a car on the map belongs to, to open its card. */
type Vehicle = Dot | FerryTrip | LiveTrack;
interface MapCar extends PlacedCar {
  vehicle: Vehicle;
}

/** The vehicles in view close up, as models. Those further off, or in a tunnel, stay dots. */
function modelsInView(dots: Dot[], ferries: FerryTrip[], live: LiveTrack[], zoom: number) {
  const now = performance.now();
  const on = zoom >= MODELS_FROM_ZOOM && state.speed <= MODELS_MAX_SPEED;
  modelSize = Math.min(1, Math.max(0, modelSize + ((on ? 1 : -1) * (now - modelsAt)) / MODELS_GROW_MS));
  modelsAt = now;
  const cars: MapCar[] = [];
  const vehicles = new Set<object>();
  if (!map || modelSize === 0) return { cars, vehicles, size: 0 };

  const { lng, lat } = map.getCenter();
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const metersPerPixel = 39_960 / 2 ** zoom;
  const reach = Math.hypot(width, height) * metersPerPixel * 1.3;
  /** Room for a train whose middle is out of the picture. */
  const margin = 150 / metersPerPixel;
  // Not quite to scale from high up, or the buses would be specks.
  const larger = (most: number) => modelSize * Math.min(most, Math.max(1, 2 ** (16.3 - zoom)));
  const add = (vehicle: Vehicle, position: PathPoint | null, travel: () => Travel, t: number, build: () => Build, up = 0, kind?: Mode | "regional") => {
    if (!position || Math.hypot((position[0] - lng) * 56_800, (position[1] - lat) * 111_320) > reach) return;
    const { x, y } = map!.project(onMap(position));
    if (x < -margin || y < -margin || x > width + margin || y > height + margin) return;
    if (kind && (isUnderground(kind, position) || inRock(kind, position))) return;
    const real = build();
    const placed = placeCars(travel(), t, { ...real, scale: real.scale * larger(real.cars.length > 2 || real.cars[0]!.length > 40 ? 1.25 : 1.7) }, up, kind);
    if (placed.length === 0) return;
    vehicles.add(vehicle);
    for (const car of placed) if (!kind || !isUnderground(kind, car.position)) cars.push({ ...car, vehicle });
  };
  for (const dot of dots) {
    const trip = state.trips.get(dot.id)!;
    add(dot, dot.position, () => trip, state.simTime, () => tripBuild(trip), DECK_M * (ferryAt(trip, state.simTime)?.up ?? 0), dot.mode);
  }
  for (const ferry of ferries) {
    add(ferry, positionAt(ferry, state.simTime), () => ferry, state.simTime, () => (ferry.bus ? BUILDS.roadFerryWithBus : BUILDS.roadFerry));
  }
  for (const track of live) {
    add(track, track.position, () => trackTravel(track), trackTime(track), () => trackBuild(track), 0, track.vehicle.kind === "train" ? "regional" : undefined);
  }
  return { cars, vehicles, size: modelSize };
}

/** Windows are dark in daylight; otherwise the lights are on. */
const GLASS: Record<Theme, [number, number, number]> = {
  light: [44, 54, 66],
  dark: [255, 214, 150],
};

/** The station a train stops at there, for the signs underground. */
function stationNameAt(lon: number, lat: number): string | undefined {
  const bit = MODE_BITS[state.trips.get(state.selected?.id ?? -1)?.mode ?? "rail"];
  let best = { away: 300, name: undefined as string | undefined };
  for (const { position, modes, name } of stationDots) {
    if (!(modes & bit)) continue;
    const away = Math.hypot((position[0] - lon) * 56_800, (position[1] - lat) * 111_320);
    if (away < best.away) best = { away, name };
  }
  return best.name;
}

/** The tunnel around the ridden train, with its stations' signs, when the camera is down there. */
function tunnelLayers() {
  const travel = ride?.below ? ride.travel() : undefined;
  const pieces = ride && travel ? ride.tunnel.pieces(travel, ride.time()) : [];
  return pieces.map((piece, i) => new SimpleMeshLayer<TunnelPiece>({
    id: `tunnel-${i}${piece.picture ? "-signs" : ""}`,
    ...{ beforeId: TUNNEL_TOP },
    data: [piece],
    mesh: piece.mesh,
    ...(piece.picture && { texture: piece.picture }),
    getPosition: (d) => d.position,
    getColor: [255, 255, 255],
    parameters: BOTH_SIDES,
    material: false,
  }));
}

/** The metro's tracks and stations in view, or around the ridden vehicle. */
function metroStations(zoom: number) {
  if (!map) return null;
  const { here, reach } = around(zoom);
  const view = {
    light: state.light,
    zoom,
    center: here,
    reach,
    ride: ride !== null,
    place: ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" },
  };
  const { under, over } = stationLayers(view);
  return { under: [...trackLayers(view), ...under], over };
}

/** The bus stops' poles in view, or around the ridden vehicle. */
function busStopPoles(zoom: number) {
  if (!map || ride?.below || !state.showStations || !state.enabled.has("bus") || (zoom < BUS_STOPS_FROM_ZOOM && !ride)) return [];
  const { here, reach } = around(zoom);
  return busStopLayers({
    light: state.light,
    center: here,
    reach: ride ? 700 : reach,
    // Enlarged like the buses, and a little more to be seen.
    size: 1.5 * (ride ? 1 : Math.min(1.7, Math.max(1, 2 ** (16.3 - zoom)))),
    pickable: !ride,
    place: ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" },
  });
}

const RADIANS = Math.PI / 180;
/** Half of what the map's camera takes in from top to bottom. */
const HALF_VIEW = (36.87 / 2) * RADIANS;
const FARTHEST_M = 5000;

/** What's in the middle: the map's center or the ridden vehicle, and how many meters around it can be seen. */
function around(zoom: number): { here: [number, number]; reach: number } {
  const travel = ride?.travel();
  const at = travel && positionAt(travel, ride!.time());
  const { lng, lat } = map!.getCenter();
  const { clientWidth: width, clientHeight: height } = map!.getContainer();
  // A tilted map shows more the further up in the picture: the top corners are the farthest.
  const pitch = map!.getPitch() * RADIANS;
  const top = Math.min(pitch + HALF_VIEW, 84 * RADIANS);
  const ahead = (height / 2 / Math.tan(HALF_VIEW)) * (Math.cos(pitch) * Math.tan(top) - Math.sin(pitch));
  const aside = ((width / 2) * Math.cos(pitch)) / Math.cos(top);
  const seen = Math.min(FARTHEST_M, (Math.hypot(ahead, aside) * 1.1 * 39_960) / 2 ** zoom);
  return { here: at ? [at[0], at[1]] : [lng, lat], reach: ride ? 1500 : seen };
}

const PORTAL: Record<Light, [number, number, number]> = { dawn: [214, 204, 206], day: [255, 255, 255], dusk: [144, 134, 152], night: [110, 114, 130] };

/** The mouths of the tunnels on the ridden train's way. */
function portalLayers() {
  const travel = ride && !ride.below && state.selected ? ride.travel() : undefined;
  const portals = ride && travel ? ride.tunnel.portals(travel, ride.time()) : [];
  return portals.map((portal, i) => new SimpleMeshLayer<TunnelPiece>({
    id: `portal-${i}`,
    ...{ slot: "middle", beforeId: HOUSES_LAYER },
    data: [portal],
    mesh: portal.mesh,
    parameters: BOTH_SIDES,
    getPosition: ({ position: [lon, lat, up] }) => [lon, lat, up * groundScale()],
    getColor: PORTAL[state.light],
    material: false,
    updateTriggers: { getColor: state.light, getPosition: groundScale() },
  }));
}

/** One set of layers per kind of car, drawn as many times as there are of it. */
function carLayers(cars: PlacedCar[], place: { slot?: string; beforeId?: string }) {
  const byModel = new Map<ModelKey, PlacedCar[]>();
  for (const car of cars) {
    const group = byModel.get(car.model);
    if (group) group.push(car);
    else byModel.set(car.model, [car]);
  }
  const { theme } = state;
  const daylight = !ride?.below && theme === "light";
  return [...byModel].flatMap(([key, data]) => {
    const { body, glass } = getModel(key);
    const part = (name: string, mesh: typeof body, getColor: [number, number, number], lit = true) =>
      new SimpleMeshLayer<PlacedCar>({
        id: `car-${key}-${name}`,
        ...place,
        data,
        pickable: !ride,
        mesh,
        parameters: BOTH_SIDES,
        getPosition: (car) => [...car.position, car.height],
        getOrientation: (car) => [car.pitch, car.yaw, 0],
        getScale: (car) => [car.scale, car.scale, car.scale],
        getColor,
        material: lit ? { ambient: 0.62, diffuse: 0.5, shininess: 24, specularColor: [40, 40, 40] } : false,
        updateTriggers: { getColor: theme },
      });
    return [
      part("body", body, daylight ? [255, 255, 255] : [224, 226, 236]),
      // Lit windows glow evenly; daylight falls on dark ones.
      part("glass", glass, GLASS[daylight ? theme : "dark"], daylight),
    ];
  });
}

const IN_ROCK = "Bussen är i Slussens terminal, inne i berget.";

function startRide(): void {
  const position = selectedPosition();
  if (!map || ride || !position) return;
  if (inRock(kindOfRide() ?? "rail", position)) {
    setNote(IN_ROCK, { ms: 6000 });
    return;
  }
  const { selected, liveSelected } = state;
  const trip = selected && state.trips.get(selected.id);
  const track = liveSelected ? tracks.get(liveSelected) : undefined;
  const ferry = selectedFerry();
  const build = trip ? tripBuild(trip) : track ? trackBuild(track) : BUILDS.roadFerry;
  const { lng, lat } = map.getCenter();
  preload(LngLat.convert(onMap(position)));
  stopFollowing();
  hideLate();
  setNote(null);
  // Faster than this is a blur, and the ride is over in moments.
  if (state.speed > 10) setSpeed(1);
  if (state.paused) togglePause();
  // Again when the light changes, for the view out of its mouths.
  const dig = () => createTunnel(trainLength(build), color(state.theme, trip?.colorKey ?? "regional"), OUTSIDE[state.light], trip?.mode === "metro", stationNameAt);
  ride = {
    camera: createRideCamera(map, build, trip?.mode ?? (track?.vehicle.kind === "train" ? "regional" : undefined)),
    // Undefined once a GPS vehicle has left the feed.
    travel: () => trip ?? (ferry && selectedFerry()) ?? (track && tracks.get(track.vehicle.id) === track ? trackTravel(track) : undefined),
    time: () => (track ? trackTime(track) : state.simTime),
    colorKey: trip?.colorKey ?? (track ? LIVE_STYLE[track.vehicle.kind].colorKey : "roadFerry"),
    viewBefore: { center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
    startedAt: performance.now(),
    aimedAt: 0,
    cars: [],
    tunnel: dig(),
    dig,
    below: null,
    crossing: false,
    throughAt: 0,
  };
  els.film.hidden = false;
  els.film.dataset.mode = "ride";
  els.filmDark.dataset.on = "";
  document.documentElement.dataset.film = "";
  filmCaption = rideCaption;
  morph(els.filmCaption, rideCaption());
  delete els.filmCaption.dataset.hidden;
  els.filmExit.focus({ preventScroll: true });
  showFilmControls();
}

/** Puts the map's next picture on top of it, to fade over to what comes after. */
function keepNextPicture(map: MapboxMap, canvas: HTMLCanvasElement, then: () => void): void {
  // Copied as soon as it's drawn, since the picture isn't kept between frames.
  map.once("render", () => {
    const picture = map.getCanvas();
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext("2d")!.drawImage(picture, 0, 0);
    canvas.dataset.on = "";
    then();
  });
  map.triggerRepaint();
}

/**
 * Moves the camera behind the ridden vehicle. It goes through a tunnel's mouth
 * after the train, and the two scenes, which are seen from the same place, fade
 * into each other there.
 */
function moveRideCamera(map: MapboxMap, travel: Travel, dt: number): boolean {
  if (!ride) return false;
  const { camera, tunnel } = ride;
  const onRails = state.selected !== null && kindOfRide() !== "bus" && kindOfRide() !== "ferry";
  const below = onRails && (tunnel.pose(travel, ride.time(), 0, 1)?.below ?? false);
  if (ride.below === null) ride.below = below;
  else if (below !== ride.below && !ride.crossing) {
    const crossing = ride;
    crossing.crossing = true;
    keepNextPicture(map, els.filmLast, () => {
      crossing.crossing = false;
      crossing.below = !crossing.below;
      crossing.throughAt = performance.now();
    });
  }
  darkness.on = ride.below;
  return camera.frame(travel, ride.time(), dt, ridesFerry(),
    (look, distance) => (onRails ? tunnel.pose(travel, ride!.time(), look, distance) : null), (distance) => (ride!.below ? tunnel.rise(travel, ride!.time(), distance) : 0));
}

/** Whether the ridden vehicle is a bus on a ferry. */
function ridesFerry(): boolean {
  const trip = ride && state.selected ? state.trips.get(state.selected.id) : undefined;
  return trip !== undefined && ferryAt(trip, state.simTime)?.waiting === false;
}

/** What is being ridden, as far as tracks go: an SL mode, or a train of another operator. */
function kindOfRide(): Mode | "regional" | undefined {
  if (state.selected) return state.trips.get(state.selected.id)?.mode;
  return state.liveSelected && tracks.get(state.liveSelected)?.vehicle.kind === "train" ? "regional" : undefined;
}

/** Leaves out houses standing on the ridden vehicle's way. Where it's in a tunnel they stay. */
function makeWayForRide(map: MapboxMap): void {
  const travel = ride?.travel();
  if (!travel) return;
  const kind = kindOfRide();
  const stretches: [number, number][][] = [[]];
  for (const point of travel.path) {
    if (kind && isUnderground(kind, point)) stretches.push([]);
    else stretches.at(-1)!.push(onMap(point));
  }
  // Buses keep to their streets, but the timetable's line can graze a corner.
  clearTrack(map, stretches, kind === undefined || kind === "bus" || kind === "ferry" ? 3 : 9);
}

function rideFrame(dt: number): void {
  if (!ride || !map) return;
  // The camera moves once the picture has faded, and shows when the map has loaded.
  const since = performance.now() - ride.startedAt;
  if (since < 700) return;
  if (map.getMaxPitch() !== RIDE_MAX_PITCH) {
    map.setMaxPitch(RIDE_MAX_PITCH);
    makeWayForRide(map);
  }
  const travel = ride.travel();
  if (travel && travel.path.length >= 2) ride.aimedAt ||= performance.now();
  // A GPS vehicle new to the map has one fix, and no direction until the next.
  if (travel && travel.path.length < 2 && since < RIDE_WAIT_MS) return;
  if (travel && inRock(kindOfRide() ?? "rail", positionAt(travel, ride.time()))) {
    stopRide();
    setNote(IN_ROCK, { ms: 6000 });
    return;
  }
  const running = travel && moveRideCamera(map, travel, dt);
  if (!running) {
    const live = state.liveSelected !== null;
    stopRide();
    setNote(live ? "Ingen ny position har kommit in." : "Turen är slut.", { ms: 5000 });
    return;
  }
  if ("on" in els.filmLast.dataset && performance.now() > ride.throughAt) delete els.filmLast.dataset.on;
  if ("on" in els.filmDark.dataset && map.getPitch() > MAX_PITCH && (ride.below || map.areTilesLoaded() || performance.now() - ride.aimedAt > 4000)) delete els.filmDark.dataset.on;
}

function stopRide(): void {
  if (!ride || !map) return;
  const { viewBefore } = ride;
  ride = null;
  darkness.on = false;
  hideFilmCaption();
  delete els.film.dataset.mode;
  delete els.filmDark.dataset.on;
  delete els.filmLast.dataset.on;
  delete document.documentElement.dataset.film;
  els.film.hidden = true;
  if (document.fullscreenElement) void document.exitFullscreen();
  // Down to a pitch the map allows before the limit comes back.
  map.jumpTo({ pitch: Math.min(map.getPitch(), MAX_PITCH) });
  map.setMaxPitch(MAX_PITCH);
  clearTrack(map, null);
  padMap(false);
  // Out again, but to where the vehicle has got to.
  map.flyTo({ ...viewBefore, center: onMap(selectedPosition() ?? viewBefore.center), duration: 1800 });
  els.vehicle.querySelector<HTMLElement>(".vehicle__ride")?.focus({ preventScroll: true });
}

/** Line, destination, next stop and speed. */
function rideCaption(): string {
  const travel = ride?.travel();
  if (!ride || !travel) return "";
  let badge = "";
  let title = "";
  let sub = "";
  const details = state.selected?.details;
  const trip = state.selected ? state.trips.get(state.selected.id) : undefined;
  const ferry = selectedFerry();
  const vehicle = state.liveSelected ? tracks.get(state.liveSelected)?.vehicle : undefined;
  // GPS vehicles report their own speed.
  const speed = `${Math.round(vehicle?.speed ?? speedAt(travel, ride.time()) * 3.6)} km/h`;
  if (trip) {
    badge = state.network?.routes[trip.route]?.name ?? "";
    title = details ? `mot ${details.headsign}` : MODES[trip.mode].label;
    const t = timetableTime(trip, state.simTime) - trip.delay;
    const next = details?.calls.find((c) => c.departure >= t);
    if (next) {
      const minutes = Math.round((actualTime(trip, next.arrival + trip.delay) - state.simTime) / 60);
      const ferry = ferryAt(trip, state.simTime);
      const depth = Math.round(depthAt(trip, state.simTime));
      sub = ferry ? `${ferry.waiting ? "Väntar på" : "Ombord på"} ${ferry.ferry}` : next.arrival <= t ? `Vid ${next.name}` : `${next.name} ${minutes < 1 ? "strax" : `om ${minutes} min`}`;
      if (depth >= 3) sub += `, ${depth} m under marken`;
    }
  } else if (ferry) {
    title = ferry.route;
    sub = `${ferry.from} → ${ferry.to}`;
  } else if (vehicle) {
    title = vehicle.name;
    sub = travel.path.length < 2 ? "Väntar på nästa position…" : vehicle.to ? `mot ${vehicle.to}` : vehicle.operator;
  }
  const tile = badge ? `<span class="vehicle__badge" style="${badgeStyle(color(state.theme, ride.colorKey))}">${escapeHtml(badge)}</span>` : "";
  return `${tile}<strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span><em>${speed}</em>`;
}

/** Dragging looks around; let go and the view swings back to the front. */
function setupRideLook(): void {
  let lastX: number | null = null;
  els.film.addEventListener("pointerdown", (e) => {
    if (!ride || (e.target as Element).closest("button")) return;
    lastX = e.clientX;
    els.film.setPointerCapture(e.pointerId);
    ride.camera.setDragging(true);
  });
  els.film.addEventListener("pointermove", (e) => {
    if (!ride || lastX === null) return;
    ride.camera.turn(((lastX - e.clientX) / window.innerWidth) * 2.6);
    lastX = e.clientX;
  });
  const release = () => {
    lastX = null;
    ride?.camera.setDragging(false);
  };
  els.film.addEventListener("pointerup", release);
  els.film.addEventListener("pointercancel", release);
}

/** Clears whatever is selected, ready for something else (or nothing). */
function deselect(): void {
  if (!touring) tour = null;
  state.selected = null;
  state.station = null;
  state.liveSelected = null;
  state.ferrySelected = null;
  state.about = false;
  state.alertsOpen = false;
  setHash("hallplats", null);
  stopFollowing();
}

// --- One vehicle after another ---------------------------------------------

/** A kind of vehicle as the menu has them, in the singular. */
type Kind = Mode | OtherRow["kind"];
interface Out {
  id: string;
  position: PathPoint;
}

/** The vehicles of a kind that are out now, shown or not. */
function vehiclesOut(kind: Kind): Out[] {
  if (kind === "regional" || kind === "ship") {
    if (!state.live) return [];
    return [...tracks.values()].filter((t) => (t.vehicle.kind === "ship") === (kind === "ship")).map((t) => ({ id: t.vehicle.id, position: t.position }));
  }
  const trips = kind === "roadFerry"
    ? state.ferries
    : [...state.trips.values()].filter((t) => t.mode === kind && !state.canceled.has(t.id));
  return trips.flatMap((trip) => {
    const position = positionAt(trip, state.simTime);
    return position ? [{ id: String(trip.id), position }] : [];
  });
}

function selectedOut(): { kind: Kind; id: string } | null {
  if (state.selected) {
    const trip = state.trips.get(state.selected.id);
    return trip ? { kind: trip.mode, id: String(trip.id) } : null;
  }
  if (state.liveSelected) return { kind: state.liveSelected.startsWith("ship:") ? "ship" : "regional", id: state.liveSelected };
  return state.ferrySelected === null ? null : { kind: "roadFerry", id: String(state.ferrySelected) };
}

function takeNearest(list: Out[], [lon, lat]: PathPoint | [number, number]): Out | undefined {
  const away = ({ position }: Out) => Math.hypot((position[0] - lon) * 0.51, position[1] - lat);
  let best = 0;
  for (let i = 1; i < list.length; i++) if (away(list[i]!) < away(list[best]!)) best = i;
  return list.splice(best, 1)[0];
}

/** The order the card's arrows go in: from the vehicle picked to the nearest, on to the nearest left, and so on. */
let tour: { kind: Kind; ids: string[] } | null = null;
let touring = false;

function tourFrom({ kind, id }: { kind: Kind; id: string }): string[] {
  const out = vehiclesOut(kind);
  if (tour?.kind !== kind || !tour.ids.includes(id)) {
    const ids = [id];
    let at = out.find((v) => v.id === id)?.position;
    const left = out.filter((v) => v.id !== id);
    while (at && left.length) {
      const next = takeNearest(left, at)!;
      ids.push(next.id);
      at = next.position;
    }
    tour = { kind, ids };
  }
  // Some have arrived since, and others have set off.
  const now = new Set(out.map((v) => v.id));
  tour.ids = tour.ids.filter((other) => other === id || now.delete(other));
  now.delete(id);
  tour.ids.push(...now);
  return tour.ids;
}

/** Selects a vehicle and follows it, switching its kind on if it was off. */
function openOut(kind: Kind, id: string): void {
  if (kind === "regional" || kind === "ship" || kind === "roadFerry") {
    const row = OTHER_ROWS.find((r) => r.kind === kind)!;
    if (!row.get()) row.row?.querySelector<HTMLElement>(".chip")?.click();
    if (kind === "roadFerry") selectFerry(Number(id));
    else selectLive(id);
    startFollowing();
  } else {
    openVehicle(Number(id));
  }
}

/** The one before or after the vehicle on the card. */
function step(by: 1 | -1): void {
  const from = selectedOut();
  if (!from) return;
  const ids = tourFrom(from);
  const next = ids[(ids.indexOf(from.id) + by + ids.length) % ids.length]!;
  if (next === from.id) return;
  touring = true;
  openOut(from.kind, next);
  touring = false;
}

/** What a click on a kind in the menu does: goes to the nearest one, and with one open to the next. */
async function openKind(kind: Kind): Promise<void> {
  if (!map) return;
  if (smallScreen.matches) setSidebarOpen(false);
  if (selectedOut()?.kind === kind) return step(1);
  if (kind === "regional" || kind === "ship") {
    if (!state.live) return setNote("De här syns bara live.", { ms: 5000 });
    const row = OTHER_ROWS.find((r) => r.kind === kind)!;
    if (!row.get()) row.row?.querySelector<HTMLElement>(".chip")?.click();
    if (!vehiclesOut(kind).length) await refreshLive();
  }
  const nearest = takeNearest(vehiclesOut(kind), map.getCenter().toArray() as [number, number]);
  if (nearest) openOut(kind, nearest.id);
  else setNote("Ingen sådan är ute just nu.", { ms: 5000 });
}

/** The card's top row, with the arrows; always in the same place, so you can keep clicking. */
function stepperHtml(): string {
  const from = selectedOut();
  if (!from) return "";
  const ids = tourFrom(from);
  const name = KINDS[from.kind].replace(/^\S+ /, "");
  const arrow = (by: -1 | 1, label: string, path: string) =>
    `<button class="icon-button stepper__step" type="button" data-step="${by}" aria-label="${label}" title="${label}"${ids.length < 2 ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" /></svg></button>`;
  return `<div class="stepper" role="group" aria-label="Bläddra">
      ${arrow(-1, "Förra", "M15 5l-7 7 7 7")}
      <span>${name[0]!.toUpperCase()}${name.slice(1)} <b role="status">${ids.indexOf(from.id) + 1}</b> av ${ids.length.toLocaleString("sv-SE")}</span>
      ${arrow(1, "Nästa", "M9 5l7 7-7 7")}
    </div>`;
}

/** What had focus before the card opened, to return to when it closes. */
let focusBefore: HTMLElement | null = null;

/** Renders a newly opened card and moves focus to its title, so it's read out. */
function openCard(): void {
  dismissHint();
  const active = document.activeElement as HTMLElement | null;
  if (!els.vehicle.contains(active)) focusBefore = active;
  els.vehicle.scrollTop = 0;
  updateVehicleCard();
  document.getElementById("card-title")?.focus({ preventScroll: true });
}

function closeCard(): void {
  if (els.vehicle.hidden) return;
  const hadFocus = els.vehicle.contains(document.activeElement);
  els.vehicle.hidden = true;
  lastCardHtml = "";
  if (hadFocus) (focusBefore?.isConnected && focusBefore !== document.body ? focusBefore : map?.getCanvas())?.focus({ preventScroll: true });
  focusBefore = null;
}

function openAbout(): void {
  deselect();
  state.about = true;
  openCard();
}

/** Opens what a search hit stands for: the station, or the line's vehicle nearest the map's center. */
function openHit(hit: SearchHit): void {
  if (hit.kind === "station") return void openStation(hit.id);
  openLine(hit.routes, hit.label);
}

function openStation(id: number): void {
  const station = stationDots[id];
  if (!station || !map) return;
  preload(LngLat.convert(station.position));
  map.flyTo({ center: station.position, zoom: Math.max(map.getZoom(), STATION_VIEW_ZOOM), duration: 1400 });
  void selectStation(id);
}

function openLine(routes: Set<number>, label: string): void {
  if (!map) return;
  const center = map.getCenter();
  let nearest: { id: number; distance: number } | null = null;
  for (const trip of state.trips.values()) {
    if (!routes.has(trip.route) || state.canceled.has(trip.id)) continue;
    const position = positionAt(trip, state.simTime);
    if (!position) continue;
    const distance = Math.hypot((position[0] - center.lng) * 0.51, position[1] - center.lat);
    if (!nearest || distance < nearest.distance) nearest = { id: trip.id, distance };
  }
  if (nearest) openVehicle(nearest.id);
  else setNote(`${label} har inga fordon ute just nu.`, { ms: 5000 });
}

/** Selects a vehicle and follows it, switching its mode on if it was off. */
function openVehicle(id: number): void {
  const trip = state.trips.get(id);
  if (!trip) return;
  if (!state.enabled.has(trip.mode)) modeRows.get(trip.mode)?.querySelector<HTMLElement>(".chip")?.click();
  void selectTrip(id);
  startFollowing();
}

/** The figures in the sidebar lead to what they're about. */
async function openStat(target: StatTarget): Promise<void> {
  const network = state.network;
  if (!network) return;
  if (smallScreen.matches) setSidebarOpen(false);
  if (target === "late") {
    if (state.showLate) hideLate();
    else await showLate();
    return;
  }
  hideLate();
  if (target === "peak") {
    void selectTrip(null);
    jumpTo(network.stats.peak.time);
    map?.easeTo({ ...START_VIEW, duration: 900 });
  } else if (target === "replay") {
    map?.easeTo({ ...START_VIEW, duration: 900 });
    startReplay();
  } else if (target === "network") {
    void selectTrip(null);
    map?.fitBounds(networkBounds(network), { pitch: 0, bearing: 0, padding: { top: 80, right: 40, bottom: 150, left: 40 }, duration: 1800 });
    const { distanceKm, trips } = network.stats;
    setNote(`${trips.toLocaleString("sv-SE")} turer kör ${distanceKm.toLocaleString("sv-SE")} km på ett dygn.`, { ms: 7000 });
  } else if (target === "longest") {
    const { trip: id, start } = network.stats.longestTrip;
    const running = state.trips.get(id);
    if (!running || !positionAt(running, state.simTime)) {
      // It runs at another time of day: go there, just after it has set off.
      jumpTo(start + 5 * 60);
      setNote(`Turen avgår ${formatHm(start)}.`, { ms: 6000 });
    }
    await openWhenLoaded(id);
  } else if (target === "station") {
    openStation(network.stats.busiestStation.id);
  } else if (target === "line") {
    const { name, mode } = network.routes[network.stats.busiestLine.route]!;
    const routes = network.routes.flatMap((r, i) => (r.name === name && r.mode === mode ? [i] : []));
    openLine(new Set(routes), `Linje ${name}`);
  } else {
    const id = state.realtime?.latest?.trip;
    if (id === undefined) return;
    goLiveAgain();
    await openWhenLoaded(id);
  }
}

/** Follows a vehicle whose trip may still be on its way from the server. */
async function openWhenLoaded(id: number): Promise<void> {
  for (let i = 0; i < 40 && !state.trips.has(id); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  const trip = state.trips.get(id);
  if (trip && positionAt(trip, state.simTime)) openVehicle(id);
  else setNote("Det fordonet är inte ute just nu.", { ms: 5000 });
}

/** The box around today's stations, south-west to north-east, without the few most remote. */
function networkBounds(network: Network): [[number, number], [number, number]] {
  const edges = (values: number[]) => {
    values.sort((a, b) => a - b);
    const cut = Math.floor(values.length * 0.01);
    return [values[cut]!, values[values.length - 1 - cut]!] as const;
  };
  const [west, east] = edges(network.stations.map((s) => s.lon));
  const [south, north] = edges(network.stations.map((s) => s.lat));
  return [[west, south], [east, north]];
}

async function selectTrip(id: number | null): Promise<void> {
  if (id !== null && state.selected?.id === id) return;
  deselect();
  if (id === null) {
    updateVehicleCard();
    return;
  }
  state.selected = { id, details: null };
  openCard();
  await loadSelected();
}

async function selectStation(id: number): Promise<void> {
  if (state.station?.id === id) return;
  deselect();
  state.station = { id, details: null };
  setHash("hallplats", stationDots[id]?.name ?? null);
  openCard();
  await loadSelected();
}

/** Fetches the details of the selected vehicle or station; also what "Försök igen" does. */
async function loadSelected(): Promise<void> {
  const { selected, station } = state;
  const target = selected ?? station;
  if (!target) return;
  target.failed = false;
  updateVehicleCard();
  try {
    // Details from a different day's network are ignored (see switchNetwork).
    if (selected) {
      const details = await fetchTripDetails(selected.id);
      if (details.serviceDate === state.network?.serviceDate) selected.details = details;
    } else if (station) {
      const details = await fetchStation(station.id);
      if (details.serviceDate === state.network?.serviceDate) station.details = details;
    }
  } catch (err) {
    console.error(err);
    target.failed = true;
  }
  updateVehicleCard();
}

function selectLive(id: string): void {
  if (state.liveSelected === id) return;
  deselect();
  state.liveSelected = id;
  openCard();
}

function selectFerry(id: number): void {
  if (state.ferrySelected === id) return;
  deselect();
  state.ferrySelected = id;
  openCard();
}

let lastCardHtml = "";

/** Opens the card of whatever was clicked, a dot or a model. */
function selectVehicle(vehicle: Vehicle): void {
  if ("vehicle" in vehicle) selectLive(vehicle.vehicle.id);
  else if ("mode" in vehicle) void selectTrip(vehicle.id);
  else selectFerry(vehicle.id);
}

function showCard(html: string): void {
  if (html !== lastCardHtml) {
    morph(els.vehicle, html);
    lastCardHtml = html;
  }
  els.vehicle.hidden = false;
}

function updateStationCard(): void {
  const { id, details, failed } = state.station!;
  if (!details || !state.network) {
    showCard(cardHeader(STATION_BADGE, stationDots[id]?.name ?? "", failed ? "" : "Laddar…") + (failed ? CARD_ERROR : ""));
    return;
  }
  showCard(stationCardHtml(
    details,
    state.network.routes,
    state.theme,
    state.simTime,
    (trip) => state.trips.has(trip),
    realtime,
    cardAlertsHtml(state.alerts.filter((a) => a.stations.includes(id)), state.alertsOpen, state.expandedAlerts),
  ));
}

/** Renders the info card for the selected vehicle or station; cheap to call often. */
function updateVehicleCard(): void {
  if (state.about) {
    showCard(ABOUT_HTML);
    return;
  }
  if (state.station) {
    updateStationCard();
    return;
  }
  if (state.liveSelected) {
    const found = state.live ? tracks.get(state.liveSelected) : undefined;
    const track = found && liveKindShown(found.vehicle.kind) ? found : undefined;
    if (track) {
      const badge = badgeStyle(color(state.theme, LIVE_STYLE[track.vehicle.kind].colorKey));
      showCard(stepperHtml() + liveCardHtml(track.vehicle, badge, state.following));
      return;
    }
    // Gone from the feed, or live mode left.
    state.liveSelected = null;
    stopFollowing();
  }
  if (state.ferrySelected !== null) {
    const trip = selectedFerry();
    if (trip && state.showFerries && trip.start <= state.simTime && state.simTime <= trip.end + 60) {
      showCard(stepperHtml() + ferryCardHtml(trip, badgeStyle(color(state.theme, "roadFerry")), state.following, state.simTime));
      return;
    }
    // The crossing is over.
    state.ferrySelected = null;
    stopFollowing();
  }
  const selected = state.selected;
  const trip = selected ? state.trips.get(selected.id) : undefined;
  // Close the card once the trip has ended (or been dropped after a time jump).
  if (selected && (!trip || state.simTime > trip.end + 60)) {
    state.selected = null;
    stopFollowing();
  }

  if (!state.selected || !trip) {
    closeCard();
    return;
  }

  const { details, failed } = state.selected;
  const rgb = color(state.theme, trip.colorKey).join(",");
  const badge = badgeStyle(color(state.theme, trip.colorKey));

  let html: string;
  if (!details) {
    const name = state.network?.routes[trip.route]?.name ?? "";
    html = cardHeader(`<span class="vehicle__badge" style="${badge}">${escapeHtml(name)}</span>`, MODES[trip.mode].label, failed ? "" : "Laddar…")
      + (failed ? CARD_ERROR : "");
  } else {
    const { route, headsign, calls } = details;
    const desc = route.desc ? route.desc[0]!.toUpperCase() + route.desc.slice(1) : "";
    const modeLabel = desc || MODES[route.mode].label;
    const hasRealtime = state.delays.has(trip.id);
    // Calls are timetable times; compare them with the time the vehicle is "at".
    const t = timetableTime(trip, state.simTime) - trip.delay;
    const nextIndex = Math.max(0, calls.findIndex((c) => c.departure >= t));
    const next = calls[nextIndex]!;
    const atStop = next.arrival <= t;
    const minutes = Math.max(0, Math.round((actualTime(trip, next.arrival + trip.delay) - state.simTime) / 60));
    const ferry = ferryAt(trip, state.simTime);
    const status = ferry
      ? `${ferry.waiting ? "Väntar på" : "Ombord på"} <strong>${escapeHtml(ferry.ferry)}</strong>`
      : atStop
      ? `Vid <strong>${escapeHtml(next.name)}</strong>`
      : `Nästa <strong>${escapeHtml(next.name)}</strong>
         <span class="vehicle__eta">${minutes === 0 ? "Nu" : `om ${minutes} min`}</span>`;
    const upcoming = calls
      .slice(nextIndex, nextIndex + 6)
      .map((c) => `<li><time>${formatHm(actualTime(trip, c.arrival + trip.delay))}</time><span>${escapeHtml(c.name)}</span></li>`)
      .join("");
    const remaining = calls.length - nextIndex - 6;
    const first = calls[0]!;
    const last = calls[calls.length - 1]!;

    const about = `<span>${escapeHtml(modeLabel)}</span> ${hasRealtime ? delayBadge(trip.delay) : ""}`;
    html = `${cardHeader(`<span class="vehicle__badge" style="${badge}">${escapeHtml(route.name)}</span>`, `mot ${headsign}`, about)}
      ${cardAlertsHtml(
        // The trip's own alerts, and acute ones for its line; planned changes such as
        // elevator work belong to the station card.
        state.alerts.filter((a) => a.trips.includes(trip.id) || (a.acute && a.routes.includes(trip.route))),
        state.alertsOpen,
        state.expandedAlerts,
      )}
      <div class="vehicle__status">${status}</div>
      ${followButton(state.following)}
      <ol class="vehicle__stops" style="--c: rgb(${rgb})">${upcoming}</ol>
      ${remaining > 0 ? `<div class="vehicle__more">+ ${remaining} hållplatser till</div>` : ""}
      <footer class="vehicle__foot">
        ${escapeHtml(first.name)} ${formatHm(first.departure)} → ${escapeHtml(last.name)} ${formatHm(last.arrival)}
        enligt tidtabell${hasRealtime ? ", övriga tider i realtid" : ""}
      </footer>`;
  }

  showCard(stepperHtml() + html);
}

// While the server builds a new day's network (a minute or so after a fresh
// timetable download) it doesn't answer yet, so the first load keeps trying.
const NETWORK_RETRY_MS = 5000;

async function fetchNetworkPatiently(): Promise<Network> {
  for (;;) {
    try {
      return (await Promise.all([fetchNetwork(), loadBridges(), loadTunnels(), loadStations(), loadQuays(), loadRocks()]))[0];
    } catch (err) {
      console.error(err);
      els.loading.querySelector("span")!.textContent = "Servern hämtar dagens tidtabell, det kan ta en minut…";
      await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_MS));
    }
  }
}

let revealed = false;

function hideLoading(): void {
  els.loading.classList.add("is-hidden");
  // Not before, or it would hold up the start.
  if (!revealed && map) startPreloading(map);
  revealed = true;
}

// --- Film mode -------------------------------------------------------------

let film: ReturnType<typeof createFilm> | null = null;
/** The view to come back to. */
let viewBeforeFilm: { center: [number, number]; zoom: number; pitch: number; bearing: number } | null = null;
/** The vehicle in the picture, ringed on the map. */
let filmSubject: Subject | null = null;
/** The caption's current HTML; null while there is none. Also tells one shot's from the next. */
let filmCaption: (() => string) | null = null;
let filmControlsTimer: ReturnType<typeof setTimeout> | undefined;
let wakeLock: { release(): Promise<void> } | null = null;

// Only vehicles around the city: far out there is little to see around them.
const FILM_AREA_DEG = 0.14;

/** Vehicles the camera may follow, among the modes switched on. */
function filmSubjects(): Subject[] {
  const near = (p: PathPoint | null) =>
    p !== null && Math.hypot((p[0] - START_VIEW.center[0]) * 0.51, p[1] - START_VIEW.center[1]) < FILM_AREA_DEG;
  const subjects: Subject[] = [];
  for (const trip of state.visibleTrips) {
    // Long enough left for a shot.
    const position = positionAt(trip, state.simTime);
    if (!near(position) || !positionAt(trip, state.simTime + 30) || inRock(trip.mode, position)) continue;
    subjects.push({
      group: trip.mode,
      colorKey: trip.colorKey,
      position: (ahead = 0) => positionAt(trip, state.simTime + ahead),
      caption: async () => {
        const name = state.network?.routes[trip.route]?.name ?? "";
        const { headsign, calls } = await fetchTripDetails(trip.id);
        return () => {
          const next = calls.find((c) => c.departure >= timetableTime(trip, state.simTime) - trip.delay);
          const { label } = MODES[trip.mode];
          return { badge: name, title: `mot ${headsign}`, sub: next ? `${label}, nästa ${next.name}` : label };
        };
      },
    });
  }
  for (const ferry of ferryDots()) {
    if (!near(positionAt(ferry, state.simTime)) || !positionAt(ferry, state.simTime + 30)) continue;
    subjects.push({
      group: "roadFerry",
      colorKey: "roadFerry",
      position: (ahead = 0) => positionAt(ferry, state.simTime + ahead),
      caption: async () => () => ({ badge: "", title: ferry.route, sub: `${ferry.from} → ${ferry.to}` }),
    });
  }
  return subjects;
}

/** Shows what's in the picture: the vehicle, or the time and how much is moving. */
async function showFilmCaption(subject: Subject | null): Promise<void> {
  let caption = () =>
    `<strong>${formatHm(state.simTime)}</strong><span>${els.total.textContent} fordon rör sig genom Stockholm</span>`;
  if (subject) {
    try {
      const current = await subject.caption();
      const style = badgeStyle(color(state.theme, subject.colorKey));
      caption = () => {
        const { badge, title, sub } = current();
        const tile = badge ? `<span class="vehicle__badge" style="${style}">${escapeHtml(badge)}</span>` : "";
        return `${tile}<strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span>`;
      };
    } catch (err) {
      console.error(err);
      return;
    }
  }
  // Another cut may have come while the details were on their way.
  if (filmSubject !== subject || !film?.running) return;
  filmCaption = caption;
  morph(els.filmCaption, caption());
  delete els.filmCaption.dataset.hidden;
}

function hideFilmCaption(): void {
  filmCaption = null;
  els.filmCaption.dataset.hidden = "";
}

/** The buttons (and the pointer) appear when the mouse moves and leave again. */
function showFilmControls(): void {
  els.film.dataset.controls = "";
  clearTimeout(filmControlsTimer);
  filmControlsTimer = setTimeout(() => {
    // Keyboard users keep the button they've moved to.
    if (!els.film.querySelector(":focus-visible")) delete els.film.dataset.controls;
  }, 2500);
}

function startFilm(): void {
  if (!map || !state.network || film?.running || ride) return;
  dismissHint();
  hideLate();
  setNote(null);
  void selectTrip(null);
  endReplay();
  // Real speed: any faster and the ride turns into a blur.
  state.speed = 1;
  state.paused = false;
  updateControls();
  const { lng, lat } = map.getCenter();
  viewBeforeFilm = { center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
  film ??= createFilm({
    map,
    subjects: filmSubjects,
    onShot: (subject) => {
      filmSubject = subject;
      void showFilmCaption(subject);
    },
    setDark: (dark) => {
      els.filmDark.toggleAttribute("data-on", dark);
      if (dark) hideFilmCaption();
    },
    still: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  });
  els.film.hidden = false;
  document.documentElement.dataset.film = "";
  film.start(performance.now());
  els.filmExit.focus({ preventScroll: true });
  showFilmControls();
  // Keeps the screen on where the browser allows it (only over HTTPS).
  void (navigator as { wakeLock?: { request(type: "screen"): Promise<typeof wakeLock> } }).wakeLock
    ?.request("screen").then((lock) => (wakeLock = lock)).catch(() => {});
}

function stopFilm(): void {
  if (!film?.running) return;
  film.stop();
  filmSubject = null;
  hideFilmCaption();
  delete document.documentElement.dataset.film;
  els.film.hidden = true;
  if (document.fullscreenElement) void document.exitFullscreen();
  void wakeLock?.release();
  wakeLock = null;
  padMap(false);
  if (viewBeforeFilm) map?.flyTo({ ...viewBeforeFilm, duration: 1800 });
  els.filmOpen.focus({ preventScroll: true });
}

/** Milliseconds between pictures while nothing on the map moves enough to need every one. */
function restBetween(map: MapboxMap): number {
  if (map.isMoving() || ride || film?.running || state.following || state.scrubbing) return 0;
  // The ground rises, or the models grow out of their dots.
  if ((groundScale() !== 0 && groundScale() !== 1) || (modelSize !== 0 && modelSize !== 1)) return 0;
  if (state.paused && !state.live) return 95;
  // From this far a vehicle takes several pictures to move a pixel.
  return state.speed <= 1 && map.getZoom() < 14 ? 30 : 0;
}

// --- Main loop -------------------------------------------------------------

async function main(): Promise<void> {
  buildModeList();
  buildMapOptions();
  setupControls(() => map);
  applyTheme(null);

  limitPixels();
  // Half as many otherwise, whatever the computer has.
  if (navigator.hardwareConcurrency >= 8 && !window.matchMedia("(pointer: coarse)").matches) setWorkerCount(4);
  setAccessToken(import.meta.env.VITE_MAPBOX_TOKEN);
  map = new MapboxMap({
    container: "map",
    style: STYLE,
    config: { basemap: basemapConfig(state.light) },
    language: "sv",
    ...START_VIEW,
    maxPitch: MAX_PITCH,
    antialias: true,
    // The view is kept in the address, so it can be shared.
    hash: "karta",
    locale: { "Map.Title": "Karta över Stockholms kollektivtrafik", "AttributionControl.ToggleAttribution": "Visa eller dölj kartans källor" },
    attributionControl: false,
  });
  map.addControl(new AttributionControl({ compact: true }));
  const loadedMap = map;
  if (state.showGround) warmGround(loadedMap.getCenter());
  const sharedView = hashValue("karta") !== null;
  padMap(false);

  const [network] = await Promise.all([
    fetchNetworkPatiently().then((fetched) => {
      useShapes(fetched);
      if (state.showGround) updateGround(loadedMap, true);
      return fetched;
    }),
    new Promise<void>((resolve) => loadedMap.once("load", () => resolve())),
  ]);
  // Not the style's globe, whose curve our layers would follow differently from the map.
  loadedMap.setProjection("mercator");
  // Standard draws without perspective from straight above, where our models would end up under the ground.
  loadedMap.setCamera({ "camera-projection": "perspective" });
  buildCity(loadedMap, state.showGround);
  clearStations(loadedMap, openTracks());
  addDarkness(loadedMap);
  setCityLight(loadedMap, state.light);
  useNetwork(network);
  renderStats();
  // Delays first, so the first trips are already shifted when they appear.
  await refreshDelays();
  void refreshAlerts();
  void refreshFerries();
  if (state.otherLines.regional) void loadRailLines();
  const startTime = sharedTime();
  const sharedStation = hashValue("hallplats");
  goLive();
  if (startTime !== null) jumpTo(startTime);
  const stationId = sharedStation ? stationDots.findIndex((s) => s.name === sharedStation) : -1;
  if (stationId >= 0) {
    if (sharedView) void selectStation(stationId);
    else openStation(stationId);
  } else {
    showHint();
  }
  setInterval(() => {
    if (!document.hidden) void refreshDelays();
  }, DELAYS_POLL_MS);
  setInterval(() => {
    if (!document.hidden) void refreshAlerts();
  }, ALERTS_POLL_MS);
  setInterval(() => void refreshLive(), LIVE_POLL_MS);
  // Ferry departures change rarely (a canceled crossing); the server refreshes them every 30 min.
  setInterval(() => {
    if (!document.hidden) void refreshFerries();
  }, FERRIES_POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    void refreshDelays();
    void refreshAlerts();
    void refreshLive();
  });

  const overlay = new MapboxOverlay({
    interleaved: true,
    // Its types only know the view it would make itself.
    views: matchingView(loadedMap) as never,
    layers: [],
    pickingRadius: 8,
    // Clicking a dot or station opens its card; clicking anywhere else closes it.
    onClick: (info) => {
      const layer = info.layer?.id;
      if (layer?.startsWith("car-")) return selectVehicle((info.object as MapCar).vehicle);
      if (layer === "stations" || layer === "warnings" || layer?.startsWith("bus-stops-")) void selectStation((info.object as StationDot | BusStop).id);
      else if (info.object) selectVehicle(info.object as Vehicle);
      else void selectTrip(null);
    },
    onHover: (info) => {
      loadedMap.getCanvas().style.cursor = info.object ? "pointer" : "";
    },
    getTooltip: ({ object, layer }) => {
      if (layer?.id !== "warnings" || !object) return null;
      const station = object as WarningDot;
      const alerts = state.alerts.filter((a) => a.stations.includes(station.id));
      // Styled by .map-tooltip; deck.gl's own tooltip box is made invisible.
      return {
        html: warningTooltipHtml(station.name, alerts),
        style: { background: "none", padding: "0", boxShadow: "none" },
      };
    },
  });
  loadedMap.addControl(overlay);
  // Mapbox works out how high up the camera is only when the zoom changes. In a window of another
  // size deck.gl would place it wrong, and all that is in 3D would be under the ground.
  loadedMap.on("resize", () => {
    if (!loadedMap.isMoving()) loadedMap.jumpTo({ zoom: loadedMap.getZoom() + 1e-6 });
  });
  // Dragging the map means the user wants to look elsewhere.
  loadedMap.on("dragstart", stopFollowing);
  const updateReset = () => {
    const { lng, lat } = loadedMap.getCenter();
    const moved = Math.hypot(lng - START_VIEW.center[0], lat - START_VIEW.center[1]) > 0.004
      || Math.abs(loadedMap.getZoom() - START_VIEW.zoom) > 0.1
      || Math.abs(loadedMap.getBearing() - START_VIEW.bearing) > 2
      || Math.abs(loadedMap.getPitch() - START_VIEW.pitch) > 2;
    // Hiding a focused button would lose the focus.
    if (!moved && document.activeElement === els.resetView) els.sidebarToggle.focus();
    els.resetView.hidden = !moved;
  };
  loadedMap.on("moveend", updateReset);
  updateReset();

  let lastFrame = performance.now();
  let lastPanelUpdate = 0;
  let lastEviction = 0;
  const watchQuality = createQuality(loadedMap);

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    watchQuality(now);
    if (now - lastFrame < restBetween(loadedMap)) return;
    const dt = Math.min((now - lastFrame) / 1000, 0.25);
    lastFrame = now;
    state.simTime = state.live
      ? state.liveOffset + now / 1000
      : state.simTime + (state.paused ? 0 : dt * state.speed);
    advanceReplay();
    // Played past midnight, the day starts over: tomorrow's timetable isn't here yet.
    if (!state.live && state.simTime >= 86_400) {
      state.simTime -= 86_400;
      resetTrips();
    }

    void ensureTrips();
    if (now - lastEviction > 2000) {
      evictFinishedTrips();
      lastEviction = now;
    }

    const dots: Dot[] = [];
    const counts = new Map<Mode, number>();
    for (const trip of state.trips.values()) {
      const position = positionAt(trip, state.simTime);
      if (!position || state.canceled.has(trip.id)) continue;
      counts.set(trip.mode, (counts.get(trip.mode) ?? 0) + 1);
      if (state.enabled.has(trip.mode)) {
        dots.push({ id: trip.id, position, colorKey: trip.colorKey, mode: trip.mode });
      }
    }
    dots.sort((a, b) => MODES[a.mode].dotRadius - MODES[b.mode].dotRadius);

    const scaleBefore = groundScale();
    raiseGround(loadedMap);
    // The camera rises with the ground under it without counting as a move, and
    // deck.gl, which finds what's clicked, only looks again when the map moves.
    if (groundScale() !== scaleBefore) loadedMap.fire("move");
    if (state.live) advanceTracks();
    if (ride) rideFrame(dt);
    else if (film?.running) film.frame(now);
    else followSelected();
    const ferries = ferryDots();
    overlay.setProps({ layers: buildLayers(dots, ferries, loadedMap.getZoom()) });

    if (now - lastPanelUpdate > 250) {
      if (wantedLight() !== state.light) changeLight(loadedMap);
      updatePanel(counts, ferries.length);
      updateVehicleCard();
      if (filmCaption) morph(els.filmCaption, filmCaption());
      lastPanelUpdate = now;
    }
  };
  requestAnimationFrame(frame);

  // Handy for poking at the app from the console or test scripts; dev builds only.
  if (import.meta.env.DEV) {
    Object.assign(window, { pulse: { map: loadedMap, selectStation, selectTrip, state } });
  }
}

main().catch((err) => {
  console.error(err);
  document.getElementById("loading")!.querySelector("span")!.textContent =
    "Kunde inte ladda trafikdata. Försök igen om en stund.";
});
