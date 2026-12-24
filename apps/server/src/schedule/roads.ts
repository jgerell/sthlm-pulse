// Lays SL's lines on real streets. The timetable's lines are drawn some meters beside
// them, cut corners and run down the middle, so buses would drive over pavements. Each
// line is matched to the likeliest way through the street network (a hidden Markov
// model: close to the line, and as long as the line between two points), then moved to
// the lane on its right. Where no street fits, as in a new bus terminal, SL's line stays.
import { readFile } from "node:fs/promises";
import { simplifyIndices } from "./simplify.js";

const M_LAT = 111_320;
const M_LON = 56_800;
/** The line is matched at points this far apart. */
const STEP_M = 25;
/** Streets this far from it are considered, and at most this many. */
const REACH_M = 38;
const MOST = 8;
/** How far off lines tend to be. */
const SPREAD_M = 7;
/** What it costs to go beside the network, at each point and to leave or join it. */
const OFF_COST = 9;
const LEAVE_COST = 5;
/** Meters of detour that cost 1. */
const DETOUR_M = 7;
/** Turning round in the street counts as this much further. */
const TURN_ROUND_M = 70;
/** How far apart two points may be along the streets. */
const WITHIN_M = 170;
const WRONG_WAY_COST = 2;
const MINOR_COST = 0.4;
/** Moving between lanes, and corners, are evened out over this distance. */
const LANE_CHANGE_M = 14;
const CORNER_M = 9;
const TOLERANCE_M = 1;
const CELL_M = 50;
/** Numbers before the points in each row of roads.json (see scripts/roads.py). */
const HEAD = 4;

type Point = [x: number, y: number];

/** A stretch of street between two crossings, in one direction. Its twin the other way is `id ^ 1`. */
interface Edge {
  id: number;
  from: number;
  to: number;
  length: number;
  wrongWay: boolean;
  minor: boolean;
  /** Meters from the middle to the lane on the right. */
  aside: number;
}

/** Lists of numbers by key, in one array. */
class Lists {
  private readonly starts: Int32Array;
  private readonly values: Int32Array;

  constructor(size: number, each: (add: (key: number, value: number) => void) => void) {
    this.starts = new Int32Array(size + 1);
    each((key) => void this.starts[key + 1]!++);
    for (let i = 0; i < size; i++) this.starts[i + 1]! += this.starts[i]!;
    this.values = new Int32Array(this.starts[size]!);
    const next = this.starts.slice();
    each((key, value) => void (this.values[next[key]!++] = value));
  }

  get(key: number): Int32Array {
    return this.values.subarray(this.starts[key]!, this.starts[key + 1]!);
  }
}

/** The network, in typed arrays: the server has little memory. */
class Streets {
  /** Where each stretch's points start in `line` and `along`. */
  private readonly starts: Int32Array;
  /** Flat meters east and north, and meters from the start of the stretch. */
  private readonly line: Float64Array;
  private readonly along: Float32Array;
  /** The crossings at both ends, two per stretch. */
  private readonly ends: Int32Array;
  private readonly heads: Int8Array;
  private readonly crossings: Lists;
  private readonly columns: number;
  private readonly rows: number;
  private readonly west: number;
  private readonly south: number;
  private readonly cells: Lists;

