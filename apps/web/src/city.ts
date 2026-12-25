// The city the traffic runs through: Mapbox Standard in colors of our own, with houses that
// have windows and roofs, landmarks and pavements. One style does for every light.
import coverUrl from "./data/cover.json?url";
import cuttingsUrl from "./data/cuttings.json?url";
import { addTileProvider, type GeoJSONSource, type LayerSpecification, type Map as MapboxMap, type SourceSpecification } from "mapbox-gl/esm";
// Mapbox loads what draws houses on demand, and drops the house tiles that arrive before it.
import "mapbox-gl/dist/esm/hd.shared.js";
import { GROUND_CHANNEL } from "./ground";
import housesProvider from "./houses.provider.ts?worker&url";
import { footprints } from "./bridges";
import { thin } from "./trips";
import STYLES from "./data/house-styles.json";
import OWN from "./data/own-houses.json";
import type { Light } from "./daylight";

type Expression = unknown[];
type Colors = Record<string, string>;

export const STYLE = "mapbox://styles/mapbox/standard";
/** Below it is what lies on the ground, above it what's always seen. */
export const HOUSES_LAYER = "houses";
/** All houses show from here, ours and the landmarks. */
export const HOUSES_FROM_ZOOM = 14;
const LANDMARKS_LAYER = "landmarks";
const CLEARED_LAYER = "cleared";
const OWN_LAYER = "own-houses";
const OWN_WITHIN_M = 3000;
const OWN_PARTS = ["house", "glass", "lit"] as const;

/** Plaster and brick, for landmarks without colors of their own below. */
const FACADES = ["#e3bd85", "#eddcb8", "#dba883", "#e9e1d2", "#c98d78", "#ecc9a8", "#dccba6", "#e2d8c8"];
const ROOFS = ["#8b8788", "#b97a64", "#7f8c8a", "#a86f5c"];
const GLASS = "#6f8296";
/** Landmarks by Mapbox's number for the model: walls and roof, after the real ones. */
const LANDMARKS: Record<string, [wall: string, roof: string]> = {
  "378052205393750527": ["#a8543f", "#7fa897"], // Stadshuset
  "7272534685092895900": ["#d9b48c", "#8a8c8c"], // Slottet
  "2912634331896956882": ["#e6bf78", "#7f8482"], // Storkyrkan
  "16079017358529404239": ["#dda57e", "#8a8c8c"], // Börshuset
  "10659413001225534778": ["#b4664e", "#7fa897"], // Tyska kyrkan
  "1987687011304627692": ["#ab5b48", "#4f5354"], // Riddarholmskyrkan
  "4654806213816060792": ["#b5664f", "#7fa897"], // Riddarhuset
  "17445583754100382144": ["#d3c9b8", "#86a394"], // Riksdagshuset
  "8529483180260434740": ["#dccba8", "#7fa897"], // Operan
  "14189563997173977540": ["#cfa892", "#707a78"], // Nordiska museet
  "2457732820137775759": ["#c9b79c", "#7fa897"], // NK
  "173008675178027690": ["#6f9ac0", "#7c8184"], // Konserthuset
  "2756930539527766647": ["#c3ccd2", "#8b9094"], // Hötorgsskrapan
  "13466400819602658665": ["#ecc877", "#5b6062"], // Katarina kyrka
  "11926393028498351268": ["#dcc3a4", "#8b9094"], // Nationalmuseum
  "15514960704520992862": ["#8f4e40", "#6f5a50"], // Stadion
  "431299505182795624": ["#d98c55", "#c98455"], // Stadsbiblioteket
  "4119016788237597442": ["#6b4a3c", "#7fa897"], // Vasamuseet
  "17418556330236818084": ["#e3c58e", "#7fa897"], // Hedvig Eleonora
  "1781906908700171363": ["#dcc59a", "#7c8184"], // Centralstationen
  "3307272210372302148": ["#eceff0", "#f4f6f6"], // Globen
};

