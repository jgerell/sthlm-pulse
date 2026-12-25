// Fetches and levels the elevation tiles off the main thread, so the map never
// stutters for it. See ground.ts.
import allStreets from "./data/streets.bin?url";
import rebuiltGround from "./data/rebuilt.bin?url";
import shoreline from "./data/water.bin?url";
import { CLOSE_ZOOM, flood, GROUND_MARGIN, GROUND_ZOOM, LAND_ZOOM, layGround, levelLand, makerOf, MARGIN, putRebuilt, refine, sample, STREET_REACH, withWater, type ChannelReply, type ChannelRequest, type Ground, type Land, type Rebuilt, type Street } from "./leveling";

export type GroundRequest =
  /** The timetable's streets and tracks as lon, lat pairs, the metro's tracks as lon, lat, height, what the ground is cut down to as lon, lat, height, and what it stays below as lon, lat, height, half the width in meters. Tiles wait for them. */
  | { streets: Float32Array[]; beds: readonly Float32Array[]; cut: Float32Array; under: Float32Array }
  /** Where ground.provider.ts asks for tiles, and which share of them this worker makes. */
  | { channel: string; share: number; of: number }
  /** A tile that will be asked for soon, or that can't wait any longer. */
  | { warm: number; x: number; y: number }
  /** `later` for one out of view. */
  | { id: number; z: number; x: number; y: number; later: boolean };
export type GroundReply = { id: number; tile?: Float32Array; error?: string };

const SOURCE_TILES = "https://tiles.mapterhorn.com";
const SIZE = 512;
/** Meters between the samples of the finer ground, in Stockholm. */
const SAMPLE_M = 4.88;

/** The latest results of a slow function, by tile; failures are tried again. */
function remember<T>(make: (z: number, x: number, y: number) => Promise<T>, most: number) {
  const made = new Map<string, Promise<T>>();
  return (z: number, x: number, y: number): Promise<T> => {
    const key = `${z}/${x}/${y}`;
    const tile = made.get(key) ?? make(z, x, y);
    made.delete(key);
    made.set(key, tile);
    tile.catch(() => made.delete(key));
    if (made.size > most) made.delete(made.keys().next().value!);
    return tile;
  };
}

/** The service is short of breath at times: a few tries, further and further apart. */
async function fetchTile(address: string): Promise<Response> {
  for (let wait = 700; ; wait *= 2.5) {
    try {
      const response = await fetch(address);
      if (response.status < 500 && response.status !== 429) return response;
      throw new Error(`Elevation tile: ${response.status}`);
    } catch (error) {
      if (wait > 11_000) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random())));
    }
  }
}

const sourceTile = remember(async (z, x, y) => {
  const heights = new Float32Array(SIZE * SIZE);
  const response = await fetchTile(`${SOURCE_TILES}/${z}/${x}/${y}.webp`);
  // Open sea has no tile.
  if (response.status === 404 || response.status === 204) return heights;
  if (!response.ok) throw new Error(`Elevation tile: ${response.status}`);
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const context = new OffscreenCanvas(SIZE, SIZE).getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  image.close();
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = Math.max(0, data[i * 4]! * 256 + data[i * 4 + 1]! + data[i * 4 + 2]! / 256 - 32768);
  }
  return heights;
}, 30);

/** Marked squares, in blocks of 64 by 64: a set of a million numbers takes seconds to fill. */
class Marks {
  private readonly blocks = new Map<number, Uint32Array>();
  private key = -1;
  private block: Uint32Array | undefined;

  private find(x: number, y: number): void {
    const key = (x >> 6) * 2 ** 17 + (y >> 6);
    if (key === this.key) return;
    this.key = key;
    this.block = this.blocks.get(key);
  }

  has(x: number, y: number): boolean {
    this.find(x, y);
    return this.block !== undefined && (this.block[(y & 63) * 2 + ((x >> 5) & 1)]! & (1 << (x & 31))) !== 0;
  }

  add(x: number, y: number): void {
    this.find(x, y);
    if (!this.block) this.blocks.set(this.key, (this.block = new Uint32Array(128)));
    this.block[(y & 63) * 2 + ((x >> 5) & 1)]! |= 1 << (x & 31);
  }
}

