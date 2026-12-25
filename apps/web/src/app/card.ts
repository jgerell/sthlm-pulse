// The card of the chosen vehicle or station.
import { actualTime, ferryAt, timetableTime } from "../boarding";
import { ABOUT_HTML, CARD_ERROR, cardHeader, followButton } from "../card";
import { ferryCardHtml } from "../ferries";
import { delayBadge, escapeHtml, formatHm } from "../format";
import { cardAlertsHtml } from "../info";
import { liveCardHtml, tracks } from "../live";
import { morph } from "../morph";
import { badgeStyle, color, MODES } from "../palette";
import { STATION_ICON as STATION_BADGE, stationCardHtml } from "../stationCard";
import { LIVE_STYLE, liveKindShown, realtime } from "./data";
import { els } from "./elements";
import { film } from "./film";
import { stopFollowing } from "./follow";
import { dismissHint } from "./notes";
import { ride } from "./ride";
import { deselect, selectedFerry } from "./selection";
import { padMap, padMapInPlace } from "./sidebar";
import { map, smallScreen, state } from "./state";
import { stationDots } from "./stationDots";
import { stepperHtml } from "./tour";

/** What had focus before the card opened, to return to when it closes. */
let focusBefore: HTMLElement | null = null;

/** Renders a newly opened card and moves focus to its title, so it's read out. */
export function openCard(): void {
  dismissHint();
  const active = document.activeElement as HTMLElement | null;
  if (!els.vehicle.contains(active)) focusBefore = active;
  els.vehicle.scrollTop = 0;
  updateVehicleCard();
  document.getElementById("card-title")?.focus({ preventScroll: true });
}

function closeCard(): void {
  // Also the next time, if the map was moving.
  clearOfCard();
  if (els.vehicle.hidden) return;
  const hadFocus = els.vehicle.contains(document.activeElement);
  els.vehicle.hidden = true;
  lastCardHtml = "";
  if (hadFocus) (focusBefore?.isConnected && focusBefore !== document.body ? focusBefore : map?.getCanvas())?.focus({ preventScroll: true });
  focusBefore = null;
  clearOfCard();
}

export function openAbout(): void {
  deselect();
  state.about = true;
  openCard();
}

let lastCardHtml = "";

let cardBottom = 0;

/** Keeps a followed vehicle out from under the card on a small screen. */
function clearOfCard(): void {
  if (!smallScreen.matches || !map || ride || film || map.isMoving()) return;
  const bottom = els.vehicle.hidden ? 0 : Math.round(els.vehicle.getBoundingClientRect().bottom);
  if (Math.abs(bottom - cardBottom) < 8) return;
  cardBottom = bottom;
  if (state.following) padMap(true);
  else padMapInPlace();
}

function showCard(html: string): void {
  if (html !== lastCardHtml) {
    morph(els.vehicle, html);
    lastCardHtml = html;
  }
  els.vehicle.hidden = false;
  clearOfCard();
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
export function updateVehicleCard(): void {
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
