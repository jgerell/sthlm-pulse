// deck.gl's view of the map, at the same depth as Mapbox's own. Over raised ground Mapbox keeps the
// height of the map's middle while it moves, and its zoom level is no longer that of the camera's
// distance. deck.gl works out the zoom anew but takes the nearest and farthest distance as they
// are, on Mapbox's scale: what lies on the ground then sinks into it, and tracks blink.
import { MapView } from "@deck.gl/core";
import type { Map as MapboxMap } from "mapbox-gl/esm";

type Options = Parameters<MapView["makeViewport"]>[0];

export function matchingView(map: MapboxMap): MapView {
  class MatchingView extends MapView {
    static override displayName = "MatchingView";

    override makeViewport(options: Options) {
      const { zoom, nearZ, farZ } = options.viewState ?? {};
      if (typeof zoom !== "number" || nearZ === undefined || farZ === undefined) return super.makeViewport(options);
      const scale = 2 ** (zoom - map.getZoom());
      return super.makeViewport({ ...options, viewState: { ...options.viewState, nearZ: nearZ * scale, farZ: farZ * scale } });
    }
  }
  // The id by which deck.gl knows the view that follows the map.
  return new MatchingView({ id: "mapbox" });
}
