// Ride along: the camera sits just behind and above one vehicle and travels with
// it, looking down the line. Vehicles close by are drawn as 3D models (models.ts)
// whose cars follow the track, since a dot says little from there.
import { MercatorCoordinate, type Map as MapboxMap } from "mapbox-gl/esm";
import type { Mode } from "./api";
import { surfaceAt, type PathPoint, type Traffic } from "./bridges";
import { heightAt } from "./ground";
import { SHIP_MODEL_LENGTH, type ModelKey } from "./models";
import { locate, walk, type Travel } from "./trips";
import type { ClosePose } from "./underground";

type Point = [number, number];

/** What a vehicle is made of, front to back, and where the camera rides. */
export interface Build {
  /** Each car's model and length in meters. */
  cars: { model: ModelKey; length: number }[];
  /** Enlargement, so narrow vehicles hold up among the houses. */
  scale: number;
  /** Camera distance behind the vehicle's middle, and height above the ground, in meters. */
  back: number;
  up: number;
}

const cars = (length: number, ...models: ModelKey[]) => models.map((model) => ({ model, length }));

/** The whole train as drawn, in meters. */
export const trainLength = ({ cars: train, scale }: Build): number => train.reduce((sum, car) => sum + car.length, 0) * scale;

/** The camera keeps a distance behind the last car, whatever the length. */
function build(train: Build["cars"], clearance: number, up: number, scale = 1.4): Build {
  return { cars: train, scale, up, back: (train.reduce((sum, car) => sum + car.length, 0) * scale) / 2 + clearance };
}
const railway = (...parts: Build["cars"][]) => build(parts.flat(), 60, 26);

const C20 = cars(15.5, "c20Front", "c20Mid", "c20Rear");
const C30 = cars(17.4, "c30Front", "c30Mid", "c30Mid", "c30Rear");

export const BUILDS = {
  redBus: build(cars(12, "redBus"), 33, 14),
  blueBus: build([...cars(12, "blueBusFront"), ...cars(7, "blueBusRear")], 33, 15),
  c20: railway(C20, C20, C20),
  c30: railway(C30, C30),
  x60: railway(cars(17.8, "x60Front", "x60Mid", "x60Power", "x60Mid", "x60Mid", "x60Rear")),
  a35: build(cars(10.3, "a35Front", "a35Mid", "a35Rear"), 39, 18),
  a36: build(cars(10.3, "a35Front", "a35Mid", "a35Mid", "a35Rear"), 39, 18),
  a32: build(cars(9.9, "a32Front", "a32Mid", "a32Rear"), 39, 18),
  roslagsbanan: build(cars(20, "x15pFront", "x15pMid", "x15pRear"), 48, 21),
  saltsjobanan: build(cars(17.6, "c11Front", "c11Mid", "c11Rear"), 46, 20),
  x40: railway(cars(27, "x40Front", "x40Mid", "x40Rear")),
  er1: railway(cars(26, "er1Front", "er1Power", "er1Mid", "er1Rear")),
  x3: railway(cars(23, "x3Front", "x3Power", "x3Mid", "x3Rear")),
  x2000: railway(cars(17.7, "x2000Power"), cars(24, "x2000Mid", "x2000Mid", "x2000Mid", "x2000Mid", "x2000Rear")),
  intercity: railway(cars(15.6, "rc6"), cars(26.4, "coachMid", "coachMid", "coachMid", "coachRear")),
  archipelagoBoat: build(cars(38, "archipelagoBoat"), 52, 26, 1.3),
  commuterBoat: build(cars(25, "commuterBoat"), 41, 20, 1.3),
  djurgardenFerry: build(cars(32, "djurgardenFerry"), 44, 22, 1.3),
  roadFerry: build(cars(60, "roadFerry"), 68, 34, 1.2),
  roadFerryWithBus: build(cars(60, "roadFerryWithBus"), 68, 34, 1.2),
} satisfies Record<string, Build>;

/** What runs on a line of SL's, by its description in the timetable and its number. */
export function buildFor(mode: Mode, desc: string, line: string): Build {
  switch (mode) {
    case "bus":
      return desc === "blåbuss" ? BUILDS.blueBus : BUILDS.redBus;
    case "ferry":
      return desc !== "Pendelbåt" ? BUILDS.archipelagoBoat : line === "82" ? BUILDS.djurgardenFerry : BUILDS.commuterBoat;
    case "metro":
      return desc.includes("röda") ? BUILDS.c30 : BUILDS.c20;
    case "rail":
      return BUILDS.x60;
    case "tram":
      if (desc === "Roslagsbanan") return BUILDS.roslagsbanan;
      if (desc === "Saltsjöbanan") return BUILDS.saltsjobanan;
      if (desc === "Nockebybanan") return BUILDS.a32;
      return desc === "Lidingöbanan" ? BUILDS.a36 : BUILDS.a35;
  }
}

