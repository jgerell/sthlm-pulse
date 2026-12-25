// The time the map shows: live, picked, or played fast.
import { formatHm } from "../format";
import { dayMoments, REPLAY_END, REPLAY_SPEED, REPLAY_START } from "../replay";
import { hashValue, setHash } from "./address";
import { updateControls } from "./controls";
import { evictFinishedTrips, liveShown, refreshLive } from "./data";
import { dismissHint, hideLate, setNote } from "./notes";
import { selectTrip } from "./selection";
import { state } from "./state";

const stockholmFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Stockholm",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hourCycle: "h23",
});

/** Days since 1970 for a YYYYMMDD service date. */
export function dayNumber(serviceDate: string): number {
  return Math.round(Date.UTC(
    Number(serviceDate.slice(0, 4)),
    Number(serviceDate.slice(4, 6)) - 1,
    Number(serviceDate.slice(6, 8)),
  ) / 86_400_000);
}

/** Today's date in Stockholm and the seconds since midnight there. */
export function stockholmNow(): { date: string; seconds: number } {
  const now = new Date();
  const p = Object.fromEntries(stockholmFormat.formatToParts(now).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}${p.month}${p.day}`,
    seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) + now.getMilliseconds() / 1000,
  };
}

/** Real Stockholm time as seconds since midnight of the network's service date. */
export function realServiceTime(serviceDate: string): number {
  const { date, seconds } = stockholmNow();
  return (dayNumber(date) - dayNumber(serviceDate)) * 86_400 + seconds;
}

/** The time of day in a shared link. */
export function sharedTime(): number | null {
  const time = /^(\d\d):(\d\d)$/.exec(hashValue("tid") ?? "");
  return time && (Number(time[1]) % 24) * 3600 + (Number(time[2]) % 60) * 60;
}

export function goLive(): void {
  if (!state.network) return;
  state.replay = null;
  state.live = true;
  state.speed = 1;
  state.paused = false;
  state.liveOffset = realServiceTime(state.network.serviceDate) - performance.now() / 1000;
  state.simTime = state.liveOffset + performance.now() / 1000;
  resetTrips();
  updateControls();
  setHash("tid", null);
  void refreshLive();
}

const CLOCK_OFF_S = 2;

/** The page's own clock can stand still while the computer sleeps, and the time shown with it. */
export function keepClockRight(): void {
  if (!state.live || !state.network) return;
  const offset = realServiceTime(state.network.serviceDate) - performance.now() / 1000;
  if (Math.abs(offset - state.liveOffset) < CLOCK_OFF_S) return;
  state.liveOffset = offset;
  state.simTime = offset + performance.now() / 1000;
  resetTrips();
}

/** Leaves live mode, saying what disappears with it rather than letting it vanish. */
export function leaveLive(): void {
  hideLate();
  if (state.live && liveShown().length) setNote("Regionaltåg och fartyg syns bara live.", { ms: 5000 });
  state.live = false;
}

/** Plays the day from early morning to midnight, then returns to now. */
export function startReplay(): void {
  if (!state.network) return;
  dismissHint();
  hideLate();
  void selectTrip(null);
  state.live = false;
  state.paused = false;
  state.speed = REPLAY_SPEED;
  state.simTime = REPLAY_START;
  state.replay = dayMoments(state.network);
  resetTrips();
  updateControls();
}

const CAPTION_MS = 5000;

/** Called every frame of the replay: shows the captions as their time comes. */
export function advanceReplay(): void {
  if (!state.replay) return;
  while (state.replay[0] && state.replay[0].time <= state.simTime) setNote(state.replay.shift()!.text, { ms: CAPTION_MS });
  if (state.simTime < REPLAY_END) return;
  goLive();
  setNote("Det var dygnet. Nu är kartan live igen.", { ms: 6000 });
}

/** Stops the captions but stays where the clock is. */
export function endReplay(): void {
  if (!state.replay) return;
  state.replay = null;
  setNote(null);
}

/** Jumps to a time of day (seconds since midnight) and leaves live mode. */
export function jumpTo(t: number): void {
  leaveLive();
  if (state.replay) {
    endReplay();
    state.speed = 1;
  }
  setHash("tid", formatHm(t));
  state.simTime = t;
  resetTrips();
  updateControls();
}

/**
 * Starts loading trips from the current time again. Already loaded trips are
 * kept (so small scrubs don't flicker) and evictFinishedTrips() drops the rest.
 */
export function resetTrips(): void {
  state.epoch++;
  state.loadedUntil = null;
  evictFinishedTrips();
}

/**
 * Trail length in simulated seconds. Short, so trails only hint at direction;
 * longer when fast-forwarding so they stay visible.
 */
export function trailLength(): number {
  // Beyond the fastest speed button, longer trails would only smear.
  const speed = Math.min(state.speed, 300);
  return 60 * speed ** 0.45;
}
