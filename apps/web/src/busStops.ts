// A pole wherever buses stop, like SL's own: a gray post with a square sign at the
// top, dark with a light blue bus, a red band, and white below.
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import type { Network } from "./api";
import { surfaceAt } from "./bridges";
import { groundScale, groundVersion, heightAt } from "./ground";
import type { Mesh } from "./models";
import type { Light } from "./daylight";
import { block, Faces } from "./stations";
import { inTerminal } from "./tunnels";

export interface BusStop {
  /** The station it belongs to. */
  id: number;
  position: [number, number];
  /** The buses' way, in degrees from north. */
  heading: number;
}

export const BUS_STOPS_FROM_ZOOM = 15.6;
const M_LON = 56_800;
const M_LAT = 111_320;
/** The pole is about this far beside the lane, whose bridge it stands on. */
const TO_LANE_M = 3;

let stops: BusStop[] = [];

export function setBusStops({ busStops: flat }: Network): void {
  stops = [];
  for (let i = 0; i < flat.length; i += 4) {
    const position: [number, number] = [flat[i + 1]!, flat[i + 2]!];
    if (!inTerminal(position)) stops.push({ id: flat[i]!, position, heading: flat[i + 3]! });
  }
  shown.key = "";
}

const TOP_M = 3.1;
const HALF_M = 0.42;

/** The sign faces the traffic, along the street; x is ahead. */
function buildPole(): { post: Mesh; sign: Mesh } {
  const [post, sign] = [new Faces(), new Faces()];
  const place = (x: number, y: number, z: number): [number, number, number] => [x, y, z];
  const gray = [0.6, 0.62, 0.65] as const;
  block(post, place, [-0.05, 0.05], [-0.05, 0.05], [0, TOP_M - HALF_M * 2], gray);
  block(post, place, [-0.04, 0.04], [-HALF_M, HALF_M], [TOP_M - HALF_M * 2 - 0.08, TOP_M], gray);
  // The timetable's box.
  block(post, place, [-0.09, 0.09], [-0.2, 0.2], [1.05, 1.65], [0.86, 0.87, 0.88]);
  for (const side of [-1, 1]) {
    const [x, y, low] = [side * 0.05, HALF_M * side, TOP_M - HALF_M * 2];
    sign.picture([[x, -y, low], [x, y, low], [x, y, TOP_M], [x, -y, TOP_M]], 0, 1);
  }
  return { post: post.mesh(), sign: sign.mesh() };
}

function drawSign(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [256, 256];
  const context = canvas.getContext("2d")!;
  const box = (color: string, x: number, y: number, width: number, height: number, round = 0) => {
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(x, y, width, height, round);
    context.fill();
  };
  box("#f4f3f0", 0, 0, 256, 256);
  box("#45464a", 0, 0, 256, 142);
  box("#d9363e", 0, 142, 256, 40);
  box("#86cdec", 68, 11, 120, 120, 12);
  // The bus from the front.
  box("#26272b", 88, 26, 80, 82, 12);
  box("#86cdec", 97, 40, 62, 38, 4);
  box("#86cdec", 97, 90, 14, 8, 3);
  box("#86cdec", 145, 90, 14, 8, 3);
  box("#26272b", 94, 104, 16, 16, 3);
  box("#26272b", 146, 104, 16, 16, 3);
  return canvas;
}

let pole: { post: Mesh; sign: Mesh; picture: HTMLCanvasElement } | null = null;

type Standing = BusStop & { height: number };
/** Those around the view, kept until it has moved some way: heights take time to look up. */
const shown = { key: "", poles: [] as Standing[] };

function polesAround([lon, lat]: [number, number], reach: number): Standing[] {
  const cell = Math.max(100, 2 ** Math.ceil(Math.log2(reach)) / 2);
  const [column, row] = [Math.round((lon * M_LON) / cell), Math.round((lat * M_LAT) / cell)];
  const key = `${column}|${row}|${cell}|${groundVersion()}|${groundScale()}`;
  if (key !== shown.key) {
    const within = cell * 3;
    shown.key = key;
    shown.poles = stops
      .filter(({ position: [x, y] }) => Math.abs(x * M_LON - column * cell) < within && Math.abs(y * M_LAT - row * cell) < within)
      .map((stop) => {
        const way = (stop.heading * Math.PI) / 180;
        const [x, y] = stop.position;
        const lane: [number, number] = [x - (Math.cos(way) * TO_LANE_M) / M_LON, y + (Math.sin(way) * TO_LANE_M) / M_LAT];
        return { ...stop, height: Math.max(heightAt(stop.position), surfaceAt(lane, "bus")) };
      });
  }
  return shown.poles;
}

const POST_COLOR: Record<Light, [number, number, number]> = { dawn: [214, 206, 208], day: [255, 255, 255], dusk: [150, 142, 158], night: [120, 124, 138] };
const SIGN_COLOR: Record<Light, [number, number, number]> = { dawn: [236, 232, 234], day: [255, 255, 255], dusk: [214, 210, 220], night: [205, 208, 216] };

/** `size` is how many times their real size they're drawn. */
export function busStopLayers({ light, center, reach, size, pickable, place }: {
  light: Light; center: [number, number]; reach: number; size: number; pickable: boolean; place: object;
}) {
  pole ??= { ...buildPole(), picture: drawSign() };
  const { post, sign, picture } = pole;
  const data = polesAround(center, reach);
  return ([["post", post], ["sign", sign]] as const).map(([id, mesh]) => new SimpleMeshLayer<Standing>({
    id: `bus-stops-${id}`,
    ...place,
    data,
    mesh,
    ...(id === "sign" && { texture: picture }),
    pickable,
    parameters: { cullMode: "none" },
    getPosition: ({ position: [lon, lat], height }) => [lon, lat, height],
    getOrientation: ({ heading }) => [0, 90 - heading, 0],
    getScale: [size, size, size],
    getColor: (id === "post" ? POST_COLOR : SIGN_COLOR)[light],
    material: false,
    updateTriggers: { getColor: light, getScale: size },
  }));
}