/** Streets by the tile they pass (`tileKey`), in samples from the world's northwest corner. */
const streetsIn = new Map<number, Set<Street>>();
const tileKey = (x: number, y: number): number => x * 2 ** GROUND_ZOOM + y;
/** In samples from the world's northwest corner, with heights. */
const cut: number[] = [];
/** By tile, with half the width in samples too. */
const underIn = new Map<string, number[]>();
let streetsReady: () => void;
const streets = new Promise<void>((resolve) => (streetsReady = resolve));

/** Takes the streets by their middle, and the traffic's lines only where there is none: a lane can hang over the edge of a cliff. */
function takeStreets(middles: Line[], traffic: Float32Array[]): void {
  // Hundreds of lines share the same streets: each stretch is laid once per direction.
  const seen = new Marks();
  const covered = new Marks();
  for (const [n, { points: line, heights, minor }] of [...middles, ...traffic.map((points): Line => ({ points, minor: false }))].entries()) {
    const isMiddle = n < middles.length;
    const xy: number[] = [];
    const ups: number[] = [];
    for (let i = 0; i < line.length; i += 2) {
      const x = (line[i]! / 360 + 0.5) * world;
      const y = (0.5 - Math.asinh(Math.tan((line[i + 1]! * Math.PI) / 180)) / (2 * Math.PI)) * world;
      const fromX = i ? xy[xy.length - 2]! : x;
      const fromY = i ? xy[xy.length - 1]! : y;
      const steps = Math.ceil(Math.hypot(x - fromX, y - fromY)) || (i ? 0 : 1);
      for (let n = 1; n <= steps; n++) {
        xy.push(fromX + ((x - fromX) * n) / steps, fromY + ((y - fromY) * n) / steps);
        if (heights) ups.push(heights[Math.max(0, i / 2 - 1)]! * (1 - n / steps) + heights[i / 2]! * (n / steps));
      }
    }
    const count = xy.length / 2;
    const isNew = (p: number) => {
      const x = Math.floor(xy[p * 2]!);
      const y = Math.floor(xy[p * 2 + 1]!);
      if (isMiddle) {
        covered.add(x >> 1, y >> 1);
        return true;
      }
      if (seen.has(x, y)) return false;
      seen.add(x, y);
      for (let row = -1; row <= 1; row++) for (let column = -1; column <= 1; column++) if (covered.has((x >> 1) + column, (y >> 1) + row)) return false;
      return true;
    };
    for (let p = 0; p < count; p++) {
      if (!isNew(p)) continue;
      const first = p;
      while (p + 1 < count && p - first < 200 && isNew(p + 1)) p++;
      const from = Math.max(0, first - STREET_REACH);
      const street: Street = {
        points: Float64Array.from(xy.slice(from * 2, (p + 1 + STREET_REACH) * 2)),
        start: first - from,
        end: p + 1 - from,
        minor,
        ...(heights && { heights: Float32Array.from(ups.slice(from, p + 1 + STREET_REACH)) }),
      };
      // Mostly the same tiles as at the point before.
      let [lastWest, lastEast, lastNorth, lastSouth] = [-1, -1, -1, -1];
      for (let q = first; q <= p; q++) {
        const [west, east] = [Math.floor((xy[q * 2]! - 10) / SIZE), Math.floor((xy[q * 2]! + 10) / SIZE)];
        const [north, south] = [Math.floor((xy[q * 2 + 1]! - 10) / SIZE), Math.floor((xy[q * 2 + 1]! + 10) / SIZE)];
        if (west === lastWest && east === lastEast && north === lastNorth && south === lastSouth) continue;
        [lastWest, lastEast, lastNorth, lastSouth] = [west, east, north, south];
        for (let x = west; x <= east; x++) {
          for (let y = north; y <= south; y++) {
            const there = streetsIn.get(tileKey(x, y));
            if (there) there.add(street);
            else streetsIn.set(tileKey(x, y), new Set([street]));
          }
        }
      }
    }
  }
  streetsReady();
}

/** The steps of scripts/streets.py, in degrees and meters. */
const STEP = [0.00004, 0.00002, 0.25] as const;

