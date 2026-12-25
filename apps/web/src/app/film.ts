// Film mode: its subjects, caption and controls (the camera is in ../film.ts).
import { fetchTripDetails } from "../api";
import { timetableTime } from "../boarding";
import type { PathPoint } from "../bridges";
import { createFilm, type Subject } from "../film";
import { escapeHtml, formatHm } from "../format";
import { morph } from "../morph";
import { badgeStyle, color, MODES } from "../palette";
import { positionAt } from "../trips";
import { endReplay } from "./clock";
import { updateControls } from "./controls";
import { ferryDots } from "./data";
import { els } from "./elements";
import { dismissHint, hideLate, setNote } from "./notes";
import { inRock, ride } from "./ride";
import { selectTrip } from "./selection";
import { padMap } from "./sidebar";
import { map, START_VIEW, state } from "./state";

export let film: ReturnType<typeof createFilm> | null = null;
/** The view to come back to. */
let viewBeforeFilm: { center: [number, number]; zoom: number; pitch: number; bearing: number } | null = null;
/** The vehicle in the picture, ringed on the map. */
export let filmSubject: Subject | null = null;
/** The caption's current HTML; null while there is none. Also tells one shot's from the next. */
export let filmCaption: (() => string) | null = null;
export function setFilmCaption(caption: () => string): void {
  filmCaption = caption;
}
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

export function hideFilmCaption(): void {
  filmCaption = null;
  els.filmCaption.dataset.hidden = "";
}

/** The buttons (and the pointer) appear when the mouse moves and leave again. */
export function showFilmControls(): void {
  els.film.dataset.controls = "";
  clearTimeout(filmControlsTimer);
  filmControlsTimer = setTimeout(() => {
    // Keyboard users keep the button they've moved to.
    if (!els.film.querySelector(":focus-visible")) delete els.film.dataset.controls;
  }, 2500);
}

export function startFilm(): void {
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

export function stopFilm(): void {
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
