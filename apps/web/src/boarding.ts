// Buses that cross on a road ferry. SL's timetable has the bus roll straight over
// the water and Trafikverket's has the ferry leave at its own time, so each
// crossing is paired with a departure: the bus waits on the shore, drives aboard,
// stands on the deck, and makes up for lost time on the other side.
import type { PathPoint } from "./bridges";
import type { Ferries, Shape } from "./api";
import type { FerryTrip } from "./ferries";
import type { AnimatedTrip } from "./trips";

type Point = PathPoint;

/** Half a drawn ferry: it stops with its ramp at the shore. */
const DOCK_M = 36;
/** The bus stands this far behind the ferry's middle, clear of the wheelhouse. */
const BUS_BACK_M = 14;
/** Seconds to drive aboard or ashore. */
const DRIVE_S = 6;
/** From the bus reaching the shore to the earliest departure. */
const BOARDING_S = 15;
/** A ferry is drawn at the quay this long before and after a crossing. Together, a turnaround. */
const BEFORE_S = 45;
const AFTER_S = 15;
/** The bus waits this long for a departure, and a ferry that should have left waits this long for a bus. */
const BUS_WAITS_S = 360;
const FERRY_WAITS_S = 240;
/** Lost time is made up over this many times as long. */
const RECOVERY = 5;
/** A bus route this close to both of a ferry's harbors takes the ferry. */
const NEAR_M = 60;

/** No line has its points farther apart than this, once laid (see MAX_STRAIGHT_M in trips.ts). */
const LONGEST_M = 200;

/** Ids of the crossings put in start here, clear of the timetable's. */
const EXTRA_ID = 1e8;

/** One crossing by the ferry timetable, or put in for a bus that has none. */
interface Leg {
  id: number;
  route: number;
  direction: number;
  departure: number;
  arrival: number;
  /** When the ferry shows at the quay. */
  start: number;
}

/** Where along a bus route's shape the ferry takes over. */
interface Crossing {
  route: number;
  direction: number;
  from: number;
  to: number;
}

/** A crossing in time: the timetable's moments at either shore, and when the bus really gets there. */
interface Passage {
  timetable: [number, number];
  actual: [number, number];
  /** While the bus is on the deck. */
  aboard: [number, number];
  ferry: string;
}

/** What a bus trip is like without ferries, and its crossings as drawn. */
export interface Boarding {
  path: Point[];
  timestamps: number[];
  passages: Passage[];
}