/** Reads a file of whole numbers, 7 bits a byte. */
async function fetchNumbers(address: string): Promise<{ next: () => number; more: () => boolean }> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let at = 0;
  const next = () => {
    let number = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++]!;
      number |= (byte & 127) << shift;
      if (byte < 128) return number;
    }
  };
  return { next, more: () => at < bytes.length };
}

/** A street as lon, lat pairs, with the height at each if it's known. */
interface Line {
  points: ArrayLike<number>;
  heights?: number[];
  minor: boolean;
}

const bedLine = (bed: Float32Array): Line => ({
  points: bed.filter((_, i) => i % 3 !== 2),
  heights: Array.from(bed.filter((_, i) => i % 3 === 2)),
  minor: false,
});

/** Every street of the city, as scripts/streets.py wrote them. */
async function fetchStreets(): Promise<Line[]> {
  const { next, more } = await fetchNumbers(allStreets);
  const lines: Line[] = [];
  const last = [0, 0, 0];
  const value = (n: 0 | 1 | 2) => {
    const step = next();
    last[n]! += (step >>> 1) ^ -(step & 1);
    return last[n]! * STEP[n];
  };
  while (more()) {
    const kind = next();
    const points: number[] = [];
    const heights: number[] = [];
    for (let n = kind >> 2; n > 0; n--) {
      points.push(value(0), value(1));
      if (kind & 1) heights.push(value(2));
    }
    lines.push({ points, minor: (kind & 2) !== 0, ...(kind & 1 && { heights }) });
  }
  return lines;
}

/** Gives which samples of a square are as low as water; nothing for one reaching outside them. */
type Shores = (left: number, top: number, size: number) => Uint8Array | undefined;

/** The shores as scripts/water.py wrote them: for the land, and finer ones for the middle of the city and for its ground close up. */
async function fetchShores(): Promise<[land: Shores, middle: Shores, close: Shores]> {
  const { next } = await fetchNumbers(shoreline);
  return [readShores(next), readShores(next), readShores(next)];
}

function readShores(next: () => number): Shores {
  const [west, north, columns, rows] = [next(), next(), next(), next()];
  const turns = Array.from({ length: rows }, () => {
    let column = 0;
    return Uint16Array.from({ length: next() }, () => (column += next()));
  });
  return (left, top, size) => {
    const [x, y] = [left - west, top - north];
    if (x < 0 || y < 0 || x + size > columns || y + size > rows) return undefined;
    const low = new Uint8Array(size * size);
    for (let row = 0; row < size; row++) {
      const line = turns[y + row]!;
      for (let n = 0; n < line.length; n += 2) {
        const [from, to] = [Math.max(0, line[n]! - x), Math.min(size, (line[n + 1] ?? columns) - x)];
        if (from < to) low.fill(1, row * size + from, row * size + to);
      }
    }
    return low;
  };
}
/** Without them the heights tell where the water is. */
const shores = fetchShores().catch((): [Shores, Shores, Shores] => [() => undefined, () => undefined, () => undefined]);

/** The places whose ground scripts/rebuilt.py has worked out. */
async function fetchRebuilt(): Promise<Rebuilt[]> {
  const { next, more } = await fetchNumbers(rebuiltGround);
  const places: Rebuilt[] = [];
  while (more()) places.push(readRebuilt(next));
  return places;
}
function readRebuilt(next: () => number): Rebuilt {
  const [left, top, columns, rows] = [next(), next(), next(), next()] as const;
  const heights = new Float32Array(columns * rows).fill(NaN);
  const inside: number[] = [];
  for (let row = 0; row < rows; row++) {
    let column = 0;
    const turns = Array.from({ length: next() }, () => (column += next()));
    for (let n = 0; n < turns.length; n += 2) for (let c = turns[n]!; c < (turns[n + 1] ?? columns); c++) inside.push(row * columns + c);
  }
  const sea = [next(), next(), next(), next()];
  let height = 0;
  for (const i of inside) {
    const step = next();
    height += (step >>> 1) ^ -(step & 1);
    heights[i] = height * STEP_REBUILT;
  }
  return { left, top, columns, rows, heights, sea };
}
/** The step of its heights, in meters. */
const STEP_REBUILT = 0.05;
/** Without it the elevation model's own heights stand. */
const rebuilt = fetchRebuilt().catch(() => []);

