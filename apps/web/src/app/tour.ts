// From one vehicle to the next of the same kind, the nearest first.
import type { Mode } from "../api";
import type { PathPoint } from "../bridges";
import { tracks } from "../live";
import { positionAt } from "../trips";
import { refreshLive } from "./data";
import { startFollowing } from "./follow";
import { KINDS, OTHER_ROWS, type OtherRow } from "./menu";
import { setNote } from "./notes";
import { openVehicle, selectFerry, selectLive } from "./selection";
import { setSidebarOpen } from "./sidebar";
import { map, smallScreen, state } from "./state";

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
export let touring = false;
export function endTour(): void {
  tour = null;
}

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
export function step(by: 1 | -1): void {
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
export async function openKind(kind: Kind): Promise<void> {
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
export function stepperHtml(): string {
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
