// "Åk med": along with one vehicle, above and below the ground (the camera is in ../ride.ts).
import { LngLat, Map as MapboxMap } from "mapbox-gl/esm";
import type { Mode } from "../api";
import { actualTime, ferryAt, timetableTime } from "../boarding";
import type { PathPoint } from "../bridges";
import { clearTrack } from "../city";
import type { Light } from "../daylight";
import { escapeHtml } from "../format";
import { liveTime, type LiveTrack, tracks } from "../live";
import { morph } from "../morph";
import { badgeStyle, color, type ColorKey, MODES } from "../palette";
import { preload } from "../preload";
import {
  type Build,
  buildFor,
  BUILDS,
  createRideCamera,
  DECK_M,
  isAlong,
  placeCars,
  type PlacedCar,
  shipBuild,
  speedAt,
  trainBuild,
  trainLength,
} from "../ride";
import { type AnimatedTrip, positionAt, type Travel } from "../trips";
import { isDeep, isUnderground } from "../tunnels";
import { createTunnel, depthAt, type Outside } from "../underground";
import { stationNameAt } from "./carModels";
import { setSpeed, togglePause } from "./controls";
import { ferryDots, LIVE_STYLE, liveShown } from "./data";
import { els } from "./elements";
import { hideFilmCaption, setFilmCaption, showFilmControls } from "./film";
import { stopFollowing } from "./follow";
import { darkness } from "./light";
import { hideLate, setNote } from "./notes";
import { onMap, selectedFerry, selectedPosition } from "./selection";
import { padMap } from "./sidebar";
import { map, MAX_PITCH, state } from "./state";

export let ride: {
  camera: ReturnType<typeof createRideCamera>;
  /** The vehicle's path right now, and the time on that path's clock. */
  travel(): Travel | undefined;
  time(): number;
  colorKey: ColorKey;
  viewBefore: { center: [number, number]; zoom: number; pitch: number; bearing: number };
  startedAt: number;
  /** When the camera first got there; 0 until then. */
  aimedAt: number;
  /** Everything drawn as models in the last frame. */
  cars: PlacedCar[];
  tunnel: ReturnType<typeof createTunnel>;
  /** Makes the tunnel, in the light there is outside. */
  dig: () => ReturnType<typeof createTunnel>;
  /** Whether the camera is in a tunnel, and when it last went through a mouth. */
  below: boolean | null;
  /** Waiting for the last picture of this side of a mouth. */
  crossing: boolean;
  throughAt: number;
} | null = null;

/** Meters around the camera's vehicle where others are drawn as models. */
const CARS_WITHIN_M = 2500;
const SAME_TUNNEL_M = 20;
const RIDE_MAX_PITCH = 85;
/** The sky low down and the ground, as seen from inside a tunnel. */
const OUTSIDE: Record<Light, Outside> = {
  dawn: { sky: [226, 204, 200], ground: [214, 204, 202] },
  day: { sky: [206, 224, 238], ground: [246, 246, 243] },
  dusk: { sky: [92, 78, 104], ground: [62, 56, 70] },
  night: { sky: [27, 31, 46], ground: [14, 14, 15] },
};
/** Longest wait behind the dark for a GPS vehicle's direction. */
const RIDE_WAIT_MS = 25_000;

/**
 * A GPS vehicle's fixes as a path to travel along. With a single fix, or a ship
 * lying still (whose fixes only drift about), the path is a meter long and
 * points the way the vehicle says it's facing.
 */
export function trackTravel({ vehicle, path, timestamps, position }: LiveTrack): Travel {
  const still = vehicle.kind === "ship" && vehicle.speed !== null && vehicle.speed < 2;
  if ((path.length < 2 || still) && vehicle.bearing !== null) {
    const rad = (vehicle.bearing * Math.PI) / 180;
    const [lon, lat] = position;
    const behind: [number, number] = [
      lon - Math.sin(rad) / (111_320 * Math.cos((lat * Math.PI) / 180)),
      lat - Math.cos(rad) / 111_320,
    ];
    const end = timestamps[timestamps.length - 1]!;
    return { path: [behind, position], timestamps: [end - 1, end], start: end - 1, end };
  }
  return { path, timestamps, start: timestamps[0]!, end: timestamps[timestamps.length - 1]! };
}

/** The moment a GPS vehicle is drawn at: it waits at its first and latest fix. */
export function trackTime(track: LiveTrack): number {
  const { start, end } = trackTravel(track);
  return Math.max(start, Math.min(liveTime(), end));
}