/** The usual train of a regional or long-distance product. */
export function trainBuild(name: string): Build {
  if (/mälartåg/i.test(name)) return BUILDS.er1;
  if (/arlanda/i.test(name)) return BUILDS.x3;
  if (/snabbtåg/i.test(name)) return BUILDS.x2000;
  if (/regional/i.test(name)) return BUILDS.x40;
  return BUILDS.intercity;
}

/** A ship of the kind and length it reports; the big ferry lines have their own livery. */
export function shipBuild(kind: string, name: string, length = SHIP_MODEL_LENGTH): Build {
  const model: ModelKey =
    kind === "Tankfartyg" ? "tanker"
    : kind !== "Passagerarfartyg" ? (length < 130 ? "coaster" : "containerShip")
    : /viking|cinderella|gabriella|amorella/i.test(name) ? "vikingShip"
    : /silja|baltic (queen|princess)|victoria|tallink/i.test(name) ? "siljaShip"
    : "cruiseShip";
  return { cars: cars(SHIP_MODEL_LENGTH, model), scale: length / SHIP_MODEL_LENGTH, back: 70 + length * 1.5, up: 20 + length * 0.5 };
}

const M_PER_DEG_LAT = 111_320;
const metersEast = (lat: number) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/** Meters east and north from a to b. */
function offset(a: PathPoint, b: PathPoint): Point {
  return [(b[0] - a[0]) * metersEast(a[1]), (b[1] - a[1]) * M_PER_DEG_LAT];
}

function move(p: PathPoint, east: number, north: number): Point {
  return [p[0] + east / metersEast(p[1]), p[1] + north / M_PER_DEG_LAT];
}

/** The stretch a car is on, from behind it to where it's about to be. */
export function stretchOf({ position, yaw }: PlacedCar): [Point, Point] {
  const [east, north] = [Math.cos((yaw * Math.PI) / 180), Math.sin((yaw * Math.PI) / 180)];
  return [move(position, -east * 15, -north * 15), move(position, east * 50, north * 50)];
}

/** Whether a point is within some meters of a path. */
export function isAlong(path: PathPoint[], point: Point, meters: number): boolean {
  return path.some((b, i) => {
    if (i === 0) return false;
    const a = path[i - 1]!;
    const [ax, ay] = offset(point, [a[0], a[1]]);
    const [bx, by] = offset(point, [b[0], b[1]]);
    const [dx, dy] = [bx - ax, by - ay];
    const share = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(ax + dx * share, ay + dy * share) < meters;
  });
}

/** One car standing on the map. */
export interface PlacedCar {
  model: ModelKey;
  position: Point;
  /** Degrees counterclockwise from east. */
  yaw: number;
  /** Degrees nose down, on a slope. */
  pitch: number;
  scale: number;
  /** Meters above the sea: the ground's height, and a ferry's deck. */
  height: number;
}

/** How high a road ferry's deck is as drawn, in meters. */
export const DECK_M = 2.9;

/** Rails are laid evenly over uneven ground: the height at a point is an average along the track. */
function railHeight(path: PathPoint[], at: { index: number; point: PathPoint }, meters: number, kind?: Traffic): number {
  // The metro's have their real height, already even (scripts/tracks.py).
  if (kind === "metro") return surfaceAt(walk(path, at, meters), kind);
  const samples = [-70, -35, 0, 35, 70].map((d) => surfaceAt(walk(path, at, meters + d), kind));
  return Math.max(samples[2]!, samples.reduce((sum, h) => sum + h, 0) / samples.length);
}

/** The vehicle's cars, each laid along its own stretch of the path. Empty when it isn't running. */
export function placeCars(travel: Travel, t: number, { cars: train, scale }: Build, height = 0, kind?: Traffic): PlacedCar[] {
  const at = locate(travel, t);
  if (!at) return [];
  let ahead = (train.reduce((sum, car) => sum + car.length, 0) * scale) / 2;
  const onRails = train.length > 2;
  const groundAt = (point: PathPoint, meters: number) => (onRails ? railHeight(travel.path, at, meters, kind) : surfaceAt(point, kind));
  return train.map(({ model, length }) => {
    const front = walk(travel.path, at, ahead);
    const frontUp = groundAt(front, ahead);
    ahead -= length * scale;
    const rear = walk(travel.path, at, ahead);
    const rearUp = groundAt(rear, ahead);
    const [east, north] = offset(rear, front);
    const position: Point = [(front[0] + rear[0]) / 2, (front[1] + rear[1]) / 2];
    // On a street that slopes sideways, clear of the higher side.
    const [sideEast, sideNorth] = [(north / (length * scale)) * 1.8, (-east / (length * scale)) * 1.8];
    // The metro has its own bed, and beside it at a tunnel's mouth is the ground above.
    const sides = kind === "metro" ? [] : [position, move(position, sideEast, sideNorth), move(position, -sideEast, -sideNorth)].map(heightAt);
    return {
      model,
      position,
      yaw: (Math.atan2(north, east) * 180) / Math.PI,
      pitch: (-Math.atan2(frontUp - rearUp, length * scale) * 180) / Math.PI,
      scale,
      height: height + Math.max((frontUp + rearUp) / 2, ...sides),
    };
  });
}