/** From far off the land is pale, so the lines stand out; the yards turn green up close. */
const GROUND: Colors = {
  colorLand: "#dcdbd5", colorCommercial: "#d6d4cd", colorIndustrial: "#cdcbc4",
  colorEducation: "#d3d4c8", colorMedical: "#d4d3cb", colorGreenspace: "#a4af8b", colorWater: "#6c96aa",
  colorRoads: "#a4a2a5", colorTrunks: "#9b999e", colorMotorways: "#929097",
};
const YARDS = "#a5ad86";
const PARKS = "#82925f";
/** Flagstones and concrete. */
const PAVING = "#cac8c2";
const ROCK = "#a39f95";
/** Runways, and the concrete the planes stand on. */
const ASPHALT = "#8d8c90";
const APRON = "#b5b3b2";
const AIRFIELD = "#b3ba9c";
/** The ground around the railway. */
const GRAVEL = "#aca69c";

/** Settings of Mapbox Standard: names of places only, and neither its own houses nor its symbols. */
export function basemapConfig(light: Light): Record<string, unknown> {
  return {
    ...GROUND,
    lightPreset: light,
    showPointOfInterestLabels: false,
    showTransitLabels: false,
    showRoadLabels: false,
    showLandmarkIcons: false,
    showLandmarkIconLabels: false,
    showAdminBoundaries: false,
    // Otherwise its houses are drawn flat, under ours.
    colorBuildings: "rgba(0, 0, 0, 0)",
    show3dBuildings: false,
    show3dLandmarks: false,
  };
}

/** One of the colors, picked by the landmark's number. */
function pick(colors: string[]): Expression {
  return ["step", ["random", 0, colors.length, ["id"]], colors[0], ...colors.slice(1).flatMap((c, i) => [i + 1, c])];
}

const landmarkColor = (part: 0 | 1, rest: Expression): Expression =>
  ["match", ["to-string", ["id"]], ...Object.entries(LANDMARKS).flatMap(([id, colors]) => [id, colors[part]]), rest];

const landmarkPaint = (window: string): Expression =>
  ["match", ["get", "part"], "roof", landmarkColor(1, pick(ROOFS)), "wall", landmarkColor(0, pick(FACADES)), "window", window, "#ffffff"];

const housePaint = (window: string): Expression =>
  ["match", ["get", "building-part"], "roof", ["get", "roof_color"], "window", window, "door", "#6d5546", ["get", "wall"]];

/** What a house has by when it's from. */
const byStyle = (value: (style: (typeof STYLES)[number]) => unknown): Expression =>
  ["match", ["coalesce", ["get", "style"], 0], ...STYLES.flatMap((style, i) => [i, value(style)]), value(STYLES[0]!)];

const BALLAST = "#827b74";

/** Pictures from scripts/textures.py. */
const textureUrl = (name: string) => new URL(`/textures/${name}.png`, location.href).href;

/** A width in meters on the ground, at any zoom level. */
const metersWide = (meters: number): Expression =>
  ["interpolate", ["exponential", 2], ["zoom"], 12, (meters * 2 ** 12) / 39_930, 22, (meters * 2 ** 22) / 39_930];

/** Mapbox's types are stricter about expressions than it is. */
const add = (map: MapboxMap, layer: object) => map.addLayer(layer as LayerSpecification);
const paint = (map: MapboxMap, layer: string, name: string, value: unknown) =>
  (map as unknown as { setPaintProperty(layer: string, name: string, value: unknown): void }).setPaintProperty(layer, name, value);

/**
 * The ground up close: green yards, pavements about from wall to wall along the streets,
 * and the parks and water on top so they stop at the quay.
 */