export function tripBuild(trip: AnimatedTrip): Build {
  const route = state.network?.routes[trip.route];
  return buildFor(trip.mode, route?.desc ?? "", route?.name ?? "");
}
export const trackBuild = ({ vehicle }: LiveTrack): Build =>
  vehicle.kind === "ship" ? shipBuild(vehicle.operator, vehicle.name, vehicle.length) : trainBuild(vehicle.name);

export function isNearRide(position: PathPoint | null): boolean {
  if (!position || !map || !ride) return false;
  const travel = ride.travel();
  const here = travel && positionAt(travel, ride.time());
  if (!here) return false;
  return Math.hypot((position[0] - here[0]) * 56_800, (position[1] - here[1]) * 111_320) < CARS_WITHIN_M;
}

/** Whether a bus is inside the rock, in Slussen's terminal. */
export const inRock = (kind: Mode | "regional", position: PathPoint | null): boolean => kind === "bus" && position !== null && isDeep(position);

export function nearbyCars(): PlacedCar[] {
  const cars: PlacedCar[] = [];
  const ridden = ride?.travel();
  const riddenKind = kindOfRide();
  const add = (travel: Travel, t: number, build: Build, height = 0, kind?: Mode | "regional", sameLine = false) => {
    if (kind && inRock(kind, positionAt(travel, t))) return;
    const placed = placeCars(travel, t, build, height, kind);
    // The ridden train is shown wherever it runs, and so are whole trains it meets
    // in its tunnel. Others go out of sight car by car as they enter theirs.
    const shown = !kind || travel === ridden || !placed.some((car) => isUnderground(kind, car.position))
      || (ridden && kind === riddenKind && placed.every((car) => isAlong(ridden.path, car.position, SAME_TUNNEL_M)));
    for (const car of placed) {
      const settled = ridden && sameLine ? ride!.tunnel.settle(car, ridden, ride!.time()) : null;
      if (settled === "gone") continue;
      if (!settled && ridden && kind === "metro" && riddenKind === "metro" && ride!.tunnel.hides(car, ridden, ride!.time())) continue;
      if (settled) cars.push(settled);
      else if (shown || !isUnderground(kind, car.position)) cars.push(car);
    }
  };
  if (ride?.below && ridden) {
    // Only trains on the same line share its tunnel.
    for (const trip of state.visibleTrips) {
      if (trip.colorKey === ride.colorKey && isNearRide(positionAt(trip, state.simTime))) cars.push(...placeCars(trip, state.simTime, tripBuild(trip), 0, trip.mode));
    }
    return ride.tunnel.place(cars, ridden, ride.time());
  }
  const onRails = state.selected !== null && riddenKind !== "bus" && riddenKind !== "ferry";
  for (const trip of state.visibleTrips) {
    if (isNearRide(positionAt(trip, state.simTime))) add(trip, state.simTime, tripBuild(trip), DECK_M * (ferryAt(trip, state.simTime)?.up ?? 0), trip.mode, onRails && trip.colorKey === ride?.colorKey);
  }
  for (const ferry of ferryDots()) {
    if (isNearRide(positionAt(ferry, state.simTime))) add(ferry, state.simTime, ferry.bus ? BUILDS.roadFerryWithBus : BUILDS.roadFerry);
  }
  for (const track of liveShown()) {
    if (!isNearRide(track.position)) continue;
    add(trackTravel(track), trackTime(track), trackBuild(track), 0, track.vehicle.kind === "train" ? "regional" : undefined);
  }
  return cars;
}

const IN_ROCK = "Bussen är i Slussens terminal, inne i berget.";

