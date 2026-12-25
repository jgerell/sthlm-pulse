// The houses' tiles, made in Mapbox's own workers. The inner city's come ready-made
// (scripts/house_tiles.py) with the colors, roofs and years known for them; the rest of the
// region's are made here from Mapbox's plain footprints, in the style of the years most
// houses around are from.
//
// Mapbox's "building" layer draws windows only on walls given as lines of their own, and
// skips houses with courtyards or reaching outside their tile, so those are filled and cut.
// It also stands houses at sea level whatever the terrain, so the ground's height is added here.
import { classifyRings, VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import STYLES from "./data/house-styles.json";
import READY from "./data/house-tiles.json";
import YEARS from "./data/house-years.json";
import OWN from "./data/own-houses.json";
import { askGround } from "./groundChannel";
import { loadGenerator, mend, unitMeters, type Works } from "./houses.mend";
import { GROUND_ZOOM, sample } from "./leveling";

type Point = [number, number];
interface House {
  id: number;
  ring: Point[];
  /** From, to, and the share of it that another house covers. */
  walls: [Point, Point, number][];
  height: number;
  base: number;
  roof: string;
  wall: string;
  roofColor: string;
  /** Which of the styles its windows have, and how many rows of them. Chimneys have neither. */
  style?: number;
  floors?: number;
  /** The house a chimney stands on. */
  on?: number;
  /** Where a cut house's pieces all take the ground's height, so their roofs meet. */
  spot?: Point;
}
interface ReadyProperties {
  source_id: number;
  height: number;
  min_height: number;
  roof: string;
  wall: string;
  roof_color: string;
  cross_perc: number;
  style?: number;
  floors?: number;
  on?: number;
  ground_u?: number;
  ground_v?: number;
}
interface Request { url: string }

const EXTENT = 4096;
/** Meters per unit of a tile, around Stockholm. */
const UNIT_M = 0.152;
const Z = 15;
/** The styles by name; the last one is for offices, whatever their age. */
const OFFICES = STYLES.length - 1;
/** Where the register has no years: villas are mostly older than blocks of flats. */
const [VILLA_STYLE, BLOCK_STYLE] = ["twenties", "records"].map((name) => STYLES.findIndex((s) => s.name === name)) as [number, number];
const OFFICE_TYPES = new Set(["office", "commercial", "retail", "hotel"]);
const BLOCKY = new Set(["office", "commercial", "retail", "industrial", "warehouse", "hotel", "hospital", "parking", "garage", "garages", "supermarket", "school", "university", "train_station", "roof", "service"]);

/** Cuts a ring at one side of the tile. */
function cutAt(ring: Point[], axis: 0 | 1, border: number, keepBelow: boolean): Point[] {
  const inside = (p: Point) => (keepBelow ? p[axis] <= border : p[axis] >= border);
  return ring.flatMap((b, i): Point[] => {
    const a = ring[(i || ring.length) - 1]!;
    if (inside(a) === inside(b)) return inside(b) ? [b] : [];
    const share = (border - a[axis]) / (b[axis] - a[axis]);
    const other = Math.round(a[1 - axis]! + (b[1 - axis]! - a[1 - axis]!) * share);
    const cut: Point = axis === 0 ? [border, other] : [other, border];
    return inside(b) ? [cut, b] : [cut];
  });
}

function areaOf(ring: Point[]): number {
  return ring.reduce((sum, b, i) => {
    const a = ring[(i || ring.length) - 1]!;
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0) / 2;
}

/** A shade lighter or darker, so houses in a row differ. */
function shaded(color: string, step: number): string {
  return `#${[1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(color.slice(i, i + 2), 16) * (1 + step * 0.035))).toString(16).padStart(2, "0")).join("")}`;
}

function readHouses(data: ArrayBuffer, x: number, y: number): House[] {
  const layer = new VectorTile(new Pbf(data)).layers.building;
  const houses: House[] = [];
  for (let i = 0; layer && i < layer.length; i++) {
    const feature = layer.feature(i);
    const { height = 5, min_height: base = 0, type = "", extrude, underground } = feature.properties as Record<string, never>;
    if (feature.type !== 3 || extrude === "false" || underground === "true") continue;
    for (const [outer] of classifyRings(feature.loadGeometry())) {
      let ring = outer!.slice(0, -1).map((p): Point => [p.x, p.y]);
      const whole = ring.every((p) => p[0] >= 0 && p[1] >= 0 && p[0] <= EXTENT && p[1] <= EXTENT);
      if (!whole) {
        for (const axis of [0, 1] as const) ring = cutAt(cutAt(ring, axis, 0, false), axis, EXTENT, true);
      }
      ring = ring.filter((p, n) => p[0] !== ring[(n || ring.length) - 1]![0] || p[1] !== ring[(n || ring.length) - 1]![1]);
      const area = areaOf(ring);
      const meters = Math.abs(area) * UNIT_M ** 2;
      if (ring.length < 3 || meters < 8) continue;
      if (area < 0) ring.reverse();
      const id = Math.floor(feature.id ?? i) % 1_000_003;
      const small = height < 9 && meters < 350;
      const pick = (colors: string[], salt: number) => colors[(id * salt) % colors.length]!;
      const known = (YEARS as Record<string, number>)[`${2 * x + (ring[0]![0] > EXTENT / 2 ? 1 : 0)}/${2 * y + (ring[0]![1] > EXTENT / 2 ? 1 : 0)}`];
      const style = OFFICE_TYPES.has(type) && height > 8 ? OFFICES : known ?? (small ? VILLA_STYLE : BLOCK_STYLE);
      const look = STYLES[style]!;
      houses.push({
        id: houses.length + 1,
        ring,
        walls: height - base < 4 && !small ? [] : ring.flatMap((b, n): [Point, Point, number][] => {
          const a = ring[(n || ring.length) - 1]!;
          // Not where the house goes on in the next tile.
          const cut = ([0, 1] as const).some((axis) => a[axis] === b[axis] && (a[axis] === 0 || a[axis] === EXTENT));
          return cut || Math.hypot(b[0] - a[0], b[1] - a[1]) * UNIT_M < 1.5 ? [] : [[a, b, 0]];
        }),
        height: small && meters > 60 ? Math.max(height, 5.5) : height,
        base,
        roof: BLOCKY.has(type) || height > 30 ? "flat" : small ? (whole ? "gabled" : "flat") : height >= 9 ? (whole ? look.roof : "parapet") : "flat",
        wall: shaded(pick(small && look.villas.length ? look.villas : look.walls, 7919), (id % 5) - 2),
        roofColor: shaded(pick(look.roofs, 104_729), (id % 3) - 1),
        style,
        floors: Math.max(1, Math.round((height - base) / look.floor)),
      });
    }
  }
  return houses;
}

/** The inner city's houses, as house_tiles.py wrote them. */
function readReady(data: ArrayBuffer): House[] {
  const layer = new VectorTile(new Pbf(data)).layers.houses;
  const houses = new Map<number, House>();
  for (let i = 0; layer && i < layer.length; i++) {
    const feature = layer.feature(i);
    const points = feature.loadGeometry()[0]!.map((p): Point => [p.x, p.y]);
    const { source_id: id, height, min_height: base, roof, wall, roof_color: roofColor, cross_perc: covered, style, floors, on, ground_u: u, ground_v: v } = feature.properties as unknown as ReadyProperties;
    if (feature.type === 3) houses.set(id, { id, ring: points.slice(0, -1), walls: [], height, base, roof, wall, roofColor, style, floors, on, ...(u !== undefined && v !== undefined && { spot: [u, v] as Point }) });
    else houses.get(id)?.walls.push([points[0]!, points[1]!, covered]);
  }
  return [...houses.values()];
}

/** Leaves out the houses that city.ts has models of its own for. */
function withoutOwn(houses: House[], x: number, y: number): House[] {
  const spots = OWN.map(({ at: [lon, lat] }): Point => {
    const sin = Math.sin((lat! * Math.PI) / 180);
    return [((lon! / 360 + 0.5) * 2 ** Z - x) * EXTENT, ((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** Z - y) * EXTENT];
  }).filter((p) => p.every((at) => at > 0 && at < EXTENT));
  if (!spots.length) return houses;
  const covers = (ring: Point[], [u, v]: Point) => ring.reduce((inside, b, i) => {
    const a = ring[(i || ring.length) - 1]!;
    return (a[1] > v) !== (b[1] > v) && u < a[0] + ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) ? !inside : inside;
  }, false);
  const own = new Set(houses.filter((house) => spots.some((spot) => covers(house.ring, spot))).map((house) => house.id));
  return houses.filter((house) => !own.has(house.id) && !(house.on !== undefined && own.has(house.on)));
}

/** Stands the houses on the ground, which ground.ts has a height of every 5 m. */
async function raise(houses: House[], ground: string, x: number, y: number): Promise<House[]> {
  const share = 2 ** (Z - GROUND_ZOOM);
  const [tileX, tileY] = [Math.floor(x / share), Math.floor(y / share)];
  const heights = await askGround(ground, GROUND_ZOOM, tileX, tileY);
  const size = Math.sqrt(heights.length);
  // Houses reach a little outside their tile.
  const inside = (at: number) => Math.min(Math.max(at, 0), size - 1.01);
  const level = new Map<number, number>();
  // A chimney comes after its house and stands as high as that does.
  return houses.map((house) => {
    const roof = house.on !== undefined && level.get(house.on);
    if (roof) return { ...house, base: roof + house.base, height: roof + house.height };
    const heightOf = ([u, v]: Point) => sample(heights, size, inside(((x + u / EXTENT) / share - tileX) * size), inside(((y + v / EXTENT) / share - tileY) * size));
    const under = house.ring.map(heightOf);
    const lowest = Math.min(...under);
    const middle = house.spot ? heightOf(house.spot) : under.reduce((sum, up) => sum + up, 0) / under.length;
    level.set(house.id, middle);
    return { ...house, base: house.base ? middle + house.base : lowest, height: middle + house.height };
  });
}

let generator: Promise<Works | null> | undefined;
/** The houses in shapes that Mapbox can build. Once they stand on the ground, so a house's pieces stand alike. */
async function mended(houses: House[], y: number): Promise<House[]> {
  // Tried again with the next tile if it didn't come.
  const works = await (generator ??= loadGenerator().catch(() => ((generator = undefined), null)));
  if (!works) return houses;
  const meters = unitMeters(y);
  let next = houses.reduce((most, { id }) => Math.max(most, id), 0) + 1;
  const gone = new Set<number>();
  return houses.flatMap((house) => {
    // A chimney comes after its house.
    if (house.on !== undefined) return gone.has(house.on) ? [] : [house];
    const pieces = mend(house, works, meters);
    if (!pieces.length) gone.add(house.id);
    return pieces.map((piece, i) => (i ? { ...piece, id: next++ } : piece));
  });
}

/** Asks again when Mapbox has been asked too much at once, or the tile's houses would stay away. */
async function fetchPatiently(url: URL, signal: AbortSignal): Promise<Response> {
  for (let wait = 1000; ; wait *= 2) {
    const response = await fetch(url, { signal });
    if ((response.status !== 429 && response.status < 500) || wait > 16_000) return response;
    await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random())));
  }
}

