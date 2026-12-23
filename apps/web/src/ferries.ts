// Trafikverket's road ferries (Vaxholmsleden, Ljusteröleden...). They run to a
// timetable, so like SL's vehicles they follow the clock when scrubbing.
import type { PathPoint } from "./bridges";
import { cardHeader, followButton } from "./card";
import { escapeHtml, formatHm } from "./format";
import { ROAD_FERRY_PICTOGRAM } from "./pictograms";

export interface FerryTrip {
  id: number;
  route: string;
  from: string;
  to: string;
  departure: number;
  arrival: number;
  /** When it shows at the quay, and when it's gone from the other. */
  start: number;
  end: number;
  /** Whether one of SL's buses is aboard. */
  bus: boolean;
  path: PathPoint[];
  timestamps: number[];
}

export function ferryCardHtml(trip: FerryTrip, badge: string, following: boolean, t: number): string {
  const icon = `<span class="vehicle__badge live__badge" style="${badge}">${ROAD_FERRY_PICTOGRAM}</span>`;
  return `${cardHeader(icon, trip.route, `${escapeHtml(trip.from)} → ${escapeHtml(trip.to)}`)}
    <div class="vehicle__status">
      ${t < trip.departure ? "Avgår" : "Avgick"} <strong>${formatHm(trip.departure)}</strong>
      <span class="vehicle__eta">framme ${formatHm(trip.arrival)}</span>
    </div>
    ${followButton(following, "färjan")}
    <footer class="vehicle__foot">Trafikverkets vägfärjor, enligt tidtabell</footer>`;
}
