import type { Map as MapboxMap } from "mapbox-gl/esm";

/** Phones have up to 3 pixels for each point: nobody sees the last ones, but they cost as much to draw. */
const TOUCH = window.matchMedia("(pointer: coarse)").matches;
/** A phone begins lower, rather than being slow until it has been measured. */
const MOST = TOUCH ? 1.6 : 2;
const STEPS = [2, 1.5, 1.15, 1].filter((step) => step < MOST + 0.01);
/** Slower than this between pictures (about 36 a second), and the map is drawn with fewer pixels. */
const SLOW_MS = 28;
const PICTURES = TOUCH ? 45 : 90;
/** Tiles are being built just after a change, which is slow in itself. */
const SETTLE_MS = TOUCH ? 2500 : 4000;
/** Fewer pixels have to make it at least this much faster, or it's something else that is slow. */
const WORTH_IT = 0.9;

const real = window.devicePixelRatio;
const descriptor = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
let most = Infinity;

/** Mapbox has no setting for its resolution: it reads the window's. */
export function limitPixels(): void {
  if (!descriptor?.configurable || !descriptor.get) return;
  most = MOST;
  Object.defineProperty(window, "devicePixelRatio", { ...descriptor, get: () => Math.min(descriptor.get!.call(window) as number, most) });
}

interface Size {
  width: number;
  height: number;
}
/** Private parts of Mapbox and deck.gl. */
interface Shadows {
  _forceDisable?: boolean;
}
interface Insides {
  _resizeCanvas?: (width: number, height: number) => void;
  painter?: Size & { _shadowRenderer?: Shadows; shadowRenderer?: Shadows; resize: (width: number, height: number) => void };
  __deck?: { device?: { canvasContext?: { setDrawingBufferSize: (width: number, height: number) => void } } };
}

/** What Mapbox's own `resize` does, which it only does when the window has another size. */
function redraw(map: MapboxMap): void {
  const { _resizeCanvas, painter } = map as unknown as Insides;
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  _resizeCanvas?.call(map, width, height);
  painter?.resize(width, height);
  map.triggerRepaint();
}

/** deck.gl goes by the screen's own pixels, and would draw on another scale than the map. */
function followMap(map: MapboxMap): void {
  const { painter, __deck: deck } = map as unknown as Insides;
  if (painter) deck?.device?.canvasContext?.setDrawingBufferSize(painter.width, painter.height);
}

/** Tells, picture by picture, whether the computer keeps up, and lowers the map's resolution where it doesn't. */
export function createQuality(map: MapboxMap): (now: number) => void {
  let gaps: number[] = [];
  let last = 0;
  let waitUntil = performance.now() + 2 * SETTLE_MS;
  let before: { most: number; gap: number } | null = null;
  let done = most === Infinity || real <= 1;

  const change = (to: number, now: number) => {
    most = to;
    // The houses' shadows are a fifth of a close picture. A phone that's fast enough keeps them.
    const { painter } = map as unknown as Insides;
    const shadows = painter?._shadowRenderer ?? painter?.shadowRenderer;
    if (TOUCH && shadows) shadows._forceDisable = to < MOST;
    redraw(map);
    followMap(map);
    waitUntil = now + SETTLE_MS;
  };

  return (now) => {
    if (most !== Infinity) followMap(map);
    const gap = now - last;
    last = now;
    // Longer ones are a hidden tab or something loading.
    if (done || now < waitUntil || gap > 250) return;
    gaps.push(gap);
    if (gaps.length < PICTURES) return;
    const middle = gaps.sort((a, b) => a - b)[PICTURES >> 1]!;
    gaps = [];
    if (before && middle > before.gap * WORTH_IT) {
      // A phone saving its battery draws 30 a second whatever we do.
      done = true;
      return change(before.most, now);
    }
    before = null;
    if (middle < SLOW_MS) return;
    const next = STEPS.find((s) => s < Math.min(real, most) - 0.05);
    if (next === undefined) {
      done = true;
      return;
    }
    before = { most, gap: middle };
    change(next, now);
  };
}
