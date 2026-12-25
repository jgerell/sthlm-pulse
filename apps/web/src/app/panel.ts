// The figures that change: the clock, how many vehicles are out, and "Idag i siffror".
import type { Mode } from "../api";
import { formatClock, formatHm } from "../format";
import { statsHtml } from "../info";
import { morph } from "../morph";
import { MODE_ORDER } from "../palette";
import { liveCount, liveKindShown } from "./data";
import { els } from "./elements";
import { countEls, FERRY_ROW, REGIONAL_ROW, SHIP_ROW } from "./menu";
import { state } from "./state";

export function renderStats(): void {
  if (!state.network) return;
  morph(els.stats, statsHtml(state.network.stats, state.network.routes, state.realtime));
}

/** Draws the day's activity profile behind the time slider. */
export function drawActivity(activity: number[]): void {
  const max = Math.max(...activity, 1);
  const n = activity.length;
  const points = activity.map((v, i) => `${i},${32 - (v / max) * 30}`).join(" ");
  const area = `M0,32 L${points} L${n - 1},32 Z`;
  const svg = (cls: string) =>
    `<svg class="${cls}" viewBox="0 0 ${n - 1} 32" preserveAspectRatio="none"><path d="${area}"/></svg>`;
  els.activity.innerHTML = svg("timeline__area") + svg("timeline__area timeline__area--played");
}

export function updatePanel(counts: Map<Mode, number>, ferries: number): void {
  els.clock.textContent = formatClock(state.simTime);
  els.playerShowClock.textContent = formatHm(state.simTime);
  // Live time runs past midnight until the server has built the new day.
  const dayTime = ((state.simTime % 86_400) + 86_400) % 86_400;
  if (!state.scrubbing) els.slider.value = String(dayTime);
  els.slider.setAttribute("aria-valuetext", formatHm(dayTime));
  els.activity.style.setProperty("--progress", `${(dayTime / 86_400) * 100}%`);
  // After a jump in time, the few trips in so far say nothing about how many are out.
  const loaded = state.loadedUntil !== null;
  let total = 0;
  for (const mode of MODE_ORDER) {
    const n = counts.get(mode) ?? 0;
    // The total is what's on the map; each row still says how many are out.
    if (state.enabled.has(mode)) total += n;
    countEls.get(mode)!.textContent = loaded ? n.toLocaleString("sv-SE") : "–";
  }
  // GPS vehicles have no history, so outside live mode there's nothing to count.
  for (const [row, kind] of [[REGIONAL_ROW, "train"], [SHIP_ROW, "ship"]] as const) {
    if (state.live) {
      const n = liveCount(kind);
      if (liveKindShown(kind)) total += n;
      row.count!.innerHTML = `<b>${n.toLocaleString("sv-SE")}</b> i trafik`;
    } else {
      row.count!.textContent = "Syns bara live";
    }
  }
  total += ferries;
  FERRY_ROW.count!.innerHTML = `<b>${ferries.toLocaleString("sv-SE")}</b> i trafik`;
  els.total.textContent = loaded ? total.toLocaleString("sv-SE") : "–";
}