const meters = (a: Point, b: Point) =>
  Math.hypot((b[0] - a[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 111_320);

/** Pairs a day's buses with its ferries. Returns the ferry trips to draw, and changes the bus trips in place. */
export function createBoarding(ferries: Ferries, shapes: Shape[]) {
  const routes = ferries.routes.map(({ name, harbors, path }) => ({
    name,
    harbors,
    paths: [path, [...path].reverse()] as [Point[], Point[]],
  }));
  const schedule: Leg[] = [];
  for (let i = 0; i < ferries.trips.length; i += 4) {
    const [route, direction, departure, arrival] = ferries.trips.slice(i, i + 4) as [number, number, number, number];
    schedule.push({ id: (route * 2 + direction) * 100_000 + departure, route, direction, departure, arrival, start: departure - BEFORE_S });
  }
  const crossingS = routes.map((_, r) => {
    const leg = schedule.find((l) => l.route === r);
    return leg ? leg.arrival - leg.departure : 0;
  });

  /** Routes where the timetable never has two ferries out at once. */
  const oneFerry = routes.map((_, r) => {
    const legs = schedule.filter((l) => l.route === r).sort((a, b) => a.departure - b.departure);
    return legs.every((leg, i) => i === 0 || leg.departure >= legs[i - 1]!.arrival);
  });

  const known = new Map<number, Crossing[]>();
  function crossingsOf(shape: number): Crossing[] {
    let found = known.get(shape);
    if (!found) known.set(shape, (found = findCrossings(shapes[shape]!)));
    return found;
  }

  function findCrossings(shape: Shape): Crossing[] {
    const found: Crossing[] = [];
    routes.forEach(({ paths: [path] }, route) => {
      if (!crossingS[route]) return;
      let length = 0;
      for (let i = 1; i < path.length; i++) length += meters(path[i - 1]!, path[i]!);
      // A round trip passes the harbors more than once; from one straight to the other is a crossing.
      const visits = [path[0]!, path[path.length - 1]!]
        .flatMap((harbor, direction) => visitsTo(shape, harbor).map((at) => ({ at, direction })))
        .sort((a, b) => a.at - b.at);
      visits.forEach(({ at: from, direction }, i) => {
        const next = visits[i + 1];
        if (next && next.direction !== direction && next.at - from < length * 1.5) found.push({ route, direction, from, to: next.at });
      });
    });
    return found.sort((x, y) => x.from - y.from);
  }

  return function board(trips: Iterable<AnimatedTrip>, canceled: Set<number>): FerryTrip[] {
    const legs = schedule.map((leg) => ({ ...leg }));

    /** Keeps a ferry at the quay, and with it the return trip it goes on to. */
    const hold = (leg: Leg, departure: number): void => {
      if (departure <= leg.departure) return;
      const planned = leg.arrival;
      leg.arrival += departure - leg.departure;
      leg.departure = departure;
      let next: Leg | undefined;
      for (const l of legs) {
        if (l.route === leg.route && l.direction !== leg.direction && l.departure >= planned && (!next || l.departure < next.departure)) next = l;
      }
      if (next) hold(next, leg.arrival + BEFORE_S + AFTER_S);
    };

    const jobs: { trip: AnimatedTrip; crossing: Crossing; shore: number; far: number; leg?: Leg }[] = [];
    for (const trip of trips) {
      if (trip.mode !== "bus" || canceled.has(trip.id)) continue;
      const crossings = crossingsOf(trip.shape);
      if (!crossings.length) continue;
      trip.boarding ??= { path: trip.path, timestamps: trip.timestamps.map((t) => t - trip.delay), passages: [] };
      trip.boarding.passages = [];
      const { timestamps } = trip.boarding;
      for (const crossing of crossings) {
        let shore = timeAt(trip.dist, timestamps, crossing.from);
        let far = timeAt(trip.dist, timestamps, crossing.to);
        // A stop right at the quay belongs to its shore, along with any wait there.
        trip.dist.forEach((d, i) => {
          if (shore === null || far === null || d < crossing.from || d > crossing.to) return;
          if (d < crossing.from + NEAR_M) shore = Math.max(shore, timestamps[i]!);
          else if (d > crossing.to - NEAR_M) far = Math.min(far, timestamps[i]!);
        });
        // Trips that start or end on this side of the water.
        if (shore !== null && far !== null) jobs.push({ trip, crossing, shore: shore + trip.delay, far: far + trip.delay });
      }
    }
    jobs.sort((a, b) => a.shore - b.shore);

    /** Gives the bus its place in time on the ferry it takes. */
    const pass = ({ trip, shore, far }: (typeof jobs)[number], leg: Leg): void => {
      const reached = actualTime(trip, shore);
      hold(leg, reached + BOARDING_S);
      // Not until the ferry has come in from the other side.
      let ready = -Infinity;
      for (const l of legs) {
        if (l.route === leg.route && l.direction !== leg.direction && l.arrival <= leg.departure) ready = Math.max(ready, l.arrival + AFTER_S);
      }
      const drive = Math.min(Math.max(reached, ready), leg.departure - DRIVE_S - 2);
      leg.start = Math.min(leg.start, leg.departure - BEFORE_S, drive - 10);
      const ashore = leg.arrival + 4 + DRIVE_S;
      trip.boarding!.passages.push({
        timetable: [shore, far],
        actual: [reached, ashore],
        aboard: [drive, ashore],
        ferry: routes[leg.route]!.name,
      });
    };

    for (const job of jobs) {
      const { trip, crossing, shore } = job;
      const reached = actualTime(trip, shore);
      let best: Leg | undefined;
      for (const leg of legs) {
        if (leg.route !== crossing.route || leg.direction !== crossing.direction) continue;
        const wait = leg.departure - reached;
        if (wait > BUS_WAITS_S || wait < -FERRY_WAITS_S) continue;
        if (!best || Math.abs(wait) < Math.abs(best.departure - reached)) best = leg;
      }
      if (!best) {
        let departure = reached + BOARDING_S;
        const back = legs.filter((l) => l.route === crossing.route && l.direction !== crossing.direction);
        if (oneFerry[crossing.route]) {
          // The only ferry may be on its way in.
          const coming = back.find((l) => l.departure < departure && l.arrival > departure);
          if (coming) departure = coming.arrival + BEFORE_S + AFTER_S;
        }
        const id = EXTRA_ID + trip.id * 10 + crossingsOf(trip.shape).indexOf(crossing);
        best = { id, route: crossing.route, direction: crossing.direction, departure, arrival: departure + crossingS[crossing.route]!, start: departure - BEFORE_S };
        legs.push(best);
        if (oneFerry[crossing.route]) {
          for (const l of back) if (l.departure >= departure && l.departure < best.arrival) hold(l, best.arrival + BEFORE_S + AFTER_S);
        }
      }
      job.leg = best;
      pass(job, best);
    }
    // Once more, now that every ferry has its final time.
    for (const { trip } of jobs) trip.boarding!.passages = [];
    for (const job of jobs) pass(job, job.leg!);

    const byTrip = new Map<AnimatedTrip, { crossing: Crossing; leg: Leg }[]>();
    for (const { trip, crossing, leg } of jobs) byTrip.set(trip, [...(byTrip.get(trip) ?? []), { crossing, leg: leg! }]);
    for (const [trip, taken] of byTrip) layOut(trip, taken);

    return legs.map((leg) => {
      const { name, harbors, paths } = routes[leg.route]!;
      const sailed = stretch(paths[leg.direction as 0 | 1], DOCK_M, DOCK_M, leg.departure, leg.arrival);
      const end = leg.arrival + AFTER_S;
      return {
        id: leg.id,
        route: name,
        from: harbors[leg.direction]!,
        to: harbors[1 - leg.direction]!,
        departure: leg.departure,
        arrival: leg.arrival,
        start: leg.start,
        end,
        bus: jobs.some((job) => job.leg === leg),
        path: [sailed.path[0]!, ...sailed.path, sailed.path[sailed.path.length - 1]!],
        timestamps: [leg.start, ...sailed.timestamps, end],
      };
    });
  };

  /** The bus's path and times, with the ferry's in place of its own over the water. */
  function layOut(trip: AnimatedTrip, taken: { crossing: Crossing; leg: Leg }[]): void {
    const plan = trip.boarding!;
    const path: Point[] = [];
    const timestamps: number[] = [];
    const add = (point: Point, t: number) => {
      path.push(point);
      timestamps.push(t);
    };
    let i = 0;
    taken.forEach(({ crossing, leg }, k) => {
      const { actual, aboard } = plan.passages[k]!;
      for (; i < plan.path.length && trip.dist[i]! < crossing.from; i++) add(plan.path[i]!, actualTime(trip, plan.timestamps[i]! + trip.delay));
      const shore = pointAt(plan.path, trip.dist, crossing.from);
      add(shore, actual[0]);
      add(shore, aboard[0]);
      const onDeck = stretch(routes[leg.route]!.paths[leg.direction as 0 | 1], DOCK_M - BUS_BACK_M, DOCK_M + BUS_BACK_M, leg.departure, leg.arrival);
      add(onDeck.path[0]!, aboard[0] + DRIVE_S);
      onDeck.path.forEach((p, n) => add(p, onDeck.timestamps[n]!));
      add(onDeck.path[onDeck.path.length - 1]!, actual[1] - DRIVE_S);
      add(pointAt(plan.path, trip.dist, crossing.to), actual[1]);
      while (i < plan.path.length && trip.dist[i]! <= crossing.to) i++;
    });
    for (; i < plan.path.length; i++) add(plan.path[i]!, actualTime(trip, plan.timestamps[i]! + trip.delay));
    trip.path = path;
    trip.timestamps = timestamps;
    trip.start = timestamps[0]!;
    trip.end = timestamps[timestamps.length - 1]!;
  }
}

/** When a trip gets to where its timetable, delay included, has it at time t. */
export function actualTime(trip: AnimatedTrip, t: number): number {
  const passage = trip.boarding?.passages.findLast((p) => p.timetable[0] <= t);
  if (!passage) return t;
  const { timetable: [shore, far], actual: [a, b] } = passage;
  if (t < far) return a + ((t - shore) / (far - shore)) * (b - a);
  const late = b - far;
  return t + late * Math.max(0, 1 - (t - far) / (RECOVERY * Math.abs(late) || 1));
}

/** The other way around: the moment in the timetable, delay included, that a trip is at at time t. */
export function timetableTime(trip: AnimatedTrip, t: number): number {
  const passage = trip.boarding?.passages.findLast((p) => p.actual[0] <= t);
  if (!passage) return t;
  const { timetable: [shore, far], actual: [a, b] } = passage;
  if (t < b) return shore + ((t - a) / (b - a)) * (far - shore);
  const late = b - far;
  const since = (t - b) / (1 - Math.sign(late) / RECOVERY);
  return since < RECOVERY * Math.abs(late) ? far + since : t;
}

/** The ferry a bus is on or waiting for at time t, and how far up on its deck (0 to 1, for the ramps). */
export function ferryAt(trip: AnimatedTrip, t: number): { ferry: string; waiting: boolean; up: number } | null {
  const passage = trip.boarding?.passages.find(({ actual }) => actual[0] <= t && t <= actual[1]);
  if (!passage) return null;
  const [on, off] = passage.aboard;
  return { ferry: passage.ferry, waiting: t < on, up: Math.max(0, Math.min(1, (t - on) / 3, (off - t) / 3)) };
}

/** Part of a path, from some meters after its start to some before its end, at an even pace. */
function stretch(path: Point[], after: number, before: number, from: number, to: number): { path: Point[]; timestamps: number[] } {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + meters(path[i - 1]!, path[i]!));
  const end = along[along.length - 1]! - before;
  const kept = [after, ...along.filter((d) => d > after && d < end), end];
  return {
    path: kept.map((d) => pointAt(path, along, d)),
    timestamps: kept.map((d) => from + ((d - after) / (end - after)) * (to - from)),
  };
}

/** The segment of a rising list that x falls in, and how far into it. */
function segment(values: number[], x: number): [number, number] {
  let i = 1;
  while (i < values.length - 1 && values[i]! < x) i++;
  return [i, Math.max(0, Math.min(1, (x - values[i - 1]!) / (values[i]! - values[i - 1]! || 1)))];
}

function pointAt(path: Point[], along: number[], d: number): Point {
  const [i, f] = segment(along, d);
  const [a, b] = [path[i - 1]!, path[i]!];
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
}

/** When a trip passes a distance along its shape; null if it doesn't go there. */
function timeAt(dist: number[], timestamps: number[], d: number): number | null {
  if (d < dist[0]! || d > dist[dist.length - 1]!) return null;
  const [i, f] = segment(dist, d);
  return timestamps[i - 1]! + f * (timestamps[i]! - timestamps[i - 1]!);
}

/** How far along a shape it comes by a point, each time it does. */
function visitsTo({ coords, dist }: Shape, [lon, lat]: Point): number[] {
  const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
  const visits: number[] = [];
  // Most lines are nowhere near a ferry.
  const [far, high] = [(NEAR_M + LONGEST_M) / kx, (NEAR_M + LONGEST_M) / 111_320];
  let passes = false;
  for (let i = 0; i < coords.length && !passes; i += 2) passes = Math.abs(coords[i]! - lon) < far && Math.abs(coords[i + 1]! - lat) < high;
  if (!passes) return visits;
  let closest = NEAR_M;
  for (let i = 1; i < dist.length; i++) {
    const [ax, ay] = [(coords[i * 2 - 2]! - lon) * kx, (coords[i * 2 - 1]! - lat) * 111_320];
    const [dx, dy] = [(coords[i * 2]! - lon) * kx - ax, (coords[i * 2 + 1]! - lat) * 111_320 - ay];
    const f = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const away = Math.hypot(ax + f * dx, ay + f * dy);
    if (away >= NEAR_M) {
      closest = NEAR_M;
      continue;
    }
    if (closest === NEAR_M) visits.push(0);
    if (away < closest) {
      closest = away;
      visits[visits.length - 1] = dist[i - 1]! + f * (dist[i]! - dist[i - 1]!);
    }
  }
  return visits;
}