/** Meters per second at time t. */
export function speedAt(travel: Travel, t: number): number {
  const [a, b] = [locate(travel, t - 1), locate(travel, t + 1)];
  return a && b ? Math.hypot(...offset(a.point, b.point)) / 2 : 0;
}

// Aims this far ahead, as a share of the camera's distance: bends come into view in time.
const LOOK_AHEAD = 0.6;
/** Where the camera rides while a bus is on a ferry, in meters. */
const ON_FERRY = { back: 62, up: 44 };

/** The camera's own state, eased so bends and stops don't jerk it. */
export function createRideCamera(map: MapboxMap, build: Build, kind?: Traffic) {
  let direction: number | null = null;
  /** Looking around, in radians from straight ahead, and how far back to sit. */
  let look = 0;
  let distance = 1;
  let dragging = false;
  /** From 0 on the road to 1 on a ferry, where the camera sits further out to clear its ramps. */
  let afloat = 0;
  /** The ground's height at the vehicle, ahead of it and under the camera, eased so bumps don't shake the picture. */
  let grounds: [here: number, ahead: number, behind: number] | null = null;

  return {
    turn(radians: number): void {
      look += radians;
    },
    setDragging(on: boolean): void {
      dragging = on;
    },
    zoom(factor: number): void {
      distance = Math.min(3, Math.max(0.4, distance * factor));
    },
    /** Places the camera for time t; false once the vehicle has arrived. */
    frame(travel: Travel, t: number, dt: number, onFerry: boolean, close: (look: number, distance: number) => ClosePose | null, rise: (distance: number) => number): boolean {
      const at = locate(travel, t);
      if (!at) return false;
      afloat += ((onFerry ? 1 : 0) - afloat) * Math.min(1, dt * 0.9);
      const ahead = build.back * LOOK_AHEAD;
      const [east, north] = offset(walk(travel.path, at, -ahead / 3), walk(travel.path, at, ahead));
      if (Math.hypot(east, north) > 5) {
        const wanted = Math.atan2(east, north);
        const turn = Math.atan2(Math.sin(wanted - (direction ?? wanted)), Math.cos(wanted - (direction ?? wanted)));
        direction = (direction ?? wanted) + turn * Math.min(1, dt * 1.4);
      }
      // Let go, and the view swings back to the front.
      if (!dragging) look -= Math.atan2(Math.sin(look), Math.cos(look)) * Math.min(1, dt * 0.9);
      const heading = (direction ?? 0) + look;
      const [sin, cos] = [Math.sin(heading), Math.cos(heading)];
      const back = (build.back + (ON_FERRY.back - build.back) * afloat) * distance;
      // Swinging round takes the camera over the houses beside the street, so it rises.
      const height = (build.up + (ON_FERRY.up - build.up) * afloat) * distance * (1 + 0.6 * Math.sin(look / 2) ** 2);
      const eye = move(at.point, -sin * back, -cos * back);
      const target = move(at.point, sin * ahead, cos * ahead);
      const wanted = [surfaceAt(at.point, kind), surfaceAt(walk(travel.path, at, ahead), kind), surfaceAt(walk(travel.path, at, -back), kind)] as const;
      const ease = Math.min(1, dt * 1.6);
      const eased = (i: 0 | 1 | 2) => (grounds ? grounds[i] + (wanted[i] - grounds[i]) * ease : wanted[i]);
      grounds = [eased(0), eased(1), eased(2)];
      // Clear of a hill behind the vehicle, and never looking up at one ahead.
      const eyeUp = Math.max(grounds[0] + height, grounds[2] + height * 0.5);
      const targetUp = Math.min(grounds[1], eyeUp - height * 0.5);
      // Near a tunnel the camera comes down behind the train, to go in after it.
      const pose = close(look, distance);
      const near = pose?.weight ?? 0;
      const blend = (a: number, b: number) => a + (b - a) * near;
      const from = pose ? ([blend(eye[0], pose.eye[0]), blend(eye[1], pose.eye[1])] as const) : eye;
      const to = pose ? ([blend(target[0], pose.target[0]), blend(target[1], pose.target[1])] as const) : target;
      const fromUp = pose ? blend(eyeUp, pose.eyeUp) : eyeUp;
      // Never quite level, or the map would be seen from the side.
      const level = fromUp - Math.hypot(...offset([...from], [...to])) * 0.1;
      const toUp = Math.min(pose ? blend(targetUp, pose.targetUp) : targetUp, level);
      const lift = rise(distance);
      const camera = map.getFreeCameraOptions();
      camera.position = MercatorCoordinate.fromLngLat([...from], fromUp + lift);
      // Zero would be taken as not given, and the ground's height used.
      camera.lookAtPoint([...to], undefined, toUp + lift || 0.01);
      map.setFreeCameraOptions(camera);
      return true;
    },
  };
}
