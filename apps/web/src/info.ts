// Disruptions in the info cards, and the "Idag i siffror" figures.
import type { Alert, DailyStats, Delays, Route } from "./api";
import { escapeHtml, formatHm } from "./format";
import { MODES } from "./palette";
import { INFO_PICTOGRAM, WARNING_PICTOGRAM } from "./pictograms";

const EARTH_CIRCUMFERENCE_KM = 40_075;
const TOOLTIP_ALERTS_SHOWN = 3;

// SL's alerts carry no type, so it's read from the header, falling back to the cause.
const TYPES: [RegExp, string][] = [
  [/inställ/i, "Inställd trafik"],
  [/försen/i, "Förseningar"],
  [/\b(hiss|hissar|rulltrappa|rulltrappor)\b/i, "Hiss eller rulltrappa"],
  [/flyttad/i, "Flyttad hållplats"],
  [/indrag|stannar (inte|ej)/i, "Hållplatsen trafikeras inte"],
  [/extrainsatt|extra avgång/i, "Extra avgångar"],
  [/evenemang/i, "Evenemang"],
  [/omled|ändrad|ersättningsbuss|går via/i, "Ändrad trafik"],
];
const CAUSES: Record<string, string> = {
  TECHNICAL_PROBLEM: "Tekniskt fel",
  ACCIDENT: "Olycka",
  POLICE_ACTIVITY: "Polisinsats",
  MEDICAL_EMERGENCY: "Sjukdomsfall",
  WEATHER: "Väder",
  STRIKE: "Strejk",
  DEMONSTRATION: "Demonstration",
  CONSTRUCTION: "Arbete",
  MAINTENANCE: "Arbete",
  HOLIDAY: "Helgtrafik",
};

function alertType(alert: Alert): string {
  return TYPES.find(([pattern]) => pattern.test(alert.header))?.[1] ?? CAUSES[alert.cause] ?? "Information";
}

/** A small sign tile: the warning triangle when acute, an "i" for planned changes. */
function alertTile(alert: Alert): string {
  return `<span class="alert-tile">${alert.acute ? WARNING_PICTOGRAM : INFO_PICTOGRAM}</span>`;
}

/** Shown when hovering a station's warning icon. SL's headers are terse, so the kind comes first. */
export function warningTooltipHtml(station: string, alerts: Alert[]): string {
  const items = alerts
    .slice(0, TOOLTIP_ALERTS_SHOWN)
    .map((a) => `<li class="alert-row${a.acute ? " is-acute" : ""}">
        ${alertTile(a)}
        <span><b>${alertType(a)}</b> ${escapeHtml(a.header)}</span>
      </li>`)
    .join("");
  const more = alerts.length - TOOLTIP_ALERTS_SHOWN;
  return `<div class="map-tooltip">
      <strong>${escapeHtml(station)}</strong>
      <ul>${items}</ul>
      <span class="map-tooltip__hint">${more > 0 ? `${more} till. ` : ""}Klicka för detaljer</span>
    </div>`;
}

/**
 * Alerts in a card: one row saying how many there are, so the departures stay in
 * view, which opens to all of them (acute first). `expanded` holds the headers of
 * alerts whose description is shown in full.
 */
