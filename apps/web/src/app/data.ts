// Fetches the day's network, the trips around the current time, delays, disruptions and live vehicles,
// and makes what's drawn of them.
import { fetchAlerts, fetchDelays, fetchFerries, fetchLive, fetchNetwork, fetchTrips, MODE_BITS, type Mode, type Network, type Shape } from "../api";
import { createBoarding } from "../boarding";
import { layOnBridges, loadBridges, type PathPoint, trackBeds, underBridges } from "../bridges";
import { setBusStops } from "../busStops";
import type { FerryTrip } from "../ferries";
import { densify, layStreets } from "../ground";
import { type LiveTrack, tracks, updateTracks } from "../live";
import { colorKey, MODE_ORDER, MODES } from "../palette";
import { underTerminal } from "../quays";
import { buildIndex } from "../search";
import type { Realtime } from "../stationCard";
import { stationCut } from "../stations";
import { type AnimatedTrip, applyDelay, buildAnimatedTrip, layShape, onGround, partOf, shapePath, thin } from "../trips";
import { dayNumber, goLive, resetTrips, trailLength } from "./clock";
import { hideLoading, revealed } from "./loading";
import { drawActivity, renderStats } from "./panel";
import { ride } from "./ride";
import { selectTrip, setSearchIndex } from "./selection";
import { type Line, state } from "./state";
import { setStationDots, stationCache } from "./stationDots";

const CHUNK_S = 3600;
const MIN_LOOKAHEAD_S = 20 * 60;
// Load trips that ended this long ago by the timetable, in case they're running late.
const DELAY_LOOKBACK_S = 90 * 60;

/**
 * The main railway lines regional and long-distance trains run on, from
 * OpenStreetMap (© OpenStreetMap contributors, ODbL), simplified. Lines only
 * SL uses are left out, since SL's own lines are drawn already.
 */
export async function loadRailLines(): Promise<void> {
  if (state.railLines.length) return;
  const [{ default: flat }] = await Promise.all([import("../data/regional-rail.json"), loadBridges()]);
  state.railLines = (flat as number[][]).map((line) => {
    const path: [number, number][] = [];
    for (let i = 0; i < line.length; i += 2) path.push([line[i]!, line[i + 1]!]);
    return densify(path).flatMap((b, i, all): PathPoint[] => (i ? layOnBridges(all[i - 1]!, b, "regional").map(({ point }) => point) : [b]));
  });
}

const laid = new WeakSet<Shape>();
/** Lays one of the day's shapes on its bridges and in its tunnels, unless it already is. */
function lay(network: Network, shape: Shape): void {
  if (laid.has(shape)) return;
  laid.add(shape);
  layShape(shape, network.routes[shape.route]!.mode);
}

/** This long at a time is spent on it, before and after the map shows. */
const LAY_MS = { loading: 24, shown: 6 };

/**
 * Lays all shapes, a few at a time, as it takes a phone seconds: first those whose lines are shown,
 * and the rest while the map is already running. Trips that need theirs sooner have it laid at once.
 */
export async function useShapes(network: Network): Promise<void> {
  lineSets.clear();
  const wanted = (shape: Shape) => state.lineModes.has(network.routes[shape.route]!.mode);
  const order = [...network.shapes.filter(wanted), ...network.shapes.filter((s) => !wanted(s))];
  let until = performance.now() + LAY_MS.loading;
  for (const shape of order) {
    if (performance.now() > until) {
      await new Promise((resolve) => setTimeout(resolve));
      until = performance.now() + (revealed ? LAY_MS.shown : LAY_MS.loading);
    }
    lay(network, shape);
  }
  // The ground is level under everything that runs on it.
  const onLand = network.shapes.filter((s) => network.routes[s.route]!.mode !== "ferry");
  layStreets(onLand.flatMap(onGround), trackBeds(), stationCut(), Float32Array.from([...underBridges(), ...underTerminal()]));
}

