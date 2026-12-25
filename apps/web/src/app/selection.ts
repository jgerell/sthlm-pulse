// What's been clicked or searched for, and opening it.
import { LngLat } from "mapbox-gl/esm";
import { fetchStation, fetchTripDetails, type Network } from "../api";
import type { PathPoint } from "../bridges";
import type { FerryTrip } from "../ferries";
import { formatHm } from "../format";
import type { StatTarget } from "../info";
import { tracks } from "../live";
import { preload } from "../preload";
import { buildIndex, type SearchHit } from "../search";
import { positionAt } from "../trips";
import { setHash } from "./address";
import { openCard, updateVehicleCard } from "./card";
import type { Vehicle } from "./carModels";
import { jumpTo, startReplay } from "./clock";
import { goLiveAgain } from "./controls";
import { filmSubject } from "./film";
import { startFollowing, stopFollowing } from "./follow";
import { modeRows } from "./menu";
import { hideLate, setNote, showLate } from "./notes";
import { setSidebarOpen } from "./sidebar";
import { map, smallScreen, START_VIEW, state, STATION_VIEW_ZOOM } from "./state";
import { stationDots } from "./stationDots";
import { endTour, touring } from "./tour";

export function selectedFerry(): FerryTrip | undefined {
  return state.ferrySelected === null ? undefined : state.ferries.find((f) => f.id === state.ferrySelected);
}

/** A position without its height, for the camera. */
export const onMap = ([lon, lat]: PathPoint): [number, number] => [lon, lat];

/** Where the clicked vehicle is right now, whatever kind it is. */
export function selectedPosition(): PathPoint | null {
  if (filmSubject) return filmSubject.position();
  if (state.selected) {
    const trip = state.trips.get(state.selected.id);
    return trip ? positionAt(trip, state.simTime) : null;
  }
  if (state.liveSelected) return tracks.get(state.liveSelected)?.position ?? null;
  const ferry = selectedFerry();
  return ferry ? positionAt(ferry, state.simTime) : null;
}

export let searchIndex: ReturnType<typeof buildIndex> = [];
export function setSearchIndex(index: typeof searchIndex): void {
  searchIndex = index;
}

/** Clears whatever is selected, ready for something else (or nothing). */
export function deselect(): void {
  if (!touring) endTour();
  state.selected = null;
  state.station = null;
  state.liveSelected = null;
  state.ferrySelected = null;
  state.about = false;
  state.alertsOpen = false;
  setHash("hallplats", null);
  stopFollowing();
}

/** Opens what a search hit stands for: the station, or the line's vehicle nearest the map's center. */
export function openHit(hit: SearchHit): void {
  if (hit.kind === "station") return void openStation(hit.id);
  openLine(hit.routes, hit.label);
}

export function openStation(id: number): void {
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
export function openVehicle(id: number): void {
  const trip = state.trips.get(id);
  if (!trip) return;
  if (!state.enabled.has(trip.mode)) modeRows.get(trip.mode)?.querySelector<HTMLElement>(".chip")?.click();
  void selectTrip(id);
  startFollowing();
}

/** The figures in the sidebar lead to what they're about. */
export async function openStat(target: StatTarget): Promise<void> {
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

export async function selectTrip(id: number | null): Promise<void> {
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

export async function selectStation(id: number): Promise<void> {
  if (state.station?.id === id) return;
  deselect();
  state.station = { id, details: null };
  setHash("hallplats", stationDots[id]?.name ?? null);
  openCard();
  await loadSelected();
}

/** Fetches the details of the selected vehicle or station; also what "Försök igen" does. */
export async function loadSelected(): Promise<void> {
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

export function selectLive(id: string): void {
  if (state.liveSelected === id) return;
  deselect();
  state.liveSelected = id;
  openCard();
}

export function selectFerry(id: number): void {
  if (state.ferrySelected === id) return;
  deselect();
  state.ferrySelected = id;
  openCard();
}

/** Opens the card of whatever was clicked, a dot or a model. */
export function selectVehicle(vehicle: Vehicle): void {
  if ("vehicle" in vehicle) selectLive(vehicle.vehicle.id);
  else if ("mode" in vehicle) void selectTrip(vehicle.id);
  else selectFerry(vehicle.id);
}