export function cardAlertsHtml(alerts: Alert[], open: boolean, expanded: Set<string>): string {
  if (!alerts.length) return "";
  const acute = alerts.filter((a) => a.acute).length;
  const label = alerts.length === 1
    ? alertType(alerts[0]!)
    : `${alerts.length} störningar${acute && acute < alerts.length ? `, ${acute} ${acute === 1 ? "akut" : "akuta"}` : ""}`;
  const items = alerts.map((a) => {
    const full = expanded.has(a.header);
    const description = a.description && a.description !== a.header
      ? `<p class="card-alert__text${full ? " is-open" : ""}">${escapeHtml(a.description)}</p>
         <button class="card-alert__more" type="button" data-alert="${escapeHtml(a.header)}"
           aria-expanded="${full}">${full ? "Visa mindre" : "Visa mer"}</button>`
      : "";
    return `<li class="card-alert alert-row${a.acute ? " is-acute" : ""}">
        ${alertTile(a)}
        <div>
          <strong>${alertType(a)}</strong>
          <p>${escapeHtml(a.header)}</p>
          ${description}
        </div>
      </li>`;
  });
  return `<div class="card-alerts${acute ? " is-acute" : ""}">
      <button class="card-alerts__toggle" type="button" aria-expanded="${open}">
        ${alertTile(alerts[0]!)}
        <span>${label}</span>
        <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9.5 6 6 6-6" /></svg>
      </button>
      ${open ? `<ul>${items.join("")}</ul>` : ""}
    </div>`;
}

function routeLabel(route: Route): string {
  return `${MODES[route.mode].label} ${route.name}`;
}

/** What clicking a figure takes you to on the map. */
export type StatTarget = "latest" | "late" | "peak" | "station" | "line" | "replay" | "network" | "longest";

/** A figure as a button; `hint` says what clicking it does. */
function row(target: StatTarget, label: string, value: string, sub: string, hint: string): string {
  return `<li data-key="${target}"><button class="stat" type="button" data-target="${target}" title="${hint}">
      <span class="stat__label">${label}</span>
      <span class="stat__value">${value}</span>
      <svg class="stat__go" viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6" /></svg>
      <span class="stat__sub">${sub}</span>
    </button></li>`;
}

const number = (n: number) => n.toLocaleString("sv-SE");

/** "Idag i siffror": realtime figures first when there are any, then the day's timetable. */
export function statsHtml(stats: DailyStats, routes: Route[], rt: Delays | null): string {
  const laps = (stats.distanceKm / EARTH_CIRCUMFERENCE_KM).toLocaleString("sv-SE", {
    maximumFractionDigits: 1,
  });
  const longest = stats.longestTrip;
  const hours = Math.floor(longest.minutes / 60);
  const duration = hours ? `${hours} h ${longest.minutes % 60} min` : `${longest.minutes} min`;
  const busiestLine = routes[stats.busiestLine.route]!;
  const longestRoute = routes[longest.route]!;

  const rows: string[] = [];
  if (rt?.latest && rt.latest.delay >= 60) {
    rows.push(row(
      "latest",
      "Mest försenad nu",
      `+${Math.round(rt.latest.delay / 60)} min`,
      escapeHtml(`${routeLabel(routes[rt.latest.route]!)} mot ${rt.latest.headsign}`),
      "Följ fordonet",
    ));
  }
  if (rt?.onTimeShare != null) {
    rows.push(row("late", "I tid just nu", `${Math.round(rt.onTimeShare * 100)} %`, "inom 3 minuter från tidtabellen", "Ringa in de sena fordonen"));
  }
  rows.push(
    row("peak", "Rusningstopp", formatHm(stats.peak.time), `${number(stats.peak.vehicles)} fordon samtidigt`, "Gå till den tiden"),
    row("station", "Mest trafikerad", escapeHtml(stats.busiestStation.name), `${number(stats.busiestStation.vehicles)} fordon idag`, "Gå till hållplatsen"),
    row("line", "Flitigaste linjen", escapeHtml(routeLabel(busiestLine)), `${number(stats.busiestLine.trips)} turer`, "Följ ett fordon på linjen"),
    row("replay", "Turer idag", number(stats.trips), "enligt tidtabell", "Spela upp dygnet"),
    row("network", "Körd sträcka", `${number(stats.distanceKm)} km`, `${laps} varv runt jorden`, "Visa hela nätet"),
    row("longest", "Längsta turen", duration, escapeHtml(`${routeLabel(longestRoute)}, ${longest.from} → ${longest.headsign}`), "Följ turen"),
  );
  return rows.join("");
}