function addGround(map: MapboxMap): void {
  map.addSource("streets", { type: "vector", url: "mapbox://mapbox.mapbox-streets-v8" });
  map.addSource("cover", { type: "geojson", data: coverUrl });
  const near = (from: number, to: number): Expression => ["interpolate", ["linear"], ["zoom"], from, 0, to, 1];
  // The same picture for every tile, so it lies still on the ground. A tile is 156 m wide, and from zoom 17 half that.
  for (const name of ["grass", "grain"]) {
    map.addSource(name, { type: "raster", tiles: [textureUrl(name)], tileSize: 256, minzoom: 17, maxzoom: 18 });
  }
  for (const name of ["grass", "slabs"]) {
    map.loadImage(textureUrl(name), (_, image) => {
      if (image && !map.hasImage(name)) map.addImage(name, image);
    });
  }
  const texture = (id: string) => ({ id: `${id}-texture`, type: "raster", source: id, minzoom: 16, paint: { "raster-opacity": near(16, 16.8), "raster-fade-duration": 0 } });
  add(map, { id: "yards", type: "background", slot: "bottom", minzoom: 14, paint: { "background-color": YARDS, "background-opacity": near(14, 15.2) } });
  const layers = [
    texture("grass"),
    // Where there are hardly any yards (scripts/cover.py).
    { id: "district", type: "fill", source: "cover", minzoom: 14, filter: ["==", ["get", "kind"], "district"], paint: { "fill-color": PAVING, "fill-opacity": near(14, 15.2) } },
    { id: "district-slabs", type: "fill", source: "cover", minzoom: 16, filter: ["==", ["get", "kind"], "district"], paint: { "fill-pattern": "slabs", "fill-opacity": near(16, 16.8) } },
    {
      id: "blocks", type: "fill", "source-layer": "landuse", minzoom: 14,
      filter: ["match", ["get", "class"], ["commercial_area", "industrial", "school", "hospital"], true, false],
      paint: {
        "fill-opacity": near(14, 15.2),
        "fill-color": ["match", ["get", "class"], "commercial_area", GROUND.colorCommercial, "industrial", GROUND.colorIndustrial, "school", "#b9bba0", GROUND.colorMedical],
      },
    },
    {
      id: "paving", type: "line", "source-layer": "road", minzoom: 13, layout: { "line-cap": "round", "line-join": "round" },
      filter: ["all", ["==", ["get", "structure"], "none"], ["match", ["get", "class"], ["primary", "secondary", "tertiary", "street", "street_limited", "pedestrian"], true, false]],
      paint: { "line-color": PAVING, "line-width": metersWide(18), "line-opacity": near(13, 14) },
    },
    {
      id: "slabs", type: "line", "source-layer": "road", minzoom: 16, layout: { "line-cap": "butt", "line-join": "round" },
      filter: ["all", ["==", ["get", "structure"], "none"], ["match", ["get", "class"], ["primary", "secondary", "tertiary", "street", "street_limited", "pedestrian"], true, false]],
      paint: { "line-pattern": "slabs", "line-width": metersWide(18), "line-opacity": near(16, 16.8) },
    },
    // Quays and rocks along the water. The parks go all the way out.
    {
      id: "shores", type: "line", "source-layer": "water", minzoom: 13,
      paint: { "line-color": PAVING, "line-width": metersWide(26), "line-opacity": near(13, 14) },
    },
    {
      id: "parks", type: "fill", "source-layer": "landuse", minzoom: 13,
      filter: ["match", ["get", "class"], ["park", "grass", "wood", "scrub", "cemetery"], true, false],
      paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 13, GROUND.colorGreenspace, 15, PARKS], "fill-opacity": near(13, 14) },
    },
    {
      id: "parks-texture", type: "fill", "source-layer": "landuse", minzoom: 16,
      filter: ["match", ["get", "class"], ["park", "grass", "wood", "scrub", "cemetery"], true, false],
      paint: { "fill-pattern": "grass", "fill-opacity": near(16, 16.8) },
    },
    // Cliffs and quays the map has nothing for (scripts/cover.py).
    {
      id: "cover", type: "fill", source: "cover", minzoom: 13, filter: ["!=", ["get", "kind"], "district"],
      paint: { "fill-color": ["match", ["get", "kind"], "rock", ROCK, "yard", GRAVEL, PAVING], "fill-opacity": near(13, 14) },
    },
    // Mapbox has the airports' fields in yellow, and the yards and parks have covered their asphalt.
    {
      id: "airfields", type: "fill", "source-layer": "landuse", filter: ["==", ["get", "class"], "airport"],
      paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 12, AIRFIELD, 15, YARDS] },
    },
    {
      id: "aprons", type: "fill", "source-layer": "aeroway", minzoom: 12, filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": ["match", ["get", "type"], "runway", ASPHALT, "taxiway", ASPHALT, APRON], "fill-opacity": near(12, 13) },
    },
    ...[["taxiway", 18], ["runway", 45]].map(([type, wide]) => ({
      id: `${type}s`, type: "line", "source-layer": "aeroway", minzoom: 12, layout: { "line-cap": "butt", "line-join": "round" },
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "type"], type]],
      paint: { "line-color": ASPHALT, "line-width": metersWide(wide as number), "line-opacity": near(12, 13) },
    })),
    texture("grain"),
    { id: "water", type: "fill", "source-layer": "water", minzoom: 13, paint: { "fill-color": GROUND.colorWater } },
  ];
  for (const layer of layers) add(map, { source: "streets", slot: "bottom", ...layer });
  // Streets that go over the metro in a cutting (scripts/tracks.py) are bridges of ours: the map's own lie on its floor.
  map.addSource("cuttings", { type: "geojson", data: cuttingsUrl });
  add(map, { id: "cuttings", type: "fill", source: "cuttings", slot: "middle", minzoom: 14, paint: { "fill-color": BALLAST } });
}

