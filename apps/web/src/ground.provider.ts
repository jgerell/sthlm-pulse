// Hands Mapbox, which asks from workers of its own, the leveled ground from ground.worker.ts.
import { askGround } from "./groundChannel";
import { GROUND_ZOOM, toImage } from "./leveling";

interface Request { url: string }

export default class GroundTiles {
  /** Describes the tiles. The source's address is ground:// and the channel to ask. */
  async load({ request }: { request: Request }) {
    return { tiles: [`${request.url}/{z}/{x}/{y}`], maxzoom: GROUND_ZOOM, attribution: "Höjder: Lantmäteriet via Mapterhorn" };
  }

  async loadTile({ z, x, y }: { z: number; x: number; y: number }, { request }: { request: Request }) {
    return { data: await toImage(await askGround(request.url.split("/")[2]!, z, x, y)) };
  }
}