  constructor(rows: number[][]) {
    const count = rows.length;
    this.starts = new Int32Array(count + 1);
    rows.forEach((row, i) => void (this.starts[i + 1] = this.starts[i]! + (row.length - HEAD) / 2));
    const points = this.starts[count]!;
    this.line = new Float64Array(points * 2);
    this.along = new Float32Array(points);
    this.ends = new Int32Array(count * 2);
    this.heads = new Int8Array(count * 3);
    const nodes = new Map<number, number>();
    let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
    rows.forEach((row, i) => {
      this.heads.set(row.slice(1, HEAD), i * 3);
      let [lon, lat] = [0, 0];
      const first = this.starts[i]!;
      const last = this.starts[i + 1]! - 1;
      for (let n = first; n <= last; n++) {
        const at = HEAD + (n - first) * 2;
        lon += row[at]!;
        lat += row[at + 1]!;
        const [x, y] = [(lon / 1e6) * M_LON, (lat / 1e6) * M_LAT];
        this.line[n * 2] = x;
        this.line[n * 2 + 1] = y;
        if (n > first) this.along[n] = this.along[n - 1]! + Math.hypot(x - this.line[n * 2 - 2]!, y - this.line[n * 2 - 1]!);
        [west, south, east, north] = [Math.min(west, x), Math.min(south, y), Math.max(east, x), Math.max(north, y)];
        if (n !== first && n !== last) continue;
        const key = lon * 1e8 + lat;
        if (!nodes.has(key)) nodes.set(key, nodes.size);
        this.ends[i * 2 + (n === first ? 0 : 1)] = nodes.get(key)!;
      }
    });
    this.crossings = new Lists(nodes.size, (add) => this.ends.forEach((node, id) => add(node, id)));
    this.west = west - CELL_M * 2;
    this.south = south - CELL_M * 2;
    this.columns = Math.ceil((east - this.west) / CELL_M) + 3;
    this.rows = Math.ceil((north - this.south) / CELL_M) + 3;
    this.cells = new Lists(this.columns * this.rows, (add) => {
      for (let i = 0; i < count; i++) {
        for (let n = this.starts[i]!; n < this.starts[i + 1]! - 1; n++) {
          const [ax, ay, bx, by] = [this.line[n * 2]!, this.line[n * 2 + 1]!, this.line[n * 2 + 2]!, this.line[n * 2 + 3]!];
          for (let c = this.column(Math.min(ax, bx)); c <= this.column(Math.max(ax, bx)); c++) {
            for (let r = this.row(Math.min(ay, by)); r <= this.row(Math.max(ay, by)); r++) add(r * this.columns + c, n);
          }
        }
      }
    });
  }

  private column(x: number): number {
    return Math.floor((x - this.west) / CELL_M);
  }

  private row(y: number): number {
    return Math.floor((y - this.south) / CELL_M);
  }

  edge(id: number): Edge {
    const [i, back] = [id >> 1, id & 1];
    const direction = this.heads[i * 3]!;
    return {
      id,
      from: this.ends[i * 2 + back]!,
      to: this.ends[i * 2 + 1 - back]!,
      length: this.along[this.starts[i + 1]! - 1]!,
      wrongWay: direction === (back ? 1 : -1),
      minor: this.heads[i * 3 + 1] === 1,
      aside: this.heads[i * 3 + 2]! / 10,
    };
  }

  /** The ids of the edges that start at a crossing. */
  leaving(node: number): Int32Array {
    return this.crossings.get(node);
  }

  /** How many points an edge has. */
  size({ id }: Edge): number {
    return this.starts[(id >> 1) + 1]! - this.starts[id >> 1]!;
  }

  corner(edge: Edge, i: number): Point {
    const n = this.starts[edge.id >> 1]! + (edge.id & 1 ? this.size(edge) - 1 - i : i);
    return [this.line[n * 2]!, this.line[n * 2 + 1]!];
  }

  /** Meters from the edge's start to one of its points. */
  alongTo(edge: Edge, i: number): number {
    const first = this.starts[edge.id >> 1]!;
    return edge.id & 1 ? edge.length - this.along[first + this.size(edge) - 1 - i]! : this.along[first + i]!;
  }

  pointOn(edge: Edge, meters: number): Point {
    let i = 1;
    while (i < this.size(edge) - 1 && this.alongTo(edge, i) < meters) i++;
    const [a, b, before] = [this.corner(edge, i - 1), this.corner(edge, i), this.alongTo(edge, i - 1)];
    const share = Math.max(0, Math.min(1, (meters - before) / (this.alongTo(edge, i) - before || 1)));
    return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
  }

  /** The straight pieces around a point: the id of the edge along each one, its ends and how far along it starts. */
  *near([x, y]: Point): Generator<{ id: number; a: Point; b: Point; along: number }> {
    const [column, row] = [this.column(x), this.row(y)];
    for (let r = Math.max(0, row - 1); r <= Math.min(this.rows - 1, row + 1); r++) {
      for (let c = Math.max(0, column - 1); c <= Math.min(this.columns - 1, column + 1); c++) {
        for (const n of this.cells.get(r * this.columns + c)) {
          yield {
            id: this.stretchOf(n) * 2,
            a: [this.line[n * 2]!, this.line[n * 2 + 1]!],
            b: [this.line[n * 2 + 2]!, this.line[n * 2 + 3]!],
            along: this.along[n]!,
          };
        }
      }
    }
  }

