// The city's light and the interface's colors, and the ground and houses rising with them.
import { Map as MapboxMap, type SourceSpecification } from "mapbox-gl/esm";
import { raiseHouses, setCityLight, showFlatBridges, showLandmarks } from "../city";
import { type Light, lightAt } from "../daylight";
import { GROUND_CHANNEL, GROUND_PROVIDER, GROUND_TILE_SIZE, groundScale, hasGround, holdGround, updateGround } from "../ground";
import { THEME_BY_LIGHT } from "../palette";
import { Darkness } from "../underground";
import { realServiceTime, sharedTime, stockholmNow } from "./clock";
import { els } from "./elements";
import { revealed } from "./loading";
import { paintSwatches } from "./menu";
import { keepNextPicture, ride } from "./ride";
import { state } from "./state";

/** The light the map should have now: the chosen theme's, or the sun's at the time shown. */
export function wantedLight(): Light {
  if (state.themeChoice !== "clock") return state.themeChoice === "light" ? "day" : "night";
  // Before the clock has started it's the time it will start at.
  const { seconds } = stockholmNow();
  const ahead = state.epoch > 0
    ? state.simTime - realServiceTime(state.network!.serviceDate)
    : (sharedTime() ?? seconds) - seconds;
  return lightAt(Date.now() + ahead * 1000);
}

const GROUND_SOURCE = "ground";
/** The houses wait this long for the ground's heights before they're built on flat ground. */
const GROUND_WAIT_MS = 15_000;
let groundWanted = 0;

/** Raises the map as it's zoomed in. Called every frame. */
export function raiseGround(map: MapboxMap): void {
  const before = groundScale();
  updateGround(map, state.showGround);
  const scale = groundScale();
  groundWanted ||= performance.now();
  const raised = state.showGround && (hasGround() || performance.now() - groundWanted < GROUND_WAIT_MS);
  raiseHouses(map, raised, scale);
  showLandmarks(map);
  // Takes most of a second, and Mapbox loads its tiles again: as soon as the map is shown, while
  // it's still far out, and not once the ground is there.
  if (revealed) showFlatBridges(map, !raised);
  if (scale === before) return;
  // Null rather than undefined, or Mapbox's own hills come back.
  if (scale === 0) return void map.setTerrain(null);
  if (!map.getSource(GROUND_SOURCE)) {
    holdGround(map, GROUND_SOURCE);
    map.addSource(GROUND_SOURCE, {
      type: "raster-dem",
      provider: GROUND_PROVIDER,
      url: `ground://${GROUND_CHANNEL}`,
      tileSize: GROUND_TILE_SIZE,
      encoding: "terrarium",
    } as SourceSpecification);
  }
  map.setTerrain({ source: GROUND_SOURCE, exaggeration: scale });
}

/** Bridges stand up from this zoom level. */
export const BRIDGES_FROM_ZOOM = 13;
/** The rock is in facets from this one: from further out they are only dark spots. */
export const ROCKS_FROM_ZOOM = 15;

/** Topmost on the map: what's between these two layers is all there is to see in a tunnel. */
export function addDarkness(map: MapboxMap): void {
  map.addLayer(darkness);
  map.addLayer(new Darkness(TUNNEL_TOP));
}
export const TUNNEL_TOP = "tunnel-top";
export const darkness = new Darkness("tunnel-darkness");

export function applyTheme(map: MapboxMap | null): void {
  state.light = wantedLight();
  state.theme = THEME_BY_LIGHT[state.light];
  document.documentElement.dataset.theme = state.theme;
  for (const b of els.themeButtons) {
    const active = b.dataset.themeOption === state.themeChoice;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  paintSwatches();
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content =
    getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();

  if (map) setCityLight(map, state.light);
  if (ride) ride.tunnel = ride.dig();
}

/** How long the light before stays over the map while the new one is painted, at least and at most. */
const LIGHT_WAIT_MS = [500, 1500] as const;
let changingLight = false;

/** Changes the theme with the city's light fading over to the next. */
export function changeLight(map: MapboxMap | null): void {
  if (!map || wantedLight() === state.light) return applyTheme(map);
  if (changingLight) return;
  changingLight = true;
  const { lightLast } = els;
  keepNextPicture(map, lightLast, () => {
    document.documentElement.dataset.changing = "";
    applyTheme(map);
    const from = performance.now();
    const fadeOnceDone = () => {
      const waited = performance.now() - from;
      if (waited < LIGHT_WAIT_MS[0] || (waited < LIGHT_WAIT_MS[1] && !map.areTilesLoaded())) return void requestAnimationFrame(fadeOnceDone);
      delete lightLast.dataset.on;
      delete document.documentElement.dataset.changing;
      changingLight = false;
    };
    fadeOnceDone();
  });
}
