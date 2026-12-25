// Warning icons at stations with disruptions, put together where they would lie on top of each other.
import { MercatorCoordinate } from "mapbox-gl/esm";
import { type Theme, THEMES } from "../palette";
import { selectStation } from "./selection";
import { map, state, STATION_VIEW_ZOOM } from "./state";
import { STATION_ZOOM, type StationDot, stationDots, stationFilter } from "./stationDots";

export interface WarningDot extends StationDot {
  /** At least one of the station's alerts is acute (a triangle, not an info icon). */
  acute: boolean;
  /** The stations it stands for: more than its own when zoomed out. */
  stations: number[];
}

const warningCache = { key: "", warnings: [] as WarningDot[] };
/** Icons closer than this on the screen become one with a number, regrouped at every half zoom level. */
const GROUP_PX = 44;

/** Puts together the warnings that would lie on top of each other, each group at the station nearest its middle. */
function groupWarnings(warnings: WarningDot[], zoom: number): WarningDot[] {
  const reach = GROUP_PX / (512 * 2 ** (Math.floor(zoom * 2) / 2));
  const spots = warnings.map((dot) => ({ dot, ...MercatorCoordinate.fromLngLat(dot.position) }));
  const groups: (typeof spots)[] = [];
  for (const spot of spots) {
    const near = groups.find(([first]) => Math.hypot(first!.x - spot.x, first!.y - spot.y) < reach);
    if (near) near.push(spot);
    else groups.push([spot]);
  }
  return groups.map((group) => {
    const [x, y] = [group.reduce((sum, s) => sum + s.x, 0) / group.length, group.reduce((sum, s) => sum + s.y, 0) / group.length];
    const middle = group.reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a));
    return { ...middle.dot, stations: group.map(({ dot }) => dot.id) };
  });
}

/** A click on a warning: its station's card, or closer to the stations it stands for. */
export function openWarning({ id, stations }: WarningDot): void {
  if (stations.length === 1) return void selectStation(id);
  const [lons, lats] = [0, 1].map((axis) => stations.map((s) => stationDots[s]!.position[axis]!)) as [number[], number[]];
  map?.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 80, maxZoom: STATION_VIEW_ZOOM, duration: 1200 });
}

/**
 * Warning icons for stations with disruptions. Acute ones at rail, metro, tram
 * and ferry stations show from the overview; the rest appear with the stations
 * themselves (even with station markers switched off).
 */
export function visibleWarnings(zoom: number): WarningDot[] {
  if (!state.showWarnings) return [];
  const overview = zoom < STATION_ZOOM;
  const { key: filterKey, shown } = stationFilter(zoom);
  const key = `${filterKey}|${overview && Math.floor(zoom * 2)}|${state.alertsVersion}`;
  if (key !== warningCache.key) {
    const acute = new Map<number, boolean>();
    for (const alert of state.alerts) {
      for (const s of alert.stations) acute.set(s, (acute.get(s) ?? false) || alert.acute);
    }
    const all = [...acute]
      .map(([id, isAcute]) => ({ ...stationDots[id]!, acute: isAcute, stations: [id] }))
      .filter((s) => s.position && shown(s) && (s.acute || !overview));
    warningCache.warnings = overview ? groupWarnings(all, zoom) : all;
    warningCache.key = key;
  }
  return warningCache.warnings;
}

const hex = ([r, g, b]: number[]) => `#${[r, g, b].map((c) => c!.toString(16).padStart(2, "0")).join("")}`;

/** Warning triangle (acute) or info circle, as an SVG data URL in the theme's colors. */
export function warningIcon(theme: Theme, acute: boolean, count = 1) {
  const { warning, stationRing, stationFill } = THEMES[theme];
  const bg = hex(stationFill);
  const shape = acute
    ? `<path d="M12 2.5 22.5 20.5H1.5Z" fill="${hex(warning)}" stroke="${bg}" stroke-width="1.6" stroke-linejoin="round"/>
       <path d="M12 9v5" stroke="${bg}" stroke-width="2.2" stroke-linecap="round"/>
       <circle cx="12" cy="17.1" r="1.3" fill="${bg}"/>`
    : `<circle cx="12" cy="12" r="9.5" fill="${hex(stationRing)}" stroke="${bg}" stroke-width="1.6"/>
       <path d="M12 11v5.5" stroke="${bg}" stroke-width="2.2" stroke-linecap="round"/>
       <circle cx="12" cy="7.6" r="1.3" fill="${bg}"/>`;
  // Several stations: the same sign on a plate, with how many.
  const wide = count === 1 ? 24 : count < 10 ? 46 : 56;
  const plate = count === 1 ? shape : `<rect x="1" y="1" width="${wide - 2}" height="28" rx="14" fill="${bg}" stroke="${hex(warning)}" stroke-width="1.6"/>
    <g transform="translate(6.5 5.5) scale(0.75)">${shape}</g>
    <text x="28" y="21" font-family="sans-serif" font-size="17" font-weight="600" fill="${hex(stationRing)}">${count}</text>`;
  const high = count === 1 ? 24 : 30;
  const [width, height] = [Math.round(wide * 2.7), Math.round(high * 2.7)];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${wide} ${high}">${plate}</svg>`;
  return {
    id: `${acute ? "warning" : "info"}-${theme}-${count}`,
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    height,
  };
}
