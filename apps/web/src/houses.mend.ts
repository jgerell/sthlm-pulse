// Mapbox's generator makes nothing at all of some footprints, mostly bent ones: of 157 houses in
// the inner city only the chimneys were seen. Nothing in their shape tells which, so every house
// is tried on the same generator first. One that fails starts at another of its corners, which
// often helps, or else is cut in pieces along lines between its corners. The trial has to be exactly
// as Mapbox does it, windows' width and all: hundreds more passed one that wasn't.
import STYLES from "./data/house-styles.json";

type Point = [number, number];
interface Shape {
  ring: Point[];
  walls: [Point, Point, number][];
  height: number;
  base: number;
  roof: string;
  style?: number;
}

/** The one mapbox-gl 3.37 loads. Without it the houses are left as they are. */
const GENERATOR = "https://api.mapbox.com/mapbox-gl-js/building-gen/building_gen_v1.2.6.wasm";
const ROOFS = ["parapet", "hipped", "gabled", "flat", "mansard", "skillion", "pyramidal"];
/** Mapbox counts twice as many units on a tile's side. */
const UNITS = 2;
/** Its meters in one of these units, by the tile's row on zoom level 15. */
export function unitMeters(y: number): number {
  const up = Math.exp(Math.PI * (1 - (2 * y) / 2 ** 15));
  return (40_075_017 * 2 * up) / (up * up + 1) / 8192 / 2 ** 15;
}
/** What it reads its input from, in bytes, as in Mapbox's own code: larger houses fail there too. */
const ROOM = 4096;

/** Whether a house can be built, with a tile's meters. */
export type Works = (house: Shape, meters: number) => boolean;

/** Its functions by their names in the file, in the order Mapbox's building_gen.ts has them. */
interface Generator {
  f: WebAssembly.Memory;
  g(): void;
  h(x: number, y: number, z: number, meters: number): void;
  i(bake: number, occlusion: number): void;
  j(convert: number, zoom: number): void;
  k(simplify: number): void;
  l(facadeHeight: number, eaves: number): void;
  m(facade: number, modify: number, width: number): void;
  n(distance: number): void;
  o(id: number, source: number, base: number, height: number, roof: number, points: number, ends: number, rings: number): void;
  p(source: number, covered: number, toRoad: number, entrances: number, entranceCount: number, points: number, count: number): void;
  q(): number;
  t(): number;
  H(): number;
  K(bytes: number): number;
}

export async function loadGenerator(file: Promise<Response> = fetch(GENERATOR)): Promise<Works> {
  let memory: WebAssembly.Memory;
  const nothing = () => {};
  const stop = () => { throw new Error("Mapbox's generator stopped"); };
  const grow = (size: number) => {
    memory.grow(Math.ceil(Math.max(size - memory.buffer.byteLength, memory.buffer.byteLength * 0.2) / 65_536));
    return 1;
  };
  const { instance } = await WebAssembly.instantiate(await (await file).arrayBuffer(), { a: { a: stop, f: grow, g: stop, b: nothing, c: nothing, d: nothing, e: nothing } });
  const make = instance.exports as unknown as Generator;
  make.g();
  memory = make.f;
  const room = make.K(ROOM);
  make.i(0, 0.3);
  make.j(0, 16);
  make.k(1);
  make.n(3);
  return ({ ring, walls, height, base, roof, style }, meters) => {
    make.h(1, -1, meters, meters);
    const facade = walls.length > 0 && style !== undefined && height - base >= 4;
    make.l(facade && base === 0 && height <= 10 ? 3 : 4, 1);
    make.m(facade ? 1 : 0, facade ? 1 : 0, facade ? STYLES[style]!.unit / meters : 1);
    let used = 0;
    const put = (values: number[], Kind: typeof Float32Array | typeof Int32Array) => {
      const at = room + used;
      used += values.length * 4;
      if (used <= ROOM) new Kind(memory.buffer, at, values.length).set(values);
      return at;
    };
    const line = (points: Point[]) => points.flatMap(([x, y]) => [x * UNITS, y * UNITS]);
    const corners = line([...ring, ring[0]!].reverse());
    if ((corners.length + 2 + walls.length * 4) * 4 > ROOM) return false;
    const ends = put([0, corners.length], Int32Array);
    make.o(1, 0, base, height, ROOFS.indexOf(roof), put(corners, Float32Array), ends, 1);
    for (const [a, b, covered] of walls) make.p(0, covered, 10, room, 0, put(line([a, b]), Float32Array), 4);
    return make.q() !== 0 && make.t() > 0 && make.H() > 0;
  };
}