const zigzag = (n: number) => (n << 1) ^ (n >> 31);

/**
 * Mapbox takes houses by the edges of two tiles for the same one if their ids are, and hides one of
 * them. Ours count from 1 in every tile, so each tile gets numbers of its own (up to 2^30).
 */
const firstId = (x: number, y: number) => ((x % 128) * 128 + (y % 128)) * 65_536;

/** Writes a tile with a layer "houses": each house's floor plan, and its walls as lines. */
function writeTile(houses: House[], first: number): ArrayBuffer {
  const keys: string[] = [];
  const values = new Map<string | number, number>();
  const pbf = new Pbf();
  const feature = (id: number, kind: 2 | 3, points: Point[], properties: Record<string, string | number>) => {
    pbf.writeMessage(2, () => {
      pbf.writeVarintField(1, id);
      pbf.writePackedVarint(2, Object.entries(properties).flatMap(([key, value]) => {
        if (!keys.includes(key)) keys.push(key);
        if (!values.has(value)) values.set(value, values.size);
        return [keys.indexOf(key), values.get(value)!];
      }));
      pbf.writeVarintField(3, kind);
      const commands: number[] = [];
      points.forEach(([x, y], i) => {
        if (i === 0) commands.push((1 << 3) | 1);
        if (i === 1) commands.push(((points.length - 1) << 3) | 2);
        const [fromX, fromY] = points[i - 1] ?? [0, 0];
        commands.push(zigzag(x - fromX), zigzag(y - fromY));
      });
      if (kind === 3) commands.push((1 << 3) | 7);
      pbf.writePackedVarint(4, commands);
    }, null);
  };
  pbf.writeMessage(3, () => {
    pbf.writeVarintField(15, 2);
    pbf.writeStringField(1, "houses");
    for (const { id, ring, walls, height, base, roof, wall, roofColor, style, floors } of houses) {
      feature(first + id, 3, ring, { source_id: id, height, min_height: base, roof, wall, roof_color: roofColor, ...(style !== undefined && floors !== undefined && { style, floors }) });
      for (const [a, b, covered] of walls) feature(first + id, 2, [a, b], { source_id: id, cross_perc: covered, distance_to_road: 10, height, min_height: base });
    }
    for (const key of keys) pbf.writeStringField(3, key);
    for (const value of values.keys()) {
      pbf.writeMessage(4, () => (typeof value === "string" ? pbf.writeStringField(1, value) : pbf.writeDoubleField(3, value)), null);
    }
    pbf.writeVarintField(5, EXTENT);
  }, null);
  return pbf.finish().slice().buffer as ArrayBuffer;
}

