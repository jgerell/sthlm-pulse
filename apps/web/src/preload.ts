// Builds the houses, streets and landmarks before they're needed: where the pointer is, where
// the map is headed, and around the view close up. Mapbox itself begins once they're in view.
import type { LngLat, Map as MapboxMap } from "mapbox-gl/esm";
import { HOUSES_FROM_ZOOM } from "./city";
import { warmGround } from "./ground";

/** Just inside where the houses show. */
const CLOSE = HOUSES_FROM_ZOOM + 0.2;
/** Further out there's no telling where someone will zoom in. */
const FROM_ZOOM = 11;
/** So much further out than the view close up, to have what's around it too. */
const AROUND = 0.6;
/** Tiles of each source at a time, the nearest ones. */
const MOST = window.matchMedia("(pointer: coarse)").matches ? 12 : 36;
/** The pointer or map has to rest for this long. */
const REST_MS = 180;
/** Already done for a place this near, in meters. */
const NEAR_M = 350;

/** Private parts of Mapbox: its tiles, and the cache for those out of view. */
interface TileID {
  key: number;
  canonical: { z: number; x: number; y: number };
}
interface Tile {
  tileID: TileID;
  hasData(): boolean;
}
interface Transform {
  zoom: number;
  center: LngLat;
  clone(): Transform;
  coveringTiles(options: object): TileID[];
}
interface SourceCache {
  usedForTerrain: boolean;
  _source: { type: string };
  _tiles: Map<number, Tile>;
  _cache: { max: number; has(id: TileID): boolean; add(id: TileID, tile: Tile): void };
  _preloadTiles(view: { coveringTiles(options: object): TileID[] }, done: (error: unknown, tiles?: (Tile | undefined)[]) => void): void;
  _unloadTile(tile: Tile): void;
}
interface Insides {
  transform: Transform;
  style: {
    _mergedLayers: Record<string, { type: string; source?: string; isHidden(zoom: number): boolean }>;
    getLayerSourceCache(layer: object): SourceCache | undefined;
  };
}

const TILED = new Set(["vector", "batched-model"]);
const underway = new WeakMap<SourceCache, Set<number>>();

/** Builds what one source has in a view, and leaves it in the cache Mapbox looks in first. */
function fill(cache: SourceCache, view: Transform): void {
  const going = underway.get(cache) ?? new Set();
  underway.set(cache, going);
  let ids: TileID[] = [];
  const missing = (id: TileID) => !cache._tiles.has(id.key) && !cache._cache.has(id);
  // Only asks which tiles there are.
  const nearest = (options: object) => (ids = view.coveringTiles(options).slice(0, Math.min(MOST, cache._cache.max)).filter((id) => missing(id) && !going.has(id.key)));
  cache._preloadTiles({ coveringTiles: (options) => (nearest(options), []) }, () => {});
  for (const id of ids) {
    going.add(id.key);
    // One at a time, so that each can be used as soon as it's done.
    cache._preloadTiles({ coveringTiles: () => [id] }, (_, tiles) => {
      going.delete(id.key);
      const tile = tiles?.[0];
      if (!tile) return;
      if (tile.hasData() && missing(id)) cache._cache.add(id, tile);
      else cache._unloadTile(tile);
    });
  }
}

let ready: MapboxMap | null = null;
let last: { center: LngLat; zoom: number } | null = null;

/** Gets a place ready for the view to close in on. */
export function preload(center: LngLat): void {
  if (!ready || ready.getZoom() < FROM_ZOOM) return;
  const zoom = Math.max(CLOSE, ready.getZoom() - AROUND);
  if (last && last.center.distanceTo(center) < NEAR_M && Math.abs(last.zoom - zoom) < 0.5) return;
  last = { center, zoom };
  const { transform, style } = ready as unknown as Insides;
  try {
    const view = transform.clone();
    view.zoom = zoom;
    view.center = center;
    const caches = new Set<SourceCache>();
    for (const layer of Object.values(style._mergedLayers)) {
      if (!layer.source || layer.isHidden(zoom)) continue;
      const cache = style.getLayerSourceCache(layer);
      if (cache && !cache.usedForTerrain && TILED.has(cache._source.type)) caches.add(cache);
    }
    for (const cache of caches) fill(cache, view);
    warmGround(center);
  } catch (error) {
    // Another version of Mapbox: everything loads when it comes into view.
    console.warn(error);
    ready = null;
  }
}

/** Follows the pointer and the map. */
export function startPreloading(map: MapboxMap): void {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  ready = map;
  let pointer: LngLat | null = null;
  let timer = 0;
  const rest = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!map.isMoving()) preload(map.getZoom() < CLOSE && pointer ? pointer : map.getCenter());
    }, REST_MS);
  };
  map.on("mousemove", ({ lngLat }) => {
    pointer = lngLat;
    if (map.getZoom() < CLOSE) rest();
  });
  map.on("mouseout", () => (pointer = null));
  map.on("wheel", ({ originalEvent }) => {
    // Zooming in goes toward the pointer.
    if (pointer && originalEvent.deltaY < 0) preload(pointer);
  });
  map.on("touchstart", ({ points, lngLat }) => {
    if (points.length > 1) preload(lngLat);
  });
  map.on("moveend", rest);
  rest();
}
