// Fetches and levels the elevation tiles off the main thread, so the map never
// stutters for it. See ground.ts.
import allStreets from "./data/streets.bin?url";
import { levelGround, MARGIN, STREET_REACH, type ChannelReply, type ChannelRequest, type Street } from "./leveling";

export type GroundRequest =
  /** The timetable's streets and tracks as lon, lat pairs, and what the ground is cut down to as lon, lat, height. Tiles wait for them. */
  | { streets: Float32Array[]; cut: Float32Array; zoom: number }
  /** Where ground.provider.ts asks for tiles. */
  | { channel: string }
  | { id: number; z: number; x: number; y: number };
export type GroundReply = { id: number; tile?: Float32Array; error?: string };

const SOURCE_TILES = "https://tiles.mapterhorn.com";
const SIZE = 512;

/** The latest results of a slow function, by tile; failures are tried again. */
function remember(make: (z: number, x: number, y: number) => Promise<Float32Array>, most: number) {
  const made = new Map<string, Promise<Float32Array>>();
  return (z: number, x: number, y: number): Promise<Float32Array> => {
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
}, 40);

/** Streets by the tile they pass, in samples from the world's northwest corner. */
const streetsIn = new Map<string, Set<Street>>();
let streetZoom = 0;
/** In samples from the world's northwest corner, with heights. */
let cut: number[] = [];
let streetsReady: () => void;
const streets = new Promise<void>((resolve) => (streetsReady = resolve));

/** Takes the streets by their middle, and the traffic's lines only where there is none: a lane can hang over the edge of a cliff. */
function takeStreets(middles: Float32Array[], traffic: Float32Array[], zoom: number): void {
  streetZoom = zoom;
  const world = 2 ** zoom * SIZE;
  // Hundreds of lines share the same streets: each stretch is laid once per direction.
  const seen = new Set<number>();
  const covered = new Set<number>();
  for (const [n, line] of [...middles, ...traffic].entries()) {
    const isMiddle = n < middles.length;
    const xy: number[] = [];
    for (let i = 0; i < line.length; i += 2) {
      const x = (line[i]! / 360 + 0.5) * world;
      const y = (0.5 - Math.asinh(Math.tan((line[i + 1]! * Math.PI) / 180)) / (2 * Math.PI)) * world;
      const [fromX, fromY] = i ? xy.slice(-2) as [number, number] : [x, y];
      const steps = Math.ceil(Math.hypot(x - fromX, y - fromY)) || (i ? 0 : 1);
      for (let n = 1; n <= steps; n++) xy.push(fromX + ((x - fromX) * n) / steps, fromY + ((y - fromY) * n) / steps);
    }
    const count = xy.length / 2;
    const isNew = (p: number) => {
      const key = Math.floor(xy[p * 2]!) * world + Math.floor(xy[p * 2 + 1]!);
      if (seen.has(key) || (!isMiddle && covered.has(key))) return false;
      if (isMiddle) for (const row of [-1, 0, 1]) for (const column of [-1, 0, 1]) covered.add(key + column * world + row);
      seen.add(key);
      return true;
    };
    for (let p = 0; p < count; p++) {
      if (!isNew(p)) continue;
      const first = p;
      while (p + 1 < count && p - first < 200 && isNew(p + 1)) p++;
      const from = Math.max(0, first - STREET_REACH);
      const street: Street = {
        // Relative to the first point's tile would be finer, but 32-bit floats hold 1/8 of a sample here.
        points: Float32Array.from(xy.slice(from * 2, (p + 1 + STREET_REACH) * 2)),
        start: first - from,
        end: p + 1 - from,
      };
      for (let q = first; q <= p; q++) {
        for (const dx of [-6, 6]) {
          for (const dy of [-6, 6]) {
            const key = `${Math.floor((xy[q * 2]! + dx) / SIZE)}/${Math.floor((xy[q * 2 + 1]! + dy) / SIZE)}`;
            const there = streetsIn.get(key);
            if (there) there.add(street);
            else streetsIn.set(key, new Set([street]));
          }
        }
      }
    }
  }
  streetsReady();
}

/** The steps of scripts/streets.py, in degrees. */
const STEP = [0.00004, 0.00002] as const;

/** Every other street of the city, as scripts/streets.py wrote them. */
async function fetchStreets(): Promise<Float32Array[]> {
  const response = await fetch(allStreets);
  if (!response.ok) return [];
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
  const lines: Float32Array[] = [];
  const point = [0, 0];
  while (at < bytes.length) {
    const line = new Float32Array(next() * 2);
    for (let i = 0; i < line.length; i++) {
      const step = next();
      point[i % 2]! += (step >>> 1) ^ -(step & 1);
      line[i] = point[i % 2]! * STEP[i % 2]!;
    }
    lines.push(line);
  }
  return lines;
}
/** Without them the streets with traffic still lie level. */
const others = fetchStreets().catch(() => []);

function takeCut(line: Float32Array, zoom: number): void {
  const world = 2 ** zoom * SIZE;
  for (let i = 0; i < line.length; i += 3) {
    cut.push((line[i]! / 360 + 0.5) * world, (0.5 - Math.asinh(Math.tan((line[i + 1]! * Math.PI) / 180)) / (2 * Math.PI)) * world, line[i + 2]!);
  }
}

const levelTile = remember(async (z, x, y) => {
  const around = await Promise.all(Array.from({ length: 9 }, (_, i) => sourceTile(z, x + (i % 3) - 1, y + Math.floor(i / 3) - 1)));
  await streets;
  const size = SIZE + MARGIN * 2;
  const raw = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    const v = row - MARGIN + SIZE;
    for (let column = 0; column < size; column++) {
      const u = column - MARGIN + SIZE;
      raw[row * size + column] = around[Math.floor(v / SIZE) * 3 + Math.floor(u / SIZE)]![(v % SIZE) * SIZE + (u % SIZE)]!;
    }
  }
  const here = z === streetZoom ? [...streetsIn.get(`${x}/${y}`) ?? []] : [];
  const ground = levelGround(raw, size, here, z === streetZoom ? cut : [], x * SIZE - MARGIN, y * SIZE - MARGIN);
  const out = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    const start = (row + MARGIN) * size + MARGIN;
    out.set(ground.subarray(start, start + SIZE), row * SIZE);
  }
  return out;
}, 64);

const reply = (message: GroundReply) => self.postMessage(message);

function openChannel(name: string): void {
  const channel = new BroadcastChannel(name);
  channel.onmessage = async ({ data }: MessageEvent<ChannelRequest | ChannelReply>) => {
    if (!("z" in data)) return;
    const { id, z, x, y } = data;
    channel.postMessage(await levelTile(z, x, y).then(
      (heights): ChannelReply => ({ id, heights }),
      (error): ChannelReply => ({ id, error: String(error) }),
    ));
  };
}

self.onmessage = async ({ data }: MessageEvent<GroundRequest>) => {
  if ("streets" in data) {
    takeCut(data.cut, data.zoom);
    return takeStreets(await others, data.streets, data.zoom);
  }
  if ("channel" in data) return openChannel(data.channel);
  const { id, z, x, y } = data;
  try {
    reply({ id, tile: await levelTile(z, x, y) });
  } catch (error) {
    reply({ id, error: String(error) });
  }
};
