// Starts the site: the map, the data and the loop that draws every picture. The rest is in app/.
import "mapbox-gl/dist/mapbox-gl.css";
import "./style.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { AttributionControl, Map as MapboxMap, setAccessToken, setWorkerCount } from "mapbox-gl/esm";
import type { Mode } from "./api";
import type { BusStop } from "./busStops";
import { basemapConfig, buildCity, clearStations, setCityLight, STYLE } from "./city";
import { groundScale, updateGround, warmGround } from "./ground";
import { warningTooltipHtml } from "./info";
import { advanceTracks } from "./live";
import { matchingView } from "./mapView";
import { morph } from "./morph";
import { MODES } from "./palette";
import { createQuality, limitPixels } from "./quality";
import { openTracks } from "./stations";
import { positionAt } from "./trips";
import { hashValue } from "./app/address";
import { updateVehicleCard } from "./app/card";
import type { MapCar, Vehicle } from "./app/carModels";
import { advanceReplay, goLive, jumpTo, keepClockRight, resetTrips, sharedTime } from "./app/clock";
import { setupControls } from "./app/controls";
import {
  ensureTrips,
  evictFinishedTrips,
  ferryDots,
  loadRailLines,
  refreshAlerts,
  refreshDelays,
  refreshFerries,
  refreshLive,
  useNetwork,
  useShapes,
} from "./app/data";
import { els } from "./app/elements";
import { film, filmCaption } from "./app/film";
import { followSelected, stopFollowing } from "./app/follow";
import { buildLayers, restBetween } from "./app/layers";
import { addDarkness, applyTheme, changeLight, raiseGround, wantedLight } from "./app/light";
import { fetchNetworkPatiently, mapLoaded, sayLoading, StartError } from "./app/loading";
import { buildMapOptions, buildModeList } from "./app/menu";
import { showHint } from "./app/notes";
import { renderStats, updatePanel } from "./app/panel";
import { ride, rideFrame } from "./app/ride";
import { openStation, selectStation, selectTrip, selectVehicle } from "./app/selection";
import { padMap } from "./app/sidebar";
import { type Dot, map, MAX_PITCH, setMap, START_VIEW, state } from "./app/state";
import { type StationDot, stationDots } from "./app/stationDots";
import { openWarning, type WarningDot } from "./app/warnings";

// Delays are cheap to fetch from our server, which itself polls SL every 2 min.
const DELAYS_POLL_MS = 60_000;
// Our server refreshes alerts from SL every 15 min at most.
const ALERTS_POLL_MS = 5 * 60_000;
// The server asks Trafikverket at most every 10 s, so asking it more often gains nothing.
const LIVE_POLL_MS = 10_000;
const FERRIES_POLL_MS = 30 * 60_000;