export function startRide(): void {
  const position = selectedPosition();
  if (!map || ride || !position) return;
  if (inRock(kindOfRide() ?? "rail", position)) {
    setNote(IN_ROCK, { ms: 6000 });
    return;
  }
  const { selected, liveSelected } = state;
  const trip = selected && state.trips.get(selected.id);
  const track = liveSelected ? tracks.get(liveSelected) : undefined;
  const ferry = selectedFerry();
  const build = trip ? tripBuild(trip) : track ? trackBuild(track) : BUILDS.roadFerry;
  const { lng, lat } = map.getCenter();
  preload(LngLat.convert(onMap(position)));
  stopFollowing();
  hideLate();
  setNote(null);
  // Faster than this is a blur, and the ride is over in moments.
  if (state.speed > 10) setSpeed(1);
  if (state.paused) togglePause();
  // Again when the light changes, for the view out of its mouths.
  const dig = () => createTunnel(trainLength(build), color(state.theme, trip?.colorKey ?? "regional"), OUTSIDE[state.light], trip?.mode === "metro", stationNameAt);
  ride = {
    camera: createRideCamera(map, build, trip?.mode ?? (track?.vehicle.kind === "train" ? "regional" : undefined)),
    // Undefined once a GPS vehicle has left the feed.
    travel: () => trip ?? (ferry && selectedFerry()) ?? (track && tracks.get(track.vehicle.id) === track ? trackTravel(track) : undefined),
    time: () => (track ? trackTime(track) : state.simTime),
    colorKey: trip?.colorKey ?? (track ? LIVE_STYLE[track.vehicle.kind].colorKey : "roadFerry"),
    viewBefore: { center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
    startedAt: performance.now(),
    aimedAt: 0,
    cars: [],
    tunnel: dig(),
    dig,
    below: null,
    crossing: false,
    throughAt: 0,
  };
  els.film.hidden = false;
  els.film.dataset.mode = "ride";
  els.filmDark.dataset.on = "";
  document.documentElement.dataset.film = "";
  setFilmCaption(rideCaption);
  morph(els.filmCaption, rideCaption());
  delete els.filmCaption.dataset.hidden;
  els.filmExit.focus({ preventScroll: true });
  showFilmControls();
}

/** Puts the map's next picture on top of it, to fade over to what comes after. */
export function keepNextPicture(map: MapboxMap, canvas: HTMLCanvasElement, then: () => void): void {
  // Copied as soon as it's drawn, since the picture isn't kept between frames.
  map.once("render", () => {
    const picture = map.getCanvas();
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext("2d")!.drawImage(picture, 0, 0);
    canvas.dataset.on = "";
    then();
  });
  map.triggerRepaint();
}

/**
 * Moves the camera behind the ridden vehicle. It goes through a tunnel's mouth
 * after the train, and the two scenes, which are seen from the same place, fade
 * into each other there.
 */
function moveRideCamera(map: MapboxMap, travel: Travel, dt: number): boolean {
  if (!ride) return false;
  const { camera, tunnel } = ride;
  const onRails = state.selected !== null && kindOfRide() !== "bus" && kindOfRide() !== "ferry";
  const below = onRails && (tunnel.pose(travel, ride.time(), 0, 1)?.below ?? false);
  if (ride.below === null) ride.below = below;
  else if (below !== ride.below && !ride.crossing) {
    const crossing = ride;
    crossing.crossing = true;
    keepNextPicture(map, els.filmLast, () => {
      crossing.crossing = false;
      crossing.below = !crossing.below;
      crossing.throughAt = performance.now();
    });
  }
  darkness.on = ride.below;
  return camera.frame(travel, ride.time(), dt, ridesFerry(),
    (look, distance) => (onRails ? tunnel.pose(travel, ride!.time(), look, distance) : null), (distance) => (ride!.below ? tunnel.rise(travel, ride!.time(), distance) : 0));
}

/** Whether the ridden vehicle is a bus on a ferry. */
function ridesFerry(): boolean {
  const trip = ride && state.selected ? state.trips.get(state.selected.id) : undefined;
  return trip !== undefined && ferryAt(trip, state.simTime)?.waiting === false;
}

/** What is being ridden, as far as tracks go: an SL mode, or a train of another operator. */
function kindOfRide(): Mode | "regional" | undefined {
  if (state.selected) return state.trips.get(state.selected.id)?.mode;
  return state.liveSelected && tracks.get(state.liveSelected)?.vehicle.kind === "train" ? "regional" : undefined;
}

/** Leaves out houses standing on the ridden vehicle's way. Where it's in a tunnel they stay. */
function makeWayForRide(map: MapboxMap): void {
  const travel = ride?.travel();
  if (!travel) return;
  const kind = kindOfRide();
  const stretches: [number, number][][] = [[]];
  for (const point of travel.path) {
    if (kind && isUnderground(kind, point)) stretches.push([]);
    else stretches.at(-1)!.push(onMap(point));
  }
  // Buses keep to their streets, but the timetable's line can graze a corner.
  clearTrack(map, stretches, kind === undefined || kind === "bus" || kind === "ferry" ? 3 : 9);
}

export function rideFrame(dt: number): void {
  if (!ride || !map) return;
  // The camera moves once the picture has faded, and shows when the map has loaded.
  const since = performance.now() - ride.startedAt;
  if (since < 700) return;
  if (map.getMaxPitch() !== RIDE_MAX_PITCH) {
    map.setMaxPitch(RIDE_MAX_PITCH);
    makeWayForRide(map);
  }
  const travel = ride.travel();
  if (travel && travel.path.length >= 2) ride.aimedAt ||= performance.now();
  // A GPS vehicle new to the map has one fix, and no direction until the next.
  if (travel && travel.path.length < 2 && since < RIDE_WAIT_MS) return;
  if (travel && inRock(kindOfRide() ?? "rail", positionAt(travel, ride.time()))) {
    stopRide();
    setNote(IN_ROCK, { ms: 6000 });
    return;
  }
  const running = travel && moveRideCamera(map, travel, dt);
  if (!running) {
    const live = state.liveSelected !== null;
    stopRide();
    setNote(live ? "Ingen ny position har kommit in." : "Turen är slut.", { ms: 5000 });
    return;
  }
  if ("on" in els.filmLast.dataset && performance.now() > ride.throughAt) delete els.filmLast.dataset.on;
  if ("on" in els.filmDark.dataset && map.getPitch() > MAX_PITCH && (ride.below || map.areTilesLoaded() || performance.now() - ride.aimedAt > 4000)) delete els.filmDark.dataset.on;
}

export function stopRide(): void {
  if (!ride || !map) return;
  const { viewBefore } = ride;
  ride = null;
  darkness.on = false;
  hideFilmCaption();
  delete els.film.dataset.mode;
  delete els.filmDark.dataset.on;
  delete els.filmLast.dataset.on;
  delete document.documentElement.dataset.film;
  els.film.hidden = true;
  if (document.fullscreenElement) void document.exitFullscreen();
  // Down to a pitch the map allows before the limit comes back.
  map.jumpTo({ pitch: Math.min(map.getPitch(), MAX_PITCH) });
  map.setMaxPitch(MAX_PITCH);
  clearTrack(map, null);
  padMap(false);
  // Out again, but to where the vehicle has got to.
  map.flyTo({ ...viewBefore, center: onMap(selectedPosition() ?? viewBefore.center), duration: 1800 });
  els.vehicle.querySelector<HTMLElement>(".vehicle__ride")?.focus({ preventScroll: true });
}

/** Line, destination, next stop and speed. */
function rideCaption(): string {
  const travel = ride?.travel();
  if (!ride || !travel) return "";
  let badge = "";
  let title = "";
  let sub = "";
  const details = state.selected?.details;
  const trip = state.selected ? state.trips.get(state.selected.id) : undefined;
  const ferry = selectedFerry();
  const vehicle = state.liveSelected ? tracks.get(state.liveSelected)?.vehicle : undefined;
  // GPS vehicles report their own speed.
  const speed = `${Math.round(vehicle?.speed ?? speedAt(travel, ride.time()) * 3.6)} km/h`;
  if (trip) {
    badge = state.network?.routes[trip.route]?.name ?? "";
    title = details ? `mot ${details.headsign}` : MODES[trip.mode].label;
    const t = timetableTime(trip, state.simTime) - trip.delay;
    const next = details?.calls.find((c) => c.departure >= t);
    if (next) {
      const minutes = Math.round((actualTime(trip, next.arrival + trip.delay) - state.simTime) / 60);
      const ferry = ferryAt(trip, state.simTime);
      const depth = Math.round(depthAt(trip, state.simTime));
      sub = ferry ? `${ferry.waiting ? "Väntar på" : "Ombord på"} ${ferry.ferry}` : next.arrival <= t ? `Vid ${next.name}` : `${next.name} ${minutes < 1 ? "strax" : `om ${minutes} min`}`;
      if (depth >= 3) sub += `, ${depth} m under marken`;
    }
  } else if (ferry) {
    title = ferry.route;
    sub = `${ferry.from} → ${ferry.to}`;
  } else if (vehicle) {
    title = vehicle.name;
    sub = travel.path.length < 2 ? "Väntar på nästa position…" : vehicle.to ? `mot ${vehicle.to}` : vehicle.operator;
  }
  const tile = badge ? `<span class="vehicle__badge" style="${badgeStyle(color(state.theme, ride.colorKey))}">${escapeHtml(badge)}</span>` : "";
  return `${tile}<strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span><em>${speed}</em>`;
}

/** Dragging looks around; let go and the view swings back to the front. */
export function setupRideLook(): void {
  let lastX: number | null = null;
  els.film.addEventListener("pointerdown", (e) => {
    if (!ride || (e.target as Element).closest("button")) return;
    lastX = e.clientX;
    els.film.setPointerCapture(e.pointerId);
    ride.camera.setDragging(true);
  });
  els.film.addEventListener("pointermove", (e) => {
    if (!ride || lastX === null) return;
    ride.camera.turn(((lastX - e.clientX) / window.innerWidth) * 2.6);
    lastX = e.clientX;
  });
  const release = () => {
    lastX = null;
    ride?.camera.setDragging(false);
  };
  els.film.addEventListener("pointerup", release);
  els.film.addEventListener("pointercancel", release);
}