export function useNetwork(network: Network): void {
  state.network = network;
  setStationDots(network.stations.map((s, id) => ({
    id,
    position: [s.lon, s.lat],
    name: s.name,
    modes: s.modes,
    major: (s.modes & ~MODE_BITS.bus) !== 0,
  })));
  setBusStops(network);
  stationCache.key = "";
  drawActivity(network.activity);
  setSearchIndex(buildIndex(network));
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
  void useShapes(network);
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

export async function ensureTrips(): Promise<void> {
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
      lay(network, network.shapes[trip.shape]!);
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
export function evictFinishedTrips(): void {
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
export async function refreshDelays(): Promise<void> {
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

export async function refreshAlerts(): Promise<void> {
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
export async function refreshFerries(): Promise<void> {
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

/** Ferries on the water or at the quay at the current time. */
export function ferryDots(): FerryTrip[] {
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
export function shownLines(): Line[] {
  const lines: Line[] = [];
  for (const mode of MODE_ORDER) {
    if (!state.enabled.has(mode) || !state.lineModes.has(mode)) continue;
    const made = linesOf(mode);
    // One kind at a time.
    if (!made) break;
    lines.push(...made);
  }
  return steadyLines(lines);
}
export const only = (trip: AnimatedTrip) => steadyTrip([trip]);

/** Fetches GPS vehicles; they're only shown live, so nothing is fetched otherwise. */
export async function refreshLive(): Promise<void> {
  if (!state.live || !(state.showRegional || state.showShips) || document.hidden) return;
  try {
    updateTracks(await fetchLive());
    liveVersion++;
  } catch (err) {
    console.error(err);
  }
}

/** Bumped when new GPS fixes arrive, so trails are rebuilt. */
export let liveVersion = 0;

/** GPS vehicles drawn right now: only in live mode, and only when switched on. */
export function liveShown(): LiveTrack[] {
  if (!state.live) return [];
  return [...tracks.values()].filter((t) => liveKindShown(t.vehicle.kind));
}

export function liveKindShown(kind: LiveTrack["vehicle"]["kind"]): boolean {
  return kind === "ship" ? state.showShips : state.showRegional;
}

/** Ships are drawn larger, as the big vessels they are. */
export const LIVE_STYLE = {
  train: { colorKey: "regional", radius: MODES.rail.dotRadius, trailWidth: MODES.rail.trailWidth },
  ship: { colorKey: "ship", radius: 4.6, trailWidth: 3 },
} as const;

export function liveCount(kind: LiveTrack["vehicle"]["kind"]): number {
  let n = 0;
  for (const t of tracks.values()) if (t.vehicle.kind === kind) n++;
  return n;
}

export function refreshVisibleTrips(): void {
  state.visibleTrips = [...state.trips.values()]
    .filter((t) => state.enabled.has(t.mode) && !state.canceled.has(t.id))
    .sort((a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode));
}

export type Trail = Pick<AnimatedTrip, "path" | "timestamps" | "colorKey" | "mode">;
const trailCache = { of: null as AnimatedTrip[] | null, from: 0, to: 0, trails: [] as Trail[] };

/** What the vehicles have just driven and are about to, cut out anew before they get to its end. */
export function trails(): Trail[] {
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

/** The lines to draw per mode, made when first shown: buses have the most, and seldom are. */
const lineSets = new Map<Mode, Line[]>();
/** This long in a picture is spent on making them. */
const LINES_MS = 8;

function linesOf(mode: Mode): Line[] | null {
  const network = state.network;
  if (!network) return null;
  const known = lineSets.get(mode);
  if (known) return known;
  const making = (underway?.network === network && underway.mode === mode ? underway : (underway = {
    network, mode, shapes: network.shapes.filter((s) => network.routes[s.route]!.mode === mode), lines: [],
  }));
  const until = performance.now() + LINES_MS;
  while (making.lines.length < making.shapes.length) {
    if (performance.now() > until) return null;
    const shape = making.shapes[making.lines.length]!;
    lay(network, shape);
    const path = thin(shapePath(shape), 0.3, 40);
    making.lines.push({ path, farPath: thin(path, 5, 150), colorKey: colorKey(network.routes[shape.route]!), mode });
  }
  lineSets.set(mode, making.lines);
  underway = null;
  return making.lines;
}
let underway: { network: Network; mode: Mode; shapes: Shape[]; lines: Line[] } | null = null;

/** Realtime lookups for the station card and the vehicles bound for a station. */
export const realtime: Realtime = {
  delay: (trip) => state.delays.get(trip),
  canceled: (trip) => state.canceled.has(trip),
};