/** Without them the streets with traffic still lie level. */
const others = fetchStreets().catch(() => []);

const world = 2 ** GROUND_ZOOM * SIZE;

function takeUnder(points: Float32Array): void {
  for (let i = 0; i < points.length; i += 4) {
    const x = (points[i]! / 360 + 0.5) * world;
    const y = (0.5 - Math.asinh(Math.tan((points[i + 1]! * Math.PI) / 180)) / (2 * Math.PI)) * world;
    const half = points[i + 3]! / SAMPLE_M;
    const reach = GROUND_MARGIN + Math.abs(half) + 1;
    for (let column = Math.floor((x - reach) / SIZE); column <= (x + reach) / SIZE; column++) {
      for (let row = Math.floor((y - reach) / SIZE); row <= (y + reach) / SIZE; row++) {
        const key = `${column}/${row}`;
        const there = underIn.get(key);
        if (there) there.push(x, y, points[i + 2]!, half);
        else underIn.set(key, [x, y, points[i + 2]!, half]);
      }
    }
  }
}

function takeCut(line: Float32Array): void {
  for (let i = 0; i < line.length; i += 3) {
    cut.push((line[i]! / 360 + 0.5) * world, (0.5 - Math.asinh(Math.tan((line[i + 1]! * Math.PI) / 180)) / (2 * Math.PI)) * world, line[i + 2]!);
  }
}

/** The middle of a square, without its margin. */
function trim(square: Float32Array, margin: number): Float32Array {
  const out = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    const start = (row + margin) * (SIZE + margin * 2) + margin;
    out.set(square.subarray(start, start + SIZE), row * SIZE);
  }
  return out;
}

/** Lets the messages that have come in be read before the next piece of heavy work. */
const { port1: bell, port2: rope } = new MessageChannel();
const breathing: (() => void)[] = [];
bell.onmessage = () => breathing.shift()!();
const breathe = () => new Promise<void>((resolve) => {
  breathing.push(resolve);
  rope.postMessage(null);
});

/** What's out of view waits until nothing in view does, or the houses there would have to. */
const later = new Map<string, () => Promise<void>>();
let urgent = 0;
let busy = false;
async function goOn(): Promise<void> {
  if (busy) return;
  busy = true;
  while (urgent === 0 && later.size) {
    const [tile, answer] = later.entries().next().value!;
    later.delete(tile);
    await answer();
  }
  busy = false;
}
async function first<T>(work: () => Promise<T>): Promise<T> {
  urgent++;
  try {
    return await work();
  } finally {
    urgent--;
    void goOn();
  }
}

const landTile = remember(async (z, x, y): Promise<Land> => {
  const around = await Promise.all(Array.from({ length: 9 }, (_, i) => sourceTile(z, x + (i % 3) - 1, y + Math.floor(i / 3) - 1)));
  const size = SIZE + MARGIN * 2;
  const raw = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    const v = row - MARGIN + SIZE;
    for (let column = 0; column < size; column++) {
      const u = column - MARGIN + SIZE;
      raw[row * size + column] = around[Math.floor(v / SIZE) * 3 + Math.floor(u / SIZE)]![(v % SIZE) * SIZE + (u % SIZE)]!;
    }
  }
  await breathe();
  return levelLand(raw, size, z === LAND_ZOOM ? (await shores)[0](x * SIZE - MARGIN, y * SIZE - MARGIN, size) : undefined);
}, 12);

const groundTile = remember(async (z, x, y): Promise<Float32Array> => {
  await streets;
  if (z < LAND_ZOOM) return trim(withWater(await landTile(z, x, y)), MARGIN);
  if (z === LAND_ZOOM) {
    // Every other sample of the four finer tiles, so that nothing moves when they take over.
    const parts = await Promise.all([0, 1, 2, 3].map((n) => groundTile(z + 1, x * 2 + (n % 2), y * 2 + (n >> 1))));
    return Float32Array.from({ length: SIZE * SIZE }, (_, i) => {
      const [column, row] = [(i % SIZE) * 2, Math.floor(i / SIZE) * 2];
      return parts[Math.floor(row / SIZE) * 2 + Math.floor(column / SIZE)]![(row % SIZE) * SIZE + (column % SIZE)]!;
    });
  }
  if (z === CLOSE_ZOOM) return closeTile(x, y);
  return trim(flood(await laidTile(z, x, y)), GROUND_MARGIN);
}, 100);