  /** Which stretch a point belongs to. */
  private stretchOf(n: number): number {
    let [low, high] = [0, this.starts.length - 1];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.starts[middle]! <= n) low = middle;
      else high = middle;
    }
    return low;
  }

  /** Visits the crossings around the end of an edge, nearest first, each with the edge it's reached by. */
  search(start: Edge, visit: (node: number, meters: number, by: number) => void | boolean): void {
    const queue: [meters: number, node: number, by: number][] = [[0, start.to, start.id]];
    const done = new Set<number>();
    while (queue.length > 0) {
      let first = 0;
      for (let i = 1; i < queue.length; i++) if (queue[i]![0] < queue[first]![0]) first = i;
      const [meters, node, by] = queue[first]!;
      queue[first] = queue[queue.length - 1]!;
      queue.pop();
      if (done.has(node)) continue;
      done.add(node);
      if (visit(node, meters, by)) return;
      for (const id of this.leaving(node)) {
        const { length, wrongWay, to } = this.edge(id);
        const further = meters + length * (wrongWay ? 1.5 : 1) + (id === (by ^ 1) ? TURN_ROUND_M : 0);
        if (further <= WITHIN_M && !done.has(to)) queue.push([further, to, id]);
      }
    }
  }
}

interface Candidate {
  /** Null when beside the network. */
  edge: Edge | null;
  along: number;
  cost: number;
}

export type Lay = (coords: number[], dist: number[]) => { coords: number[]; dist: number[] };