async function main(): Promise<void> {
  buildModeList();
  buildMapOptions();
  setupControls(() => map);
  applyTheme(null);

  if (!document.createElement("canvas").getContext("webgl2")) {
    throw new StartError("Kartan behöver 3D-grafik (WebGL 2), som är avstängt eller saknas i din webbläsare.");
  }
  limitPixels();
  // Half as many otherwise, whatever the computer has.
  if (navigator.hardwareConcurrency >= 8 && !window.matchMedia("(pointer: coarse)").matches) setWorkerCount(4);
  setAccessToken(import.meta.env.VITE_MAPBOX_TOKEN);
  const loadedMap = new MapboxMap({
    container: "map",
    style: STYLE,
    config: { basemap: basemapConfig(state.light) },
    language: "sv",
    ...START_VIEW,
    maxPitch: MAX_PITCH,
    antialias: true,
    // The view is kept in the address, so it can be shared.
    hash: "karta",
    locale: { "Map.Title": "Karta över Stockholms kollektivtrafik", "AttributionControl.ToggleAttribution": "Visa eller dölj kartans källor" },
    attributionControl: false,
  });
  setMap(loadedMap);
  loadedMap.addControl(new AttributionControl({ compact: true }));
  if (state.showGround) warmGround(loadedMap.getCenter());
  const sharedView = hashValue("karta") !== null;
  padMap(false);

  const [network] = await Promise.all([
    fetchNetworkPatiently().then((fetched) => {
      void useShapes(fetched);
      if (state.showGround) updateGround(loadedMap, true);
      return fetched;
    }),
    mapLoaded(loadedMap),
  ]);
  // Not the style's globe, whose curve our layers would follow differently from the map.
  loadedMap.setProjection("mercator");
  // Standard draws without perspective from straight above, where our models would end up under the ground.
  loadedMap.setCamera({ "camera-projection": "perspective" });
  buildCity(loadedMap, state.showGround);
  clearStations(loadedMap, openTracks());
  addDarkness(loadedMap);
  setCityLight(loadedMap, state.light);
  useNetwork(network);
  renderStats();
  // Delays first, so the first trips are already shifted when they appear.
  await refreshDelays();
  void refreshAlerts();
  void refreshFerries();
  if (state.otherLines.regional) void loadRailLines();
  const startTime = sharedTime();
  const sharedStation = hashValue("hallplats");
  goLive();
  if (startTime !== null) jumpTo(startTime);
  const stationId = sharedStation ? stationDots.findIndex((s) => s.name === sharedStation) : -1;
  if (stationId >= 0) {
    if (sharedView) void selectStation(stationId);
    else openStation(stationId);
  } else {
    showHint();
  }
  setInterval(() => {
    if (!document.hidden) void refreshDelays();
  }, DELAYS_POLL_MS);
  setInterval(() => {
    if (!document.hidden) void refreshAlerts();
  }, ALERTS_POLL_MS);
  setInterval(() => void refreshLive(), LIVE_POLL_MS);
  // Ferry departures change rarely (a canceled crossing); the server refreshes them every 30 min.
  setInterval(() => {
    if (!document.hidden) void refreshFerries();
  }, FERRIES_POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    void refreshDelays();
    void refreshAlerts();
    void refreshLive();
  });

  const overlay = new MapboxOverlay({
    interleaved: true,
    // Its types only know the view it would make itself.
    views: matchingView(loadedMap) as never,
    layers: [],
    pickingRadius: 8,
    // Clicking a dot or station opens its card; clicking anywhere else closes it.
    onClick: (info) => {
      const layer = info.layer?.id;
      if (layer === "warnings") return openWarning(info.object as WarningDot);
      if (layer?.startsWith("car-")) return selectVehicle((info.object as MapCar).vehicle);
      if (layer === "stations" || layer?.startsWith("bus-stops-")) void selectStation((info.object as StationDot | BusStop).id);
      else if (info.object) selectVehicle(info.object as Vehicle);
      else void selectTrip(null);
    },
    onHover: (info) => {
      loadedMap.getCanvas().style.cursor = info.object ? "pointer" : "";
    },
    getTooltip: ({ object, layer }) => {
      if (layer?.id !== "warnings" || !object) return null;
      const station = object as WarningDot;
      const alerts = state.alerts.filter((a) => a.stations.some((id) => station.stations.includes(id)));
      const several = station.stations.length > 1;
      // Styled by .map-tooltip; deck.gl's own tooltip box is made invisible.
      return {
        html: warningTooltipHtml(several ? `${station.stations.length} hållplatser runt ${station.name}` : station.name, alerts, several ? "Klicka för att zooma in" : "Klicka för detaljer"),
        style: { background: "none", padding: "0", boxShadow: "none" },
      };
    },
  });
  loadedMap.addControl(overlay);
  // Mapbox works out how high up the camera is only when the zoom changes. In a window of another
  // size deck.gl would place it wrong, and all that is in 3D would be under the ground.
  loadedMap.on("resize", () => {
    if (!loadedMap.isMoving()) loadedMap.jumpTo({ zoom: loadedMap.getZoom() + 1e-6 });
  });
  // Dragging the map means the user wants to look elsewhere.
  loadedMap.on("dragstart", stopFollowing);
  const updateReset = () => {
    const { lng, lat } = loadedMap.getCenter();
    const moved = Math.hypot(lng - START_VIEW.center[0], lat - START_VIEW.center[1]) > 0.004
      || Math.abs(loadedMap.getZoom() - START_VIEW.zoom) > 0.1
      || Math.abs(loadedMap.getBearing() - START_VIEW.bearing) > 2
      || Math.abs(loadedMap.getPitch() - START_VIEW.pitch) > 2;
    // Hiding a focused button would lose the focus.
    if (!moved && document.activeElement === els.resetView) els.sidebarToggle.focus();
    els.resetView.hidden = !moved;
  };
  loadedMap.on("moveend", updateReset);
  updateReset();

  let lastFrame = performance.now();
  let lastPanelUpdate = 0;
  let lastEviction = 0;
  const watchQuality = createQuality(loadedMap);

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    watchQuality(now);
    if (now - lastFrame < restBetween(loadedMap)) return;
    const dt = Math.min((now - lastFrame) / 1000, 0.25);
    lastFrame = now;
    state.simTime = state.live
      ? state.liveOffset + now / 1000
      : state.simTime + (state.paused ? 0 : dt * state.speed);
    advanceReplay();
    // Played past midnight, the day starts over: tomorrow's timetable isn't here yet.
    if (!state.live && state.simTime >= 86_400) {
      state.simTime -= 86_400;
      resetTrips();
    }

    void ensureTrips();
    if (now - lastEviction > 2000) {
      evictFinishedTrips();
      lastEviction = now;
    }

    const dots: Dot[] = [];
    const counts = new Map<Mode, number>();
    for (const trip of state.trips.values()) {
      const position = positionAt(trip, state.simTime);
      if (!position || state.canceled.has(trip.id)) continue;
      counts.set(trip.mode, (counts.get(trip.mode) ?? 0) + 1);
      if (state.enabled.has(trip.mode)) {
        dots.push({ id: trip.id, position, colorKey: trip.colorKey, mode: trip.mode });
      }
    }
    dots.sort((a, b) => MODES[a.mode].dotRadius - MODES[b.mode].dotRadius);

    const scaleBefore = groundScale();
    raiseGround(loadedMap);
    // The camera rises with the ground under it without counting as a move, and
    // deck.gl, which finds what's clicked, only looks again when the map moves.
    if (groundScale() !== scaleBefore) loadedMap.fire("move");
    if (state.live) advanceTracks();
    if (ride) rideFrame(dt);
    else if (film?.running) film.frame(now);
    else followSelected();
    const ferries = ferryDots();
    overlay.setProps({ layers: buildLayers(dots, ferries, loadedMap.getZoom()) });

    if (now - lastPanelUpdate > 250) {
      keepClockRight();
      if (wantedLight() !== state.light) changeLight(loadedMap);
      updatePanel(counts, ferries.length);
      updateVehicleCard();
      if (filmCaption) morph(els.filmCaption, filmCaption());
      lastPanelUpdate = now;
    }
  };
  requestAnimationFrame(frame);

  // Handy for poking at the app from the console or test scripts; dev builds only.
  if (import.meta.env.DEV) {
    Object.assign(window, { pulse: { map: loadedMap, selectStation, selectTrip, state } });
  }
}

main().catch((err) => {
  console.error(err);
  sayLoading(err instanceof StartError ? err.message : "Något gick fel när sidan skulle starta.", true);
});
