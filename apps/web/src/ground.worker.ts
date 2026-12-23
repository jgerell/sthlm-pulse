// Fetches and levels the elevation tiles off the main thread, so the map never
// stutters for it. See ground.ts.
import { layStreets, MARGIN, STREET_REACH, terrace, type Street } from "./leveling";

export type GroundRequest =
  /** The timetable's streets as lon, lat pairs. Tiles wait for them. */
  | { streets: Float32Array[]; zoom: number }
  | { id: number; z: number; x: number; y: number; as: "heights" | "image" };
export type GroundReply = { id: number; tile?: Float32Array | ImageBitmap; error?: string };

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

const sourceTile = remember(async (z, x, y) => {
  const heights = new Float32Array(SIZE * SIZE);
  const response = await fetch(`${SOURCE_TILES}/${z}/${x}/${y}.webp`);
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
let streetsReady: () => void;
const streets = new Promise<void>((resolve) => (streetsReady = resolve));

function takeStreets(lines: Float32Array[], zoom: number): void {
  streetZoom = zoom;
  const world = 2 ** zoom * SIZE;
  // Hundreds of lines share the same streets: each stretch is laid once per direction.
  const seen = new Set<number>();
  for (const line of lines) {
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
      return !seen.has(key) && seen.add(key);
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
        for (const dx of [-4, 4]) {
          for (const dy of [-4, 4]) {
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
  const ground = terrace(raw, size);
  const here = z === streetZoom ? streetsIn.get(`${x}/${y}`) : undefined;
  if (here) layStreets(ground, raw, size, [...here], x * SIZE - MARGIN, y * SIZE - MARGIN);
  const out = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    const start = (row + MARGIN) * size + MARGIN;
    out.set(ground.subarray(start, start + SIZE), row * SIZE);
  }
  return out;
}, 64);

/** Heights in colors, the way MapLibre reads them (terrarium). */
function toImage(heights: Float32Array): Promise<ImageBitmap> {
  const image = new ImageData(SIZE, SIZE);
  for (let i = 0; i < heights.length; i++) {
    const value = Math.round((heights[i]! + 32768) * 256);
    image.data[i * 4] = value >> 16;
    image.data[i * 4 + 1] = (value >> 8) & 255;
    image.data[i * 4 + 2] = value & 255;
    image.data[i * 4 + 3] = 255;
  }
  return createImageBitmap(image, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

const reply = (message: GroundReply, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

self.onmessage = async ({ data }: MessageEvent<GroundRequest>) => {
  if ("streets" in data) return takeStreets(data.streets, data.zoom);
  const { id, z, x, y } = data;
  try {
    const heights = await levelTile(z, x, y);
    if (data.as === "heights") return reply({ id, tile: heights });
    const image = await toImage(heights);
    reply({ id, tile: image }, [image]);
  } catch (error) {
    reply({ id, error: String(error) });
  }
};