/** Reads the streets (kind 0) or tram tracks (kind 1), and returns what lays a line on them. */
export async function loadStreets(kind: 0 | 1): Promise<Lay> {
  const rows = JSON.parse(await readFile(new URL("./roads.json", import.meta.url), "utf8")) as number[][];
  const streets = new Streets(rows.filter((row) => row[0] === kind));
  const routes = new Map<number, Map<number, number>>();

  /** Meters from the end of an edge to the crossings around it. */
  const reachable = (edge: Edge): Map<number, number> => {
    let found = routes.get(edge.id);
    if (found) return found;
    if (routes.size > 5000) routes.clear();
    found = new Map();
    streets.search(edge, (node, meters) => void found!.set(node, meters));
    routes.set(edge.id, found);
    return found;
  };

  const candidates = (at: Point, heading: Point): Candidate[] => {
    const best = new Map<number, Candidate>();
    for (const { id, a, b, along } of streets.near(at)) {
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const length = Math.hypot(dx, dy) || 1;
      const share = Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (length * length)));
      const away = Math.hypot(at[0] - a[0] - dx * share, at[1] - a[1] - dy * share);
      if (away > REACH_M) continue;
      const facing = (heading[0] * dx + heading[1] * dy) / length;
      for (const edge of [streets.edge(id), streets.edge(id ^ 1)]) {
        const forward = edge.id === id;
        const cost = (away / SPREAD_M) ** 2 / 2 + (1 - (forward ? facing : -facing)) * 2.5
          + (edge.wrongWay ? WRONG_WAY_COST : 0) + (edge.minor ? MINOR_COST : 0);
        if (cost >= (best.get(edge.id)?.cost ?? Infinity)) continue;
        const there = along + length * share;
        best.set(edge.id, { edge, along: forward ? there : edge.length - there, cost });
      }
    }
    const nearest = [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, MOST);
    return [...nearest, { edge: null, along: 0, cost: OFF_COST }];
  };

  return (coords, dist) => {
    const line = coords.length / 2;
    const at: Point[] = [];
    const meters: number[] = [];
    for (let i = 0; i < line; i++) {
      const here: Point = [coords[i * 2]! * M_LON, coords[i * 2 + 1]! * M_LAT];
      const next: Point = i + 1 < line ? [coords[i * 2 + 2]! * M_LON, coords[i * 2 + 3]! * M_LAT] : here;
      const length = Math.hypot(next[0] - here[0], next[1] - here[1]);
      // Evenly spaced along the line, whatever its own points.
      let first = 0;
      if (at.length > 0) {
        const last = at[at.length - 1]!;
        first = Math.max(0, STEP_M - Math.hypot(here[0] - last[0], here[1] - last[1]));
      }
      if (i + 1 === line) {
        at.push(here);
        meters.push(dist[i]!);
      }
      for (let s = first; s < length; s += STEP_M) {
        const share = s / length;
        at.push([here[0] + (next[0] - here[0]) * share, here[1] + (next[1] - here[1]) * share]);
        meters.push(dist[i]! + (dist[i + 1]! - dist[i]!) * share);
      }
    }
    if (at.length < 3) return { coords, dist };

    // The likeliest way so far to each candidate, point by point.
    const steps: { options: Candidate[]; before: number[] }[] = [];
    let costs: number[] = [];
    for (let n = 0; n < at.length; n++) {
      const [a, b] = [at[Math.max(0, n - 1)]!, at[Math.min(at.length - 1, n + 1)]!];
      const turn = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const options = candidates(at[n]!, [(b[0] - a[0]) / turn, (b[1] - a[1]) / turn]);
      const before = options.map(() => -1);
      const now = options.map((option) => (n === 0 ? option.cost : Infinity));
      if (n > 0) {
        const straight = Math.hypot(at[n]![0] - at[n - 1]![0], at[n]![1] - at[n - 1]![1]);
        steps[n - 1]!.options.forEach((from, i) => {
          const nearby = from.edge && from.edge.length - from.along < WITHIN_M ? reachable(from.edge) : null;
          options.forEach((to, k) => {
            let cost = costs[i]! + to.cost;
            if (from.edge && to.edge) {
              const way = between(from, to, nearby);
              if (way > WITHIN_M) return;
              cost += Math.abs(way - straight) / DETOUR_M;
            } else if (from.edge || to.edge) cost += LEAVE_COST;
            if (cost < now[k]!) {
              now[k] = cost;
              before[k] = i;
            }
          });
        });
      }
      steps.push({ options, before });
      costs = now;
    }

    // Back along it, then the streets it takes, point by point.
    let k = costs.indexOf(Math.min(...costs));
    const chosen: Candidate[] = [];
    for (let n = steps.length - 1; n >= 0; n--) {
      chosen[n] = steps[n]!.options[k]!;
      k = steps[n]!.before[k]!;
    }
    const laid: Laid = { points: [], dist: [], aside: [] };
    let passed = 0;
    for (let n = 0; n < chosen.length; n++) {
      const [from, to] = [chosen[n - 1], chosen[n]!];
      if (from?.edge && to.edge) follow(laid, from, to, meters[n - 1]!, meters[n]!, streets);
      else if (!to.edge) {
        // The line's own points, where it isn't on a street.
        for (; !from?.edge && passed < line && dist[passed]! < meters[n]!; passed++) {
          if (n > 0 && dist[passed]! > meters[n - 1]!) put(laid, [coords[passed * 2]! * M_LON, coords[passed * 2 + 1]! * M_LAT], dist[passed]!, 0);
        }
        put(laid, at[n]!, meters[n]!, 0);
      }
      else put(laid, streets.pointOn(to.edge, to.along), meters[n]!, to.edge.aside);
    }
    return finish(laid);
  };
}

/** Meters along the streets between two candidates. */
function between(from: Candidate, to: Candidate, around: Map<number, number> | null): number {
  const [a, b] = [from.edge!, to.edge!];
  // The line's points jitter, so a little backwards is standing still.
  if (a.id === b.id && to.along >= from.along - 6) return Math.max(0, to.along - from.along);
  const there = around?.get(b.from);
  if (there === undefined) return Infinity;
  return a.length - from.along + there + to.along + (b.id === (a.id ^ 1) && there === 0 ? TURN_ROUND_M : 0);
}

interface Laid {
  points: Point[];
  dist: number[];
  aside: number[];
}

function put({ points, dist, aside }: Laid, point: Point, meters: number, lane: number): void {
  const last = points[points.length - 1];
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.5) return;
  points.push(point);
  dist.push(Math.max(meters, dist[dist.length - 1] ?? -Infinity));
  aside.push(lane);
}

