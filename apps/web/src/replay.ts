// The day replay: the whole day in a little over a minute, with a line of text
// at the moments that make it a day. Every moment comes from today's timetable.
import type { Network } from "./api";
import { formatHm } from "./format";

export const REPLAY_START = 4 * 3600;
export const REPLAY_END = 86_400;
/** Simulated seconds per second: 04:00 to midnight in 80 seconds. */
export const REPLAY_SPEED = 900;

const BIN_S = 600;
// Moments closer than this would flash by; the later one is dropped.
const MIN_GAP_S = 40 * 60;

export interface Moment {
  time: number;
  text: string;
}

export function dayMoments({ activity, stats }: Network): Moment[] {
  const count = (n: number) => n.toLocaleString("sv-SE");
  const at = (time: number) => activity[Math.floor(time / BIN_S)] ?? 0;
  const { peak, firsts } = stats;

  // The rush that isn't the day's peak: the busiest time in the other half of the day.
  const morningPeak = peak.time < 12 * 3600;
  const [from, to] = morningPeak ? [14, 19] : [6, 10];
  let other = from * 3600;
  for (let t = other; t < to * 3600; t += BIN_S) if (at(t) > at(other)) other = t;

  const moments: Moment[] = [
    { time: REPLAY_START, text: `Klockan fyra. ${count(at(REPLAY_START))} fordon är ute.` },
    ...firsts.map((f) => ({
      time: f.time,
      text: f.mode === "metro"
        ? `${formatHm(f.time)}: första tunnelbanan lämnar ${f.from} mot ${f.headsign}.`
        : `${formatHm(f.time)}: första båten lägger ut från ${f.from}.`,
    })),
    { time: peak.time, text: `${formatHm(peak.time)}: dagens topp, ${count(peak.vehicles)} fordon samtidigt.` },
    {
      time: other,
      text: `${formatHm(other)}: ${morningPeak ? "eftermiddagsrusning" : "morgontrafik"}, ${count(at(other))} fordon.`,
    },
    { time: 12 * 3600, text: `Mitt på dagen rullar ${count(at(12 * 3600))} fordon.` },
    { time: 20.5 * 3600, text: `Kvällen glesnar: ${count(at(20.5 * 3600))} fordon kvar.` },
  ];
  // The day's peak wins over anything close to it.
  return moments
    .sort((a, b) => a.time - b.time)
    .filter((m, i, all) => m.time === peak.time || (
      Math.abs(m.time - peak.time) >= MIN_GAP_S && (i === 0 || m.time - all[i - 1]!.time >= MIN_GAP_S / 2)
    ));
}
