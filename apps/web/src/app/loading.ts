// The loading screen, and what it says when something doesn't come.
import { Map as MapboxMap } from "mapbox-gl/esm";
import { fetchNetwork, type Network } from "../api";
import { loadBridges } from "../bridges";
import { startPreloading } from "../preload";
import { loadQuays } from "../quays";
import { loadRocks } from "../rocks";
import { loadStations } from "../stations";
import { loadTunnels } from "../tunnels";
import { els } from "./elements";
import { map } from "./state";

// While the server builds a new day's network (a minute or so after a fresh
// timetable download) it doesn't answer yet, so the first load keeps trying.
const NETWORK_RETRY_MS = 5000;
const MAP_SLOW_MS = 25_000;
const NO_MAP = "Kartan går inte att ladda just nu.";

/** Something that stops the page from starting, in words for the visitor. */
export class StartError extends Error {}

export function sayLoading(text: string, retry = false): void {
  els.loading.querySelector("span")!.textContent = text;
  els.loadingRetry.hidden = !retry;
}

/** Resolves when the map has loaded, and rejects when its style can't be fetched: Mapbox doesn't try again. */
export function mapLoaded(map: MapboxMap): Promise<void> {
  return new Promise((resolve, reject) => {
    let styled = false;
    const slow = setTimeout(() => sayLoading("Kartan tar ovanligt lång tid att ladda…", true), MAP_SLOW_MS);
    map.once("style.load", () => (styled = true));
    map.on("error", ({ error }) => {
      // Later errors are single tiles, which the map does without.
      if (styled) return;
      clearTimeout(slow);
      reject(new StartError(NO_MAP, { cause: error }));
    });
    map.once("load", () => {
      clearTimeout(slow);
      resolve();
    });
  });
}

export async function fetchNetworkPatiently(): Promise<Network> {
  for (;;) {
    try {
      return (await Promise.all([fetchNetwork(), loadBridges(), loadTunnels(), loadStations(), loadQuays(), loadRocks()]))[0];
    } catch (err) {
      console.error(err);
      // No answer at all is no network; while the server builds the day, the proxy in front of it answers.
      sayLoading(err instanceof TypeError ? "Ingen kontakt med servern. Försöker igen…" : "Servern hämtar dagens tidtabell, det kan ta en minut…");
      await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_MS));
    }
  }
}

export let revealed = false;

export function hideLoading(): void {
  els.loading.classList.add("is-hidden");
  // Not before, or it would hold up the start.
  if (!revealed && map) startPreloading(map);
  revealed = true;
}