/** A tile of the finer ground with its margin, before the water. */
const laidTile = remember(async (_, x, y): Promise<Ground> => {
  const land = await landTile(LAND_ZOOM, x >> 1, y >> 1);
  const start = (tile: number) => MARGIN + ((tile & 1) * SIZE - GROUND_MARGIN) / 2;
  const here = [...streetsIn.get(tileKey(x, y)) ?? []];
  const [left, top, size] = [x * SIZE - GROUND_MARGIN, y * SIZE - GROUND_MARGIN, LAID_SIZE];
  const low = (await shores)[1](left, top, size);
  await breathe();
  const ground = layGround(land, start(x), start(y), size, here, cut, underIn.get(`${x}/${y}`) ?? [], left, top, low);
  for (const by of await rebuilt) putRebuilt(ground, by, left * CLOSER, top * CLOSER, size, CLOSER, cut);
  return ground;
}, 12);
const LAID_SIZE = SIZE + GROUND_MARGIN * 2;
const CLOSER = 2 ** (CLOSE_ZOOM - GROUND_ZOOM);

/** The same ground closer up, with a sharp edge to the water. */
async function closeTile(x: number, y: number): Promise<Float32Array> {
  const [column, row] = [Math.floor(x / CLOSER), Math.floor(y / CLOSER)];
  const ground = await laidTile(GROUND_ZOOM, column, row);
  const [fromColumn, fromRow] = [GROUND_MARGIN + (x / CLOSER - column) * SIZE, GROUND_MARGIN + (y / CLOSER - row) * SIZE];
  const low = (await shores)[2](x * SIZE, y * SIZE, SIZE);
  if (!low) {
    const flooded = flood(ground);
    return Float32Array.from({ length: SIZE * SIZE }, (_, i) => sample(flooded, LAID_SIZE, fromColumn + (i % SIZE) / CLOSER, fromRow + Math.floor(i / SIZE) / CLOSER));
  }
  const close = refine(ground, LAID_SIZE, fromColumn, fromRow, SIZE, CLOSER, low);
  for (const by of await rebuilt) putRebuilt(close, by, x * SIZE, y * SIZE, SIZE, 1);
  return flood(close);
}

const reply = (message: GroundReply) => self.postMessage(message);

/** All the workers hear every question, and one of them answers. */
function openChannel(name: string, share: number, of: number): void {
  const channel = new BroadcastChannel(name);
  channel.onmessage = async ({ data }: MessageEvent<ChannelRequest | ChannelReply>) => {
    if (!("z" in data)) return;
    const { id, z, x, y } = data;
    if (makerOf(z, x, y, of) !== share) return;
    channel.postMessage(await first(() => groundTile(z, x, y)).then(
      (heights): ChannelReply => ({ id, heights }),
      (error): ChannelReply => ({ id, error: String(error) }),
    ));
  };
}

self.onmessage = async ({ data }: MessageEvent<GroundRequest>) => {
  if ("streets" in data) {
    takeCut(data.cut);
    takeUnder(data.under);
    return takeStreets([...await others, ...data.beds.map(bedLine)], data.streets);
  }
  if ("channel" in data) return openChannel(data.channel, data.share, data.of);
  if ("warm" in data) {
    const { warm: z, x, y } = data;
    // Asked for already, while it was out of view.
    const answer = later.get(`${z}/${x}/${y}`);
    if (answer) {
      later.delete(`${z}/${x}/${y}`);
      return first(answer);
    }
    // Whoever asks for it hears of any error.
    return void (z === LAND_ZOOM ? landTile(z, x, y) : first(() => groundTile(z, x, y))).catch(() => {});
  }
  const { id, z, x, y } = data;
  const answer = () => groundTile(z, x, y).then((tile) => reply({ id, tile }), (error) => reply({ id, error: String(error) }));
  if (!data.later) return first(answer);
  later.set(`${z}/${x}/${y}`, answer);
  return goOn();
};
