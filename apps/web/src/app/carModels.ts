// Vehicles as 3D models on the map and on rides, with the stations and tunnels around them.
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { type Mode, MODE_BITS } from "../api";
import { ferryAt } from "../boarding";
import type { PathPoint } from "../bridges";
import { BUS_STOPS_FROM_ZOOM, busStopLayers } from "../busStops";
import { HOUSES_LAYER } from "../city";
import type { Light } from "../daylight";
import type { FerryTrip } from "../ferries";
import { groundScale } from "../ground";
import type { LiveTrack } from "../live";
import { getModel, type ModelKey } from "../models";
import type { Theme } from "../palette";
import { type Build, BUILDS, DECK_M, placeCars, type PlacedCar } from "../ride";
import { stationLayers } from "../stations";
import { trackLayers } from "../tracks";
import { positionAt, type Travel } from "../trips";
import { isUnderground } from "../tunnels";
import type { TunnelPiece } from "../underground";
import { BOTH_SIDES } from "./layers";
import { TUNNEL_TOP } from "./light";
import { inRock, ride, trackBuild, trackTime, trackTravel, tripBuild } from "./ride";
import { onMap } from "./selection";
import { type Dot, map, state } from "./state";
import { stationDots } from "./stationDots";

/** From here vehicles are models on the map too, about when the houses have risen. */
const MODELS_FROM_ZOOM = 15.1;
/** Faster than this they'd only flicker by. */
const MODELS_MAX_SPEED = 60;
const MODELS_GROW_MS = 350;
export let modelSize = 0;
let modelsAt = 0;

/** What a car on the map belongs to, to open its card. */
export type Vehicle = Dot | FerryTrip | LiveTrack;
export interface MapCar extends PlacedCar {
  vehicle: Vehicle;
}

/** The vehicles in view close up, as models. Those further off, or in a tunnel, stay dots. */
export function modelsInView(dots: Dot[], ferries: FerryTrip[], live: LiveTrack[], zoom: number) {
  const now = performance.now();
  const on = zoom >= MODELS_FROM_ZOOM && state.speed <= MODELS_MAX_SPEED;
  modelSize = Math.min(1, Math.max(0, modelSize + ((on ? 1 : -1) * (now - modelsAt)) / MODELS_GROW_MS));
  modelsAt = now;
  const cars: MapCar[] = [];
  const vehicles = new Set<object>();
  if (!map || modelSize === 0) return { cars, vehicles, size: 0 };

  const { lng, lat } = map.getCenter();
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const metersPerPixel = 39_960 / 2 ** zoom;
  const reach = Math.hypot(width, height) * metersPerPixel * 1.3;
  /** Room for a train whose middle is out of the picture. */
  const margin = 150 / metersPerPixel;
  // Not quite to scale from high up, or the buses would be specks.
  const larger = (most: number) => modelSize * Math.min(most, Math.max(1, 2 ** (16.3 - zoom)));
  const add = (vehicle: Vehicle, position: PathPoint | null, travel: () => Travel, t: number, build: () => Build, up = 0, kind?: Mode | "regional") => {
    if (!position || Math.hypot((position[0] - lng) * 56_800, (position[1] - lat) * 111_320) > reach) return;
    const { x, y } = map!.project(onMap(position));
    if (x < -margin || y < -margin || x > width + margin || y > height + margin) return;
    if (kind && (isUnderground(kind, position) || inRock(kind, position))) return;
    const real = build();
    const placed = placeCars(travel(), t, { ...real, scale: real.scale * larger(real.cars.length > 2 || real.cars[0]!.length > 40 ? 1.25 : 1.7) }, up, kind);
    if (placed.length === 0) return;
    vehicles.add(vehicle);
    for (const car of placed) if (!kind || !isUnderground(kind, car.position)) cars.push({ ...car, vehicle });
  };
  for (const dot of dots) {
    const trip = state.trips.get(dot.id)!;
    add(dot, dot.position, () => trip, state.simTime, () => tripBuild(trip), DECK_M * (ferryAt(trip, state.simTime)?.up ?? 0), dot.mode);
  }
  for (const ferry of ferries) {
    add(ferry, positionAt(ferry, state.simTime), () => ferry, state.simTime, () => (ferry.bus ? BUILDS.roadFerryWithBus : BUILDS.roadFerry));
  }
  for (const track of live) {
    add(track, track.position, () => trackTravel(track), trackTime(track), () => trackBuild(track), 0, track.vehicle.kind === "train" ? "regional" : undefined);
  }
  return { cars, vehicles, size: modelSize };
}

/** Windows are dark in daylight; otherwise the lights are on. */
const GLASS: Record<Theme, [number, number, number]> = {
  light: [44, 54, 66],
  dark: [255, 214, 150],
};

/** The station a train stops at there, for the signs underground. */
export function stationNameAt(lon: number, lat: number): string | undefined {
  const bit = MODE_BITS[state.trips.get(state.selected?.id ?? -1)?.mode ?? "rail"];
  let best = { away: 300, name: undefined as string | undefined };
  for (const { position, modes, name } of stationDots) {
    if (!(modes & bit)) continue;
    const away = Math.hypot((position[0] - lon) * 56_800, (position[1] - lat) * 111_320);
    if (away < best.away) best = { away, name };
  }
  return best.name;
}