const housesUrl = (raised: boolean) => `houses://${raised ? GROUND_CHANNEL : "flat"}`;

let housesRaised = false;
let housesScale = 1;
let landmarksShown = false;
/**
 * Stands the houses on the raised ground, or on a flat one. They come once the ground is all
 * the way up: every change of their scale goes to all of Mapbox's workers, too much for each
 * frame. They're gone for a while whenever they are built anew. Can be called every frame.
 */
export function raiseHouses(map: MapboxMap, raised: boolean, groundScale: number): void {
  const scale = raised && groundScale < 1 ? 0 : 1;
  if (scale !== housesScale) paint(map, HOUSES_LAYER, "building-vertical-scale", (housesScale = scale));
  if (raised === housesRaised) return;
  housesRaised = raised;
  (map.getSource("houses") as { setUrl(url: string): void } | undefined)?.setUrl(housesUrl(raised));
}

/**
 * Mapbox's landmarks are ready long before our houses, and would stand alone in an empty city:
 * they wait for the houses in view. Can be called every frame.
 */
export function showLandmarks(map: MapboxMap): void {
  const close = map.getZoom() >= HOUSES_FROM_ZOOM;
  const show = close && housesScale > 0 && (landmarksShown || map.isSourceLoaded("houses"));
  if (show !== landmarksShown) paint(map, LANDMARKS_LAYER, "model-opacity", (landmarksShown = show) ? 1 : 0);
}

function addHouses(map: MapboxMap): void {
  landmarksShown = false;
  addTileProvider("houses", housesProvider);
  map.addSource("houses", { type: "vector", provider: "houses", url: housesUrl(housesRaised) } as SourceSpecification);
  // On a tilted map Mapbox wants coarser tiles than these for what's far off, and leaves whole blocks
  // empty when there are none. Taking the tiles for smaller ones, it's content farther away.
  (map.getSource("houses") as unknown as { tileSize: number }).tileSize = window.matchMedia("(pointer: coarse)").matches ? 256 : 128;
  const meters: Expression = ["-", ["get", "height"], ["get", "min_height"]];
  add(map, {
    id: HOUSES_LAYER, type: "building", source: "houses", "source-layer": "houses", slot: "middle", minzoom: HOUSES_FROM_ZOOM,
    layout: {
      "building-height": ["get", "height"], "building-base": ["get", "min_height"],
      "building-roof-shape": ["get", "roof"],
      // Not chimneys.
      "building-facade": ["all", ["has", "style"], [">=", meters, 4]],
      "building-facade-floors": ["max", 1, ["coalesce", ["get", "floors"], 1]],
      "building-facade-unit-width": byStyle((style) => style.unit),
      "building-facade-window": byStyle((style) => ["literal", style.window]),
    },
    paint: { "building-color": housePaint(GLASS), "building-ambient-occlusion-intensity": 0.2, "building-cutoff-fade-range": 0.5 },
  });
  map.addSource(LANDMARKS_LAYER, { type: "batched-model", url: "mapbox://mapbox.mapbox-3dbuildings-v1" } as unknown as SourceSpecification);
  add(map, {
    id: LANDMARKS_LAYER, type: "model", source: LANDMARKS_LAYER, slot: "middle", minzoom: HOUSES_FROM_ZOOM,
    paint: {
      "model-color": landmarkPaint(GLASS),
      "model-color-mix-intensity": ["match", ["get", "part"], "logo", 0, 1],
      "model-opacity": 0,
    },
  });
  addOwnHouses(map);
  // Houses reaching into it are left out. Has to come after them.
  map.addSource(CLEARED_LAYER, { type: "geojson", data: NOTHING });
  add(map, { id: CLEARED_LAYER, type: "clip", source: CLEARED_LAYER, slot: "middle", layout: { "clip-layer-types": ["model"] } });
}

