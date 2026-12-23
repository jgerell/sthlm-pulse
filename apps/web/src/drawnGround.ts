/**
 * The ground up close in the aerial theme: photos taken from above turn into blurs
 * beside a vehicle, with treetops lying flat and shadows that don't match the houses.
 * On a ride the map's own streets, parks and water are drawn instead, in the colors
 * of the photos and at their real width. They lie under the photos, which fade away.
 */
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, Map as MapLibreMap } from "maplibre-gl";

const PREFIX = "drawn-";
/** The base map's own data. */
const SOURCE = "protomaps";

const COLORS = {
  paving: "#b8b3a7",
  square: "#c6c1b5",
  yard: "#b0ab9e",
  gardens: "#a8ab8d",
  grass: "#93a372",
  wood: "#758b5d",
  sand: "#cfc4a2",
  ballast: "#978e83",
  water: "#5f7f8d",
  sidewalk: "#cbc7bc",
  street: "#83827f",
  path: "#d0c9b8",
} as const;

/** Meters wide between the sidewalks, a little more than real for vehicles 1.4 times their size. */
const STREETS: [kinds: string[], meters: number][] = [
  [["motorway", "trunk", "primary"], 13],
  [["motorway_link", "trunk_link", "primary_link", "secondary", "tertiary"], 11],
  [["residential", "unclassified", "secondary_link", "tertiary_link", "busway"], 8.5],
  [["living_street", "pedestrian", "road"], 7],
  [["service"], 5],
];
const PATHS = ["footway", "path", "cycleway", "steps", "bridleway", "track"];
const SIDEWALK_M = 2.6;
/** Pixels per meter at zoom 0, at Stockholm's latitude. */
const PIXELS = 512 / (40_075_016 * Math.cos((59.33 * Math.PI) / 180));

const detail: ExpressionSpecification = ["get", "kind_detail"];
const isKind = (kinds: string[]): ExpressionSpecification => ["in", ["get", "kind"], ["literal", kinds]];
const isDetail = (kinds: string[]): ExpressionSpecification => ["in", detail, ["literal", kinds]];
/** Tunnels aren't seen, and the bridges stand in 3D. */
const onGround: ExpressionSpecification = ["all", ["!=", ["get", "is_tunnel"], true], ["!=", ["get", "is_bridge"], true]];

/**
 * A width in meters, whatever the zoom. The same for the whole layer: if it depended on
 * the feature, MapLibre would round the zoom up and make streets nearly twice as wide.
 */
function meters(width: number): ExpressionSpecification {
  const at = (zoom: number) => width * PIXELS * 2 ** zoom;
  return ["interpolate", ["exponential", 2], ["zoom"], 10, at(10), 22, at(22)];
}

function layers(): LayerSpecification[] {
  const area = (id: string, layer: string, color: string, filter: ExpressionSpecification): LayerSpecification => ({
    id: PREFIX + id,
    type: "fill",
    source: SOURCE,
    "source-layer": layer,
    filter: ["all", ["==", ["geometry-type"], "Polygon"], filter] as FilterSpecification,
    paint: { "fill-color": color },
  });
  const line = (id: string, color: string, width: number, filter: ExpressionSpecification): LayerSpecification => ({
    id: PREFIX + id,
    type: "line",
    source: SOURCE,
    "source-layer": "roads",
    filter: ["all", onGround, filter] as FilterSpecification,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": meters(width) },
  });
  return [
    { id: `${PREFIX}paving`, type: "background", paint: { "background-color": COLORS.paving } },
    area("yards", "landuse", COLORS.yard, isKind(["industrial", "railway", "commercial", "aerodrome", "military"])),
    area("gardens", "landuse", COLORS.gardens, isKind(["residential"])),
    area("grass", "landuse", COLORS.grass, isKind([
      "park", "grass", "meadow", "garden", "recreation_ground", "village_green", "allotments", "golf_course", "grassland",
      "heath", "scrub", "cemetery", "pitch", "playground", "nature_reserve", "national_park", "farmland", "zoo",
    ])),
    area("wood", "landuse", COLORS.wood, isKind(["wood", "forest"])),
    area("sand", "landuse", COLORS.sand, isKind(["beach", "sand"])),
    area("squares", "landuse", COLORS.square, isKind(["pedestrian", "platform"])),
    area("water", "water", COLORS.water, ["literal", true]),
    line("ballast", COLORS.ballast, 6, ["all", isKind(["rail"]), ["!=", detail, "tram"]]),
    line("paths", COLORS.path, 2.6, isDetail(PATHS)),
    ...STREETS.filter(([kinds]) => !kinds.includes("service"))
      .map(([kinds, width]) => line(`sidewalks-${kinds[0]}`, COLORS.sidewalk, width + 2 * SIDEWALK_M, isDetail(kinds))),
    ...STREETS.map(([kinds, width]) => line(`streets-${kinds[0]}`, COLORS.street, width, isDetail(kinds))),
  ];
}

/** Puts the drawn ground in below a layer. */
export function drawGround(map: MapLibreMap, beforeId: string): void {
  removeDrawnGround(map);
  for (const layer of layers()) map.addLayer(layer, beforeId);
}

export function removeDrawnGround(map: MapLibreMap): void {
  for (const { id } of layers()) if (map.getLayer(id)) map.removeLayer(id);
}
