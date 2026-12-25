// The camera follows the chosen vehicle.
import { LngLat } from "mapbox-gl/esm";
import { preload } from "../preload";
import { updateVehicleCard } from "./card";
import { onMap, selectedPosition } from "./selection";
import { map, state } from "./state";
import { touring } from "./tour";

/** Zoom used when starting to follow, unless the user is already closer. */
const FOLLOW_ZOOM = 14;
const FAR_M = 4000;

export function startFollowing(): void {
  const position = selectedPosition();
  if (!map || !position) return;
  state.following = true;
  // Zoom around the vehicle, not the mouse, so it stays centered.
  map.scrollZoom.enable({ around: "center" });
  const center = LngLat.convert(onMap(position));
  const zoom = Math.max(map.getZoom(), FOLLOW_ZOOM);
  // One may be passed by at once when going from one to the next.
  if (!touring) preload(center);
  // A long way is flown higher up: sliding along the ground would fetch all the tiles on the way.
  if (map.getCenter().distanceTo(center) > FAR_M) map.flyTo({ center, zoom, duration: 1600 });
  else map.easeTo({ center, zoom, duration: 800 });
  updateVehicleCard();
}

export function stopFollowing(): void {
  if (!state.following) return;
  state.following = false;
  map?.scrollZoom.enable();
  updateVehicleCard();
}

/** Called every frame: keeps the followed vehicle in the middle of the map. */
export function followSelected(): void {
  if (!state.following || !map) return;
  const position = selectedPosition();
  if (!position) return;
  // Let the initial fly-in and zoom gestures finish before taking over again.
  if (map.isEasing() || map.isZooming() || map.isRotating()) return;
  map.jumpTo({ center: onMap(position) });
}