export default class HouseTiles {
  /** Describes the tiles. The source's address is houses://, and the channel to ask for the ground if it's raised. */
  async load({ request }: { request: Request }) {
    const ground = request.url.replace("houses://", "");
    return {
      tiles: [`mapbox://tiles/mapbox.mapbox-streets-v8/{z}/{x}/{y}.vector.pbf${ground === "flat" ? "" : `?ground=${ground}`}`],
      minzoom: Z,
      maxzoom: Z,
    };
  }

  async loadTile({ x, y }: { z: number; x: number; y: number }, { request, signal }: { request: Request; signal: AbortSignal }) {
    const url = new URL(request.url);
    // The channel to ask for the ground's height, unless it's flat.
    const ground = url.searchParams.get("ground");
    url.searchParams.delete("ground");
    const ready = READY.some(([west, north, east, south]) => x >= west! && x <= east! && y >= north! && y <= south!);
    const response = await fetchPatiently(ready ? new URL(`/houses/${x}/${y}.pbf`, self.location.origin) : url, signal);
    // Out at sea there is no tile.
    if (response.status === 404) return { data: null };
    if (!response.ok) throw new Error(`Houses ${Z}/${x}/${y}: ${response.status}`);
    const data = await response.arrayBuffer();
    const houses = withoutOwn(ready ? readReady(data) : readHouses(data, x, y), x, y);
    const standing = ground && houses.length ? await raise(houses, ground, x, y).catch(() => houses) : houses;
    return { data: writeTile(await mended(standing, y).catch(() => standing), firstId(x, y)) };
  }
}