/** The tunnel around the ridden train, with its stations' signs, when the camera is down there. */
export function tunnelLayers() {
  const travel = ride?.below ? ride.travel() : undefined;
  const pieces = ride && travel ? ride.tunnel.pieces(travel, ride.time()) : [];
  return pieces.map((piece, i) => new SimpleMeshLayer<TunnelPiece>({
    id: `tunnel-${i}${piece.picture ? "-signs" : ""}`,
    ...{ beforeId: TUNNEL_TOP },
    data: [piece],
    mesh: piece.mesh,
    ...(piece.picture && { texture: piece.picture }),
    getPosition: (d) => d.position,
    getColor: [255, 255, 255],
    parameters: BOTH_SIDES,
    material: false,
  }));
}

/** The metro's tracks and stations in view, or around the ridden vehicle. */
export function metroStations(zoom: number) {
  if (!map) return null;
  const { here, reach } = around(zoom);
  const view = {
    light: state.light,
    zoom,
    center: here,
    reach,
    ride: ride !== null,
    place: ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" },
  };
  const { under, over } = stationLayers(view);
  return { under: [...trackLayers(view), ...under], over };
}

/** The bus stops' poles in view, or around the ridden vehicle. */
export function busStopPoles(zoom: number) {
  if (!map || ride?.below || !state.showStations || !state.enabled.has("bus") || (zoom < BUS_STOPS_FROM_ZOOM && !ride)) return [];
  const { here, reach } = around(zoom);
  return busStopLayers({
    light: state.light,
    center: here,
    reach: ride ? 700 : reach,
    // Enlarged like the buses, and a little more to be seen.
    size: 1.5 * (ride ? 1 : Math.min(1.7, Math.max(1, 2 ** (16.3 - zoom)))),
    pickable: !ride,
    place: ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" },
  });
}

const RADIANS = Math.PI / 180;
/** Half of what the map's camera takes in from top to bottom. */
const HALF_VIEW = (36.87 / 2) * RADIANS;
const FARTHEST_M = 5000;

/** What's in the middle: the map's center or the ridden vehicle, and how many meters around it can be seen. */
export function around(zoom: number, farthest = FARTHEST_M): { here: [number, number]; reach: number } {
  const travel = ride?.travel();
  const at = travel && positionAt(travel, ride!.time());
  const { lng, lat } = map!.getCenter();
  const { clientWidth: width, clientHeight: height } = map!.getContainer();
  // A tilted map shows more the further up in the picture: the top corners are the farthest.
  const pitch = map!.getPitch() * RADIANS;
  const top = Math.min(pitch + HALF_VIEW, 84 * RADIANS);
  const ahead = (height / 2 / Math.tan(HALF_VIEW)) * (Math.cos(pitch) * Math.tan(top) - Math.sin(pitch));
  const aside = ((width / 2) * Math.cos(pitch)) / Math.cos(top);
  const seen = Math.min(farthest, (Math.hypot(ahead, aside) * 1.1 * 39_960) / 2 ** zoom);
  return { here: at ? [at[0], at[1]] : [lng, lat], reach: ride ? (farthest > FARTHEST_M ? 8000 : 1500) : seen };
}

const PORTAL: Record<Light, [number, number, number]> = { dawn: [214, 204, 206], day: [255, 255, 255], dusk: [144, 134, 152], night: [110, 114, 130] };

/** The mouths of the tunnels on the ridden train's way. */
export function portalLayers() {
  const travel = ride && !ride.below && state.selected ? ride.travel() : undefined;
  const portals = ride && travel ? ride.tunnel.portals(travel, ride.time()) : [];
  return portals.map((portal, i) => new SimpleMeshLayer<TunnelPiece>({
    id: `portal-${i}`,
    ...{ slot: "middle", beforeId: HOUSES_LAYER },
    data: [portal],
    mesh: portal.mesh,
    parameters: BOTH_SIDES,
    getPosition: ({ position: [lon, lat, up] }) => [lon, lat, up * groundScale()],
    getColor: PORTAL[state.light],
    material: false,
    updateTriggers: { getColor: state.light, getPosition: groundScale() },
  }));
}

/** One set of layers per kind of car, drawn as many times as there are of it. */
export function carLayers(cars: PlacedCar[], place: { slot?: string; beforeId?: string }) {
  const byModel = new Map<ModelKey, PlacedCar[]>();
  for (const car of cars) {
    const group = byModel.get(car.model);
    if (group) group.push(car);
    else byModel.set(car.model, [car]);
  }
  const { theme } = state;
  const daylight = !ride?.below && theme === "light";
  return [...byModel].flatMap(([key, data]) => {
    const { body, glass } = getModel(key);
    const part = (name: string, mesh: typeof body, getColor: [number, number, number], lit = true) =>
      new SimpleMeshLayer<PlacedCar>({
        id: `car-${key}-${name}`,
        ...place,
        data,
        pickable: !ride,
        mesh,
        parameters: BOTH_SIDES,
        getPosition: (car) => [...car.position, car.height],
        getOrientation: (car) => [car.pitch, car.yaw, 0],
        getScale: (car) => [car.scale, car.scale, car.scale],
        getColor,
        material: lit ? { ambient: 0.62, diffuse: 0.5, shininess: 24, specularColor: [40, 40, 40] } : false,
        updateTriggers: { getColor: theme },
      });
    return [
      part("body", body, daylight ? [255, 255, 255] : [224, 226, 236]),
      // Lit windows glow evenly; daylight falls on dark ones.
      part("glass", glass, GLASS[daylight ? theme : "dark"], daylight),
    ];
  });
}
