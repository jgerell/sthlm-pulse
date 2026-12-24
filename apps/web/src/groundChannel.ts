// Mapbox's own workers ask ground.worker.ts for the leveled ground through this, over a
// channel whose name is in the address of the tiles they are to load.
import type { ChannelReply, ChannelRequest } from "./leveling";

const waiting = new Map<string, { resolve: (heights: Float32Array) => void; reject: (error: Error) => void }>();
/** Several workers share the channel. */
const own = Math.random().toString(36).slice(2);
let channel: BroadcastChannel | null = null;
let requests = 0;

function open(name: string): BroadcastChannel {
  const opened = new BroadcastChannel(name);
  opened.onmessage = ({ data }: MessageEvent<ChannelRequest | ChannelReply>) => {
    if ("z" in data) return;
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.heights) request?.resolve(data.heights);
    else request?.reject(new Error(data.error));
  };
  return opened;
}

/** The heights of a tile of ground in meters, row by row from its northwest corner. */
export function askGround(name: string, z: number, x: number, y: number): Promise<Float32Array> {
  channel ??= open(name);
  const id = `${own}-${requests++}`;
  const heights = new Promise<Float32Array>((resolve, reject) => waiting.set(id, { resolve, reject }));
  channel.postMessage({ id, z, x, y } satisfies ChannelRequest);
  return heights;
}