/** Adds the streets from one candidate to the next. */
function follow(laid: Laid, from: Candidate, to: Candidate, start: number, end: number, streets: Streets): void {
  const [a, b] = [from.edge!, to.edge!];
  const way: { edge: Edge; from: number; to: number }[] = [];
  if (a.id === b.id && to.along >= from.along - 6) {
    if (to.along <= from.along) return;
    way.push({ edge: a, from: from.along, to: to.along });
  } else {
    const by = new Map<number, number>();
    streets.search(a, (node, _, id) => {
      by.set(node, id);
      return node === b.from;
    });
    way.push({ edge: b, from: 0, to: to.along });
    for (let node = b.from; node !== a.to; ) {
      const edge = streets.edge(by.get(node)!);
      way.unshift({ edge, from: 0, to: edge.length });
      node = edge.from;
    }
    way.unshift({ edge: a, from: from.along, to: a.length });
  }
  const length = way.reduce((sum, piece) => sum + piece.to - piece.from, 0) || 1;
  let gone = 0;
  for (const { edge, from: first, to: last } of way) {
    const at = (meters: number) => start + ((end - start) * (gone + meters - first)) / length;
    for (let i = 0; i < streets.size(edge); i++) {
      const here = streets.alongTo(edge, i);
      if (here > first && here < last) put(laid, streets.corner(edge, i), at(here), edge.aside);
    }
    put(laid, streets.pointOn(edge, last), at(last), edge.aside);
    gone += last - first;
  }
}

/** Moves the line to its lane, rounds its corners and drops the points that don't show. */
function finish({ points, dist, aside }: Laid): { coords: number[]; dist: number[] } {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const lanes = points.map((point, i): Point => {
    let [lane, weights] = [0, 0];
    for (const step of [-1, 1]) {
      for (let n = step < 0 ? i : i + 1; n >= 0 && n < points.length; n += step) {
        const weight = 1 - Math.abs(along[n]! - along[i]!) / LANE_CHANGE_M;
        if (weight <= 0) break;
        lane += aside[n]! * weight;
        weights += weight;
      }
    }
    lane /= weights;
    const [before, after] = [points[i - 1] ?? point, points[i + 1] ?? point];
    const unit = (a: Point, b: Point): Point => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    };
    const [u, v] = [unit(before, point), unit(point, after)];
    // Out along the bisector, so both sides of a corner keep their distance.
    const [nx, ny] = [u[1] + v[1], -(u[0] + v[0])];
    const size = Math.hypot(nx, ny);
    if (size < 0.4) return point;
    const reach = (lane * Math.min(1.6, i > 0 && i < points.length - 1 ? 2 / size : 1)) / size;
    return [point[0] + nx * reach, point[1] + ny * reach];
  });

  const out: { points: Point[]; dist: number[] } = { points: [lanes[0]!], dist: [dist[0]!] };
  for (let i = 1; i < lanes.length - 1; i++) {
    const [a, b, c] = [lanes[i - 1]!, lanes[i]!, lanes[i + 1]!];
    const [before, after] = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const turn = Math.abs(Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])));
    if (turn < 0.2 || before < 1 || after < 1) {
      out.points.push(b);
      out.dist.push(dist[i]!);
      continue;
    }
    const [back, on] = [Math.min(0.5, CORNER_M / before), Math.min(0.5, CORNER_M / after)];
    const p: Point = [b[0] + (a[0] - b[0]) * back, b[1] + (a[1] - b[1]) * back];
    const q: Point = [b[0] + (c[0] - b[0]) * on, b[1] + (c[1] - b[1]) * on];
    const [first, last] = [dist[i]! + (dist[i - 1]! - dist[i]!) * back, dist[i]! + (dist[i + 1]! - dist[i]!) * on];
    for (let n = 0; n <= 4; n++) {
      const t = n / 4;
      const [k, l, m] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
      out.points.push([p[0] * k + b[0] * l + q[0] * m, p[1] * k + b[1] * l + q[1] * m]);
      out.dist.push(first + (last - first) * t);
    }
  }
  out.points.push(lanes.at(-1)!);
  out.dist.push(dist.at(-1)!);

  const coords = out.points.flatMap(([x, y]) => [x / M_LON, y / M_LAT]);
  const keep = simplifyIndices(coords, TOLERANCE_M);
  return { coords: keep.flatMap((i) => [coords[i * 2]!, coords[i * 2 + 1]!]), dist: keep.map((i) => out.dist[i]!) };
}
