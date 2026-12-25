// Everything deck.gl draws on the map, from the ground up, and how often.
import { TripsLayer } from "@deck.gl/geo-layers";
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { Map as MapboxMap } from "mapbox-gl/esm";
import type { Mode } from "../api";
import { bridgeLayers, onDeck, type PathPoint } from "../bridges";
import { HOUSES_LAYER } from "../city";
import type { FerryTrip } from "../ferries";
import { groundLift, groundScale } from "../ground";
import { liveTime, type LiveTrack } from "../live";
import { color, MODES, THEMES } from "../palette";
import { quayLayers } from "../quays";
import { rockLayers } from "../rocks";
import { upcomingTrips } from "../stationCard";
import { treeLayers, TREES_FROM_ZOOM } from "../trees";
import { type AnimatedTrip, positionAt } from "../trips";
import { busStopPoles, carLayers, metroStations, modelsInView, modelSize, portalLayers, tunnelLayers } from "./carModels";
import { trailLength } from "./clock";
import { LIVE_STYLE, liveShown, liveVersion, only, realtime, shownLines, type Trail, trails } from "./data";
import { film } from "./film";
import { BRIDGES_FROM_ZOOM, ROCKS_FROM_ZOOM, TUNNEL_TOP } from "./light";
import { LATE_S } from "./notes";
import { nearBox, nearLabels, nearLines, nearRails, nearStations } from "./near";
import { isNearRide, nearbyCars, ride } from "./ride";
import { selectedPosition } from "./selection";
import { type Dot, type Line, map, state } from "./state";
import { NEAR_LINES_ZOOM, type StationDot, stationDots, visibleStations } from "./stationDots";
import { visibleWarnings, type WarningDot, warningIcon } from "./warnings";

// Nor written, or the houses would no longer hide the vehicles behind them.
const NO_DEPTH = { depthCompare: "always", depthWriteEnabled: false, cullMode: "none" } as const;
const NO_LINES: Line[] = [];
/** Mapbox may leave the back of things undrawn. */
export const BOTH_SIDES = { cullMode: "none" } as const;

/**
 * Size multipliers by zoom level. Lines thin out when zoomed out so the
 * network doesn't turn into a blob, and dots grow when zoomed in so single
 * vehicles are easy to follow. Applied as layer-wide scales, so no per-vehicle
 * attributes need recomputing when zooming.
 */
function zoomScales(zoom: number): { line: number; dot: number } {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  return {
    line: clamp(2 ** ((zoom - 12) * 0.6), 0.35, 1.8),
    dot: clamp(2 ** ((zoom - 12) * 0.55), 0.65, 3),
  };
}

