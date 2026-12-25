// The stations on the map: which show at each zoom level, and which have names.
import { MODE_BITS } from "../api";
import { positionAt } from "../trips";
import { ride } from "./ride";
import { state } from "./state";

export interface StationDot {
  id: number;
  position: [number, number];
  name: string;
  modes: number;
  /** Served by anything other than buses. */
  major: boolean;
}

// Stations appear once you've zoomed in, so the overview stays clean: rail,
// metro, tram and ferry first, then bus stops, which are far more numerous.
export const STATION_ZOOM = 13;
const BUS_STOP_ZOOM = 14;
const LABEL_ZOOM = 13;
/** From here on the lines have all their bends. */
export const NEAR_LINES_ZOOM = 13;
const BUS_LABEL_ZOOM = 16;

export let stationDots: StationDot[] = [];
export function setStationDots(dots: StationDot[]): void {
  stationDots = dots;
}
export const stationCache = { key: "", stations: [] as StationDot[], labels: [] as StationDot[] };

/** Whether a station is drawn at this zoom, given the modes switched on. */
export function stationFilter(zoom: number): { key: string; shown: (s: StationDot) => boolean } {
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
export function visibleStations(zoom: number): { stations: StationDot[]; labels: StationDot[] } {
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