/** Houses with models of their own (scripts/villa.py), a layer for each part as the windows change with the light. */
function addOwnHouses(map: MapboxMap): void {
  map.addSource(OWN_LAYER, {
    type: "geojson",
    data: NOTHING,
  });
  for (const part of OWN_PARTS) {
    add(map, {
      id: `${OWN_LAYER}-${part}`, type: "model", source: OWN_LAYER, slot: "middle", minzoom: HOUSES_FROM_ZOOM,
      layout: { "model-id": ["concat", ["get", "model"], `-${part}`] },
      paint: part === "house" ? {} : { "model-color": GLASS, "model-color-mix-intensity": 1, "model-cast-shadows": false },
    });
  }
  map.on("move", look);
  fetchOwnHouses(map);
}

/** The models are fetched when the view is near them for the first time. */
function fetchOwnHouses(map: MapboxMap): void {
  const { lng, lat } = map.getCenter();
  if (map.getZoom() < HOUSES_FROM_ZOOM - 0.5 || !OWN.some(({ at: [lon, north] }) => Math.hypot((lon! - lng) * 56_800, (north! - lat) * 111_320) < OWN_WITHIN_M)) return;
  map.off("move", look);
  for (const part of OWN_PARTS) for (const { model } of OWN) map.addModel(`${model}-${part}`, new URL(`/models/${model}-${part}.glb`, location.origin).href);
  (map.getSource(OWN_LAYER) as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: OWN.map(({ at, model }) => ({ type: "Feature", properties: { model }, geometry: { type: "Point", coordinates: at as [number, number] } })),
  });
}
const look = ({ target }: { target: MapboxMap }) => fetchOwnHouses(target);

/** Some windows are lit when it's dark; the rest stay glass. */
function lightWindows(map: MapboxMap, dark: boolean): void {
  paint(map, HOUSES_LAYER, "building-color", housePaint(dark ? "#ffcf8a" : GLASS));
  paint(map, HOUSES_LAYER, "building-emissive-strength", ["match", ["get", "building-part"], "window", dark ? 0.85 : 0.05, "door", 0.1, 0]);
  paint(map, HOUSES_LAYER, "building-facade-emissive-chance", dark ? 0.35 : 0);
  paint(map, `${OWN_LAYER}-lit`, "model-color", dark ? "#ffcf8a" : GLASS);
  paint(map, `${OWN_LAYER}-lit`, "model-emissive-strength", dark ? 0.85 : 0.05);
  paint(map, LANDMARKS_LAYER, "model-color", landmarkPaint(dark ? "#ffd9a0" : GLASS));
  paint(map, LANDMARKS_LAYER, "model-emissive-strength", ["match", ["get", "part"], "window", dark ? 0.55 : 0, "door", dark ? 1 : 0, "wall", dark ? 0.12 : 0, 0]);
}

/** Close enough for the gap between a bridge and its flat drawing to show. */
const FLAT_BRIDGES_UNTIL_ZOOM = 14;
/** Meters from a deck that count as on it. */
const ON_DECK_M = 4;

interface BasemapStyle {
  _layers: Record<string, { id: string; filter?: unknown }>;
  setFilter(layer: string, filter: unknown, options: { validate: boolean }): void;
  setLayoutProperty(layer: string, property: string, value: unknown): void;
}

/** Mapbox Standard itself, for what it has no setting for: private, so all of this must do without it. */
function basemapOf(map: MapboxMap): BasemapStyle | undefined {
  const { style } = map as unknown as { style?: { fragments?: { id: string; style: BasemapStyle }[] } };
  const basemap = style?.fragments?.find((f) => f.id === "basemap")?.style;
  return basemap?._layers && basemap;
}

/** Arrows on the streets, the numbers of houses and blocks, tunnels, which would lie on top of the ground, and the ferries' dashed routes. */
const CLUTTER = /-arrow|^(building|block)-number-label$|tunnel-|^ferry/;

function hideClutter(map: MapboxMap): void {
  const basemap = basemapOf(map);
  for (const { id } of Object.values(basemap?._layers ?? {})) {
    if (CLUTTER.test(id)) basemap!.setLayoutProperty(id, "visibility", "none");
  }
}

/** The filters Mapbox Standard's bridges came with. */
let bridgeFilters: Map<string, unknown> | null = null;
let flatBridges = true;