const turn = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
const areaOf = (ring: Point[]) => ring.reduce((sum, b, i) => {
  const a = ring[(i || ring.length) - 1]!;
  return sum + a[0] * b[1] - b[0] * a[1];
}, 0) / 2;

/** The two halves of a footprint on either side of a line between two corners that runs inside it: as even as can be. */
function halve(ring: Point[]): [Point[], Point[]] | null {
  const n = ring.length;
  const way = Math.sign(areaOf(ring));
  const at = (i: number) => ring[(i + n) % n]!;
  /** Whether a corner sees b between its two walls. */
  const looks = (i: number, b: Point) => {
    const [before, here, after] = [at(i - 1), at(i), at(i + 1)];
    const [left, right] = [turn(here, after, b) * way > 0, turn(before, here, b) * way > 0];
    return turn(before, here, after) * way > 0 ? left && right : left || right;
  };
  let best: { least: number; halves: [Point[], Point[]] } | null = null;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      const [a, b] = [at(i), at(j)];
      if ((i === 0 && j === n - 1) || !looks(i, b) || !looks(j, a)) continue;
      const crossed = ring.some((q, k) => {
        const p = at(k - 1);
        if (p === a || q === a || p === b || q === b) return false;
        return turn(a, b, p) * turn(a, b, q) <= 0 && turn(p, q, a) * turn(p, q, b) <= 0;
      });
      if (crossed) continue;
      const halves: [Point[], Point[]] = [ring.slice(i, j + 1), [...ring.slice(j), ...ring.slice(0, i + 1)]];
      const least = Math.min(...halves.map((half) => areaOf(half) * way));
      if (least > (best?.least ?? 0)) best = { least, halves };
    }
  }
  return best?.halves ?? null;
}

/** The footprint without its dents. */
function hull(ring: Point[]): Point[] {
  const sorted = [...ring].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const side = (points: Point[]) => points.reduce<Point[]>((kept, p) => {
    while (kept.length > 1 && turn(kept.at(-2)!, kept.at(-1)!, p) <= 0) kept.pop();
    return [...kept, p];
  }, []).slice(0, -1);
  const out = [...side(sorted), ...side(sorted.reverse())];
  return Math.sign(areaOf(out)) === Math.sign(areaOf(ring)) ? out : out.reverse();
}

/** A house as Mapbox can build it: itself, started at another corner, in pieces, or at last a plainer one. */
export function mend<T extends Shape>(house: T, works: Works, meters: number): T[] {
  const turned = (shape: T): T | undefined => {
    for (let i = 0; i < shape.ring.length; i++) {
      const next = i ? { ...shape, ring: [...shape.ring.slice(i), ...shape.ring.slice(0, i)] } : shape;
      if (works(next, meters)) return next;
    }
    return undefined;
  };
  const whole = turned(house) ?? turned({ ...house, roof: "flat" });
  if (whole) return [whole];
  const halves = halve(house.ring);
  if (halves) {
    return halves.flatMap((ring) => {
      const has = (p: Point) => ring.some((q) => q[0] === p[0] && q[1] === p[1]);
      // A sloping roof would leave a valley along the cut.
      return mend({ ...house, ring, roof: "flat", walls: house.walls.filter(([a, b]) => has(a) && has(b)) }, works, meters);
    });
  }
  const plain = { ...house, roof: "flat", walls: [] };
  const last = turned(plain) ?? turned({ ...plain, ring: hull(house.ring) });
  return last ? [last] : [];
}