export function buildLayers(dots: Dot[], ferries: FerryTrip[], zoom: number) {
  const scale = zoomScales(zoom);
  // The film camera is close to the ground, where vehicles need more presence.
  if (film?.running) scale.dot *= 1.6;
  const live = ride ? liveShown().filter((t) => !isNearRide(t.position)) : liveShown();
  const models = ride ? null : modelsInView(dots, ferries, live, zoom);
  const cars = models?.cars ?? nearbyCars();
  if (ride) ride.cars = cars;
  /** A vehicle's dot shrinks away as its model grows. */
  const dotSize = (vehicle: object) => (models?.vehicles.has(vehicle) ? 1 - models.size : 1);
  if (ride) {
    // The nearest ones are 3D cars instead.
    dots = dots.filter((d) => !isNearRide(d.position));
    ferries = ferries.filter((f) => !isNearRide(positionAt(f, state.simTime)));
  }
  // Their list stays the same from frame to frame, so deck.gl has to be told.
  const ferrySizes = ferries.map(dotSize).join();
  const theme = state.theme;
  const settings = THEMES[theme];
  // beforeId is read by MapboxOverlay in interleaved mode but isn't in the
  // layer prop types, so it's passed through a spread.
  const under = { slot: "middle", extensions: groundLift };
  // On a ride, lines and trails lie on the ground: under the buildings, and drawn
  // before the cars that run on them.
  const ground = ride ? { ...under, beforeId: HOUSES_LAYER } : under;
  const lines = shownLines();
  const near = zoom >= NEAR_LINES_ZOOM - 0.5 ? nearBox(zoom) : null;
  const selected = state.selected ? state.trips.get(state.selected.id) : undefined;
  const ringPosition = ride ? null : selectedPosition();
  const ringColor: [number, number, number] = theme === "light" ? [28, 31, 38] : [255, 255, 255];
  const { stations, labels } = visibleStations(zoom);
  const warnings = visibleWarnings(zoom);
  const station = state.station ? stationDots[state.station.id] : undefined;
  // Vehicles about to depart from the clicked station.
  const bound = state.station?.details
    ? new Set(upcomingTrips(state.station.details, state.simTime, realtime))
    : null;
  const boundDots = bound ? dots.filter((d) => bound.has(d.id)) : [];
  const metro = ride?.below ? null : metroStations(zoom);
  return [
    ...rockLayers(state.light, zoom - ROCKS_FROM_ZOOM, near, HOUSES_LAYER),
    ...treeLayers(map!, state.light, zoom >= TREES_FROM_ZOOM && !ride?.below, HOUSES_LAYER),
    ...quayLayers(state.light, zoom >= BRIDGES_FROM_ZOOM, HOUSES_LAYER),
    ...bridgeLayers(state.light, zoom >= BRIDGES_FROM_ZOOM, HOUSES_LAYER),
    ...(metro?.under ?? []),
    // Under SL's lines, which share some of the same tracks.
    new PathLayer<PathPoint[]>({
      id: "rail-lines",
      ...ground,
      // Too coarse for the film's close-ups.
      data: state.showRegional && state.otherLines.regional && !film?.running ? (near ? nearRails(state.railLines, near) : state.railLines) : [],
      getPath: (d) => d,
      // Fainter than SL's own lines, which are the subject.
      getColor: [...color(theme, "regional"), 110],
      getWidth: 1.4,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    // Both are kept, as loading one takes longer than a picture.
    ...(["farPath", "path"] as const).map((which) => new PathLayer<Line>({
      id: which === "path" ? "lines" : "lines-far",
      ...ground,
      // Close up only those around: all of the region's bends are 700 000 triangles.
      data: which === "farPath" ? lines : near ? nearLines(lines, near) : NO_LINES,
      visible: (which === "path") === (zoom >= NEAR_LINES_ZOOM),
      getPath: (d) => d[which],
      getColor: (d) => [...color(theme, d.colorKey), MODES[d.mode].lineAlpha],
      getWidth: (d) => MODES[d.mode].lineWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: [theme, lines.length] },
    })),
    // The clicked vehicle's whole route, so you can see where it's heading.
    new PathLayer<AnimatedTrip>({
      id: "selected-route",
      ...ground,
      data: selected ? only(selected) : [],
      getPath: (d) => d.path,
      getColor: (d) => [...color(theme, d.colorKey), 210],
      getWidth: 3,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 2,
      jointRounded: true,
      capRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme, getPath: selected?.path },
    }),
    new TripsLayer<Trail>({
      id: "trails",
      ...ground,
      data: trails(),
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: (d) => [
        ...color(theme, d.colorKey),
        Math.min(255, MODES[d.mode].trailAlpha * settings.trailAlphaScale),
      ],
      getWidth: (d) => MODES[d.mode].trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      currentTime: state.simTime,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new ScatterplotLayer<StationDot>({
      id: "stations",
      ...under,
      data: near ? nearStations(stations, near) : stations,
      getPosition: (d) => d.position,
      getRadius: (d) => (d.major ? 3.4 : 2.4),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 2,
      getFillColor: settings.stationFill,
      stroked: true,
      getLineColor: settings.stationRing,
      getLineWidth: (d) => (d.major ? 1.5 : 1),
      lineWidthUnits: "pixels",
      lineWidthMinPixels: 1,
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getFillColor: theme, getLineColor: theme },
    }),
    new TextLayer<StationDot>({
      id: "station-labels",
      ...under,
      data: near ? nearLabels(labels, near) : labels,
      getPosition: (d) => d.position,
      getText: (d) => d.name,
      getSize: (d) => (d.major ? 12 : 10.5),
      getColor: settings.labelColor,
      // Clear of the marker, which grows with the zoom.
      getPixelOffset: [0, -(10 + 3.4 * scale.dot)],
      fontFamily: "Barlow, system-ui, sans-serif",
      fontWeight: 500,
      characterSet: "auto",
      fontSettings: { sdf: true, fontSize: 64, buffer: 14, radius: 20 },
      outlineWidth: 4,
      outlineColor: settings.stationFill,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme, getPixelOffset: scale.dot },
    }),
    new PathLayer<[number, number][]>({
      id: "ferry-routes",
      ...ground,
      data: state.showFerries && state.otherLines.ferries ? state.ferryRoutes : [],
      getPath: (d) => d,
      getColor: [...color(theme, "roadFerry"), MODES.ferry.lineAlpha + 40],
      getWidth: MODES.ferry.lineWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 0.5,
      capRounded: true,
      jointRounded: true,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new TripsLayer<FerryTrip>({
      id: "ferry-trails",
      ...ground,
      data: ferries,
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: [...color(theme, "roadFerry"), Math.min(255, MODES.ferry.trailAlpha * settings.trailAlphaScale)],
      getWidth: MODES.ferry.trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      currentTime: state.simTime,
      parameters: NO_DEPTH,
      updateTriggers: { getColor: theme },
    }),
    new ScatterplotLayer<FerryTrip>({
      id: "ferry-dots",
      ...under,
      billboard: true,
      data: ferries,
      getPosition: (d) => positionAt(d, state.simTime) ?? [0, 0],
      getFillColor: color(theme, "roadFerry"),
      getRadius: (d) => MODES.ferry.dotRadius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      stroked: true,
      getLineColor: settings.dotRing,
      getLineWidth: (d) => 1.5 * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getPosition: state.simTime, getFillColor: theme, getRadius: ferrySizes, getLineWidth: ferrySizes },
    }),
    new ScatterplotLayer<Dot>({
      id: "dots",
      ...under,
      data: dots,
      getPosition: (d) => onDeck(d.position, d.mode) as [number, number],
      getFillColor: (d) => color(theme, d.colorKey),
      getRadius: (d) => MODES[d.mode].dotRadius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      // Round however much the map is tilted, unlike the stations, which lie flat.
      billboard: true,
      stroked: true,
      getLineColor: (d) => (d.mode === "bus" ? settings.busRing : settings.dotRing),
      getLineWidth: (d) => MODES[d.mode].ringWidth * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
    }),
    new TripsLayer<LiveTrack>({
      id: "live-trails",
      ...ground,
      data: live,
      getPath: (d) => d.path,
      getTimestamps: (d) => d.timestamps,
      getColor: (d) => [
        ...color(theme, LIVE_STYLE[d.vehicle.kind].colorKey),
        Math.min(255, MODES.rail.trailAlpha * settings.trailAlphaScale),
      ],
      getWidth: (d) => LIVE_STYLE[d.vehicle.kind].trailWidth,
      widthUnits: "pixels",
      widthScale: scale.line,
      widthMinPixels: 1,
      capRounded: true,
      jointRounded: true,
      fadeTrail: true,
      trailLength: trailLength(),
      // GPS vehicles run on their own clock, a little behind real time (see live.ts).
      currentTime: liveTime(),
      // Paths grow with every new fix, so deck.gl re-reads them when fixes arrive.
      updateTriggers: { getPath: liveVersion, getTimestamps: liveVersion, getColor: theme },
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<LiveTrack>({
      id: "live-dots",
      ...under,
      billboard: true,
      data: live,
      getPosition: (d) => (d.vehicle.kind === "train" ? onDeck(d.position, "regional") : d.position) as [number, number],
      getFillColor: (d) => color(theme, LIVE_STYLE[d.vehicle.kind].colorKey),
      getRadius: (d) => LIVE_STYLE[d.vehicle.kind].radius * dotSize(d),
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      stroked: true,
      getLineColor: settings.dotRing,
      getLineWidth: (d) => 1.5 * dotSize(d),
      lineWidthUnits: "pixels",
      lineWidthScale: Math.min(1, scale.dot),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getPosition: state.simTime, getFillColor: theme },
    }),
    // On a ride drawn before the buildings, otherwise after them and the lines; either
    // way the buildings hide what's behind them.
    ...tunnelLayers(),
    ...(metro?.over ?? []),
    ...busStopPoles(zoom),
    ...portalLayers(),
    ...carLayers(cars, ride?.below ? { beforeId: TUNNEL_TOP } : ride ? { slot: "middle", beforeId: HOUSES_LAYER } : { slot: "middle" }),
    // Above the vehicles, so a disruption is never hidden under traffic.
    new IconLayer<WarningDot>({
      id: "warnings",
      ...under,
      data: warnings,
      getPosition: (d) => d.position,
      getIcon: (d) => warningIcon(theme, d.acute, d.stations.length),
      getSize: (d) => (d.stations.length > 1 ? 20 : d.acute ? 15 : 12),
      sizeUnits: "pixels",
      // A badge at the station's lower right; the name is above it.
      getPixelOffset: (d) => (d.stations.length > 1 ? [0, 0] : [5 + 3.4 * scale.dot, 3 + 3.4 * scale.dot]),
      // createImageBitmap can't decode SVG, so load the icons as plain images.
      loadOptions: { image: { type: "image" } },
      onIconError: (err) => console.error("Warning icon failed to load", err),
      pickable: true,
      parameters: NO_DEPTH,
      updateTriggers: { getIcon: theme, getPixelOffset: scale.dot },
    }),
    new ScatterplotLayer<Dot>({
      id: "late-rings",
      ...under,
      billboard: true,
      data: state.showLate ? dots.filter((d) => (state.delays.get(d.id) ?? 0) > LATE_S) : [],
      getPosition: (d) => d.position,
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 6,
      getFillColor: [settings.warning[0], settings.warning[1], settings.warning[2], 50],
      stroked: true,
      getLineColor: settings.warning,
      lineWidthUnits: "pixels",
      getLineWidth: 1.8,
      parameters: NO_DEPTH,
      updateTriggers: { getFillColor: theme, getLineColor: theme },
    }),
    new ScatterplotLayer<{ position: PathPoint; mode: Mode }>({
      id: "selected-ring",
      ...under,
      billboard: true,
      data: ringPosition ? [{ position: ringPosition, mode: selected?.mode ?? "rail" }] : [],
      getPosition: (d) => onDeck(d.position, selected ? d.mode : "regional") as [number, number],
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 7,
      filled: false,
      stroked: true,
      getLineColor: ringColor,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<StationDot>({
      id: "selected-station",
      ...under,
      data: station ? [station] : [],
      getPosition: (d) => d.position,
      getRadius: 8,
      radiusUnits: "pixels",
      filled: false,
      stroked: true,
      getLineColor: ringColor,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      parameters: NO_DEPTH,
    }),
    new ScatterplotLayer<Dot>({
      id: "station-bound",
      ...under,
      billboard: true,
      data: boundDots,
      getPosition: (d) => d.position,
      getRadius: (d) => MODES[d.mode].dotRadius * 2,
      radiusUnits: "pixels",
      radiusScale: scale.dot,
      radiusMinPixels: 6,
      filled: false,
      stroked: true,
      getLineColor: [...ringColor, 170],
      lineWidthUnits: "pixels",
      getLineWidth: 1.5,
      parameters: NO_DEPTH,
    }),
  ];
}

/** Milliseconds between pictures while nothing on the map moves enough to need every one. */
export function restBetween(map: MapboxMap): number {
  if (map.isMoving() || ride || film?.running || state.following || state.scrubbing) return 0;
  // The ground rises, or the models grow out of their dots.
  if ((groundScale() !== 0 && groundScale() !== 1) || (modelSize !== 0 && modelSize !== 1)) return 0;
  if (state.paused && !state.live) return 95;
  // From this far a vehicle takes several pictures to move a pixel.
  return state.speed <= 1 && map.getZoom() < 14 ? 30 : 0;
}