/**
 * Leaves out Mapbox's flat bridges where ours stand in 3D; other bridges stay.
 * Can be called every frame. Standard has no setting for it, so this goes into the
 * imported style itself; should that change, the flat bridges are just still there.
 */
export function showFlatBridges(map: MapboxMap, shown: boolean): void {
  if (shown === flatBridges || footprints.road.length === 0) return;
  const basemap = basemapOf(map);
  if (!basemap) return;
  flatBridges = shown;
  bridgeFilters ??= new Map(Object.values(basemap._layers).filter((l) => l.id.startsWith("bridge-") && !CLUTTER.test(l.id)).map((l) => [l.id, l.filter]));
  // Each layer sends its own copy to every one of Mapbox's workers, so with as few numbers as will do:
  // only what can be under its kind of bridge, to about a meter.
  const beside = (decks: typeof footprints.road): Expression => [">=", ["distance", { type: "MultiPolygon", coordinates: decks.map((rings) => rings.map((ring) => {
    const half = ring.length >> 1;
    return [...thin(ring.slice(0, half + 1), 1, Infinity), ...thin(ring.slice(half), 1, Infinity).slice(1)].map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);
  })) }], ON_DECK_M];
  const { road, track, walk } = footprints;
  const [ofRoads, ofTracks, ofWalks] = [beside(road), beside(track), beside([...road, ...walk])];
  for (const [id, filter] of bridgeFilters) {
    const beside = id.startsWith("bridge-rail") ? ofTracks : /path|steps|pedestrian/.test(id) ? ofWalks : ofRoads;
    basemap.setFilter(id, shown ? filter : ["all", filter ?? true, ["step", ["zoom"], true, FLAT_BRIDGES_UNTIL_ZOOM, beside]], { validate: false });
  }
}

/** Builds the city on a map with Mapbox Standard loaded, on raised ground or flat. */
export function buildCity(map: MapboxMap, raised: boolean): void {
  housesRaised = raised;
  hideClutter(map);
  addGround(map);
  addHouses(map);
}

export function setCityLight(map: MapboxMap, light: Light): void {
  map.setConfigProperty("basemap", "lightPreset", light);
  lightWindows(map, light !== "day");
}

const NOTHING = { type: "FeatureCollection" as const, features: [] };
const M_LAT = 111_320;
const M_LON = 56_800;

type Quad = { type: "Feature"; properties: object; geometry: { type: "Polygon"; coordinates: number[][][] } };

/** Sergels torg's fountain is one model with its obelisk, and the tram grazes its rim, so it stays. */
const FOUNTAIN = [18.0652, 59.33258] as const;
const FOUNTAIN_M = 45;

/** What's always clear: the outdoor stations. */
let alwaysClear: Quad[] = [];

/** Keeps houses off the tracks along the metro's platforms. */
export function clearStations(map: MapboxMap, tracks: [number, number][][]): void {
  alwaysClear = quadsAlong(tracks, 3);
  clearTrack(map, null);
}

/** Leaves out the houses and trees standing on a stretch of track; null puts them back. */
export function clearTrack(map: MapboxMap, stretches: [number, number][][] | null, meters = 0): void {
  const features = [...alwaysClear, ...quadsAlong(stretches ?? [], meters)];
  const source = map.getSource(CLEARED_LAYER) as { setData(data: unknown): void } | undefined;
  source?.setData(features.length ? { type: "FeatureCollection", features } : NOTHING);
}

function quadsAlong(stretches: [number, number][][], meters: number): Quad[] {
  return stretches.flatMap((path) => path.slice(1).flatMap((b, i) => {
    const a = path[i]!;
    const [east, north] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
    const length = Math.hypot(east, north);
    if (length < 0.5 || [a, b].some(([lon, lat]) => Math.hypot((lon - FOUNTAIN[0]) * M_LON, (lat - FOUNTAIN[1]) * M_LAT) < FOUNTAIN_M)) return [];
    const [x, y] = [((north / length) * meters) / 2 / M_LON, ((-east / length) * meters) / 2 / M_LAT];
    const corners = [[a[0] + x, a[1] + y], [b[0] + x, b[1] + y], [b[0] - x, b[1] - y], [a[0] - x, a[1] - y]];
    return [{ type: "Feature" as const, properties: {}, geometry: { type: "Polygon" as const, coordinates: [[...corners, corners[0]!]] } }];
  }));
}
