// The strip above the player: hints, captions, and the vehicles running late.
import { positionAt } from "../trips";
import { goLiveAgain } from "./controls";
import { els } from "./elements";
import { selectTrip } from "./selection";
import { HINT_STORAGE_KEY, map, START_VIEW, state } from "./state";

let noteTimer: ReturnType<typeof setTimeout> | undefined;
let hintShown = false;

/** Shows a line above the player: a caption, a hint or a heads-up. Null clears it. */
export function setNote(text: string | null, { ms, closable = false }: { ms?: number; closable?: boolean } = {}): void {
  clearTimeout(noteTimer);
  hintShown = false;
  els.note.toggleAttribute("data-empty", !text);
  // Left in place while it fades out.
  if (text) els.noteText.textContent = text;
  els.noteClose.hidden = !closable;
  if (ms) noteTimer = setTimeout(() => setNote(null), ms);
}

/** Later than this counts as late; the server's on-time share uses the same limit. */
export const LATE_S = 180;

/** Rings the vehicles running late right now, over the whole city. */
export async function showLate(): Promise<void> {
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

export function hideLate(): void {
  if (!state.showLate) return;
  state.showLate = false;
  setNote(null);
}

/** Tells a first-time visitor that the dots can be clicked. */
export function showHint(): void {
  try {
    if (localStorage.getItem(HINT_STORAGE_KEY) === "seen") return;
  } catch {
    // Storage unavailable; showing it again does no harm.
  }
  const verb = window.matchMedia("(pointer: coarse)").matches ? "Tryck" : "Klicka";
  setNote(`${verb} på en prick för att se vart den är på väg, eller åka med.`, { closable: true });
  hintShown = true;
}

export function dismissHint(): void {
  try {
    localStorage.setItem(HINT_STORAGE_KEY, "seen");
  } catch {
    // Storage unavailable; the hint just comes back next time.
  }
  if (hintShown) setNote(null);
}
