// Ride along: the camera sits just behind and above one vehicle and travels with
// it, looking down the line. Vehicles close by are drawn as 3D models (models.ts)
// whose cars follow the track, since a dot says little from there.
import { LngLat, type Map as MapLibreMap } from "maplibre-gl";
import type { Mode } from "./api";
import { SHIP_MODEL_LENGTH, type ModelKey } from "./models";
import { locate, walk, type Travel } from "./trips";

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
function offset(a: Point, b: Point): Point {
  return [(b[0] - a[0]) * metersEast(a[1]), (b[1] - a[1]) * M_PER_DEG_LAT];
}

function move(p: Point, east: number, north: number): Point {
  return [p[0] + east / metersEast(p[1]), p[1] + north / M_PER_DEG_LAT];
}

/** One car standing on the map. */
export interface PlacedCar {
  model: ModelKey;
  position: Point;
  /** Degrees counterclockwise from east. */
  yaw: number;
  scale: number;
  /** Meters above the ground, on a ferry's deck. */
  height: number;
}

/** How high a road ferry's deck is as drawn, in meters. */
export const DECK_M = 2.9;

/** The vehicle's cars, each laid along its own stretch of the path. Empty when it isn't running. */
export function placeCars(travel: Travel, t: number, { cars: train, scale }: Build, height = 0): PlacedCar[] {
  const at = locate(travel, t);
  if (!at) return [];
  let ahead = (train.reduce((sum, car) => sum + car.length, 0) * scale) / 2;
  return train.map(({ model, length }) => {
    const front = walk(travel.path, at, ahead);
    ahead -= length * scale;
    const rear = walk(travel.path, at, ahead);
    const [east, north] = offset(rear, front);
    return {
      model,
      position: [(front[0] + rear[0]) / 2, (front[1] + rear[1]) / 2],
      yaw: (Math.atan2(north, east) * 180) / Math.PI,
      scale,
      height,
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
export function createRideCamera(map: MapLibreMap, build: Build) {
  let direction: number | null = null;
  /** Looking around, in radians from straight ahead, and how far back to sit. */
  let look = 0;
  let distance = 1;
  let dragging = false;
  /** From 0 on the road to 1 on a ferry, where the camera sits further out to clear its ramps. */
  let afloat = 0;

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
    frame(travel: Travel, t: number, dt: number, onFerry = false): boolean {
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
      map.jumpTo({
        ...map.calculateCameraOptionsFromTo(new LngLat(...eye), height, new LngLat(...target)),
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      });
      return true;
    },
  };
}
