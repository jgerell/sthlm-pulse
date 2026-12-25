import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { currentAlerts } from "./gtfs/alerts.js";
import { currentDelays } from "./gtfs/realtime.js";
import { ferriesFor } from "./ferries/ferries.js";
import { liveVehicles } from "./live/vehicles.js";
import { dailyStats } from "./schedule/stats.js";
import { stationDetails, tripDetails, tripsInWindow, type Network, type Shape } from "./schedule/network.js";
import { webApp } from "./web.js";

// Trip windows are capped so a single request can't ask for the whole day.
const MAX_WINDOW_S = 3 * 3600;

interface PreparedNetwork {
  network: Network;
  body: Buffer;
  etag: string;
}

/**
 * A shape in whole millionths of degrees and decimeters, each number the step from the
 * one before: a third of the size. The distances are close to what the points are apart, so
 * only what's more or less than that is sent. Unpacked by the web app's api.ts, which has to
 * count the same way.
 */
function packShape({ route, coords, dist }: Shape) {
  const points = steps(coords, 1e6, 2);
  return { route, coords: points, dist: steps(dist, 10, 1).map((step, i) => step - apart(points[i * 2]!, points[i * 2 + 1]!, i)) };
}

/** Decimeters from the point before, from the steps in millionths of a degree. */
const apart = (east: number, north: number, i: number): number => (i ? Math.round(Math.sqrt((east * 0.568) ** 2 + (north * 1.1132) ** 2)) : 0);

function steps(values: number[], scale: number, apart: number): number[] {
  const whole = values.map((v) => Math.round(v * scale));
  return whole.map((v, i) => v - (whole[i - apart] ?? 0));
}

/** Routes and shapes don't change during a day, so they're compressed once per network. */
function prepare(network: Network): PreparedNetwork {
  const body = gzipSync(JSON.stringify({
    serviceDate: network.serviceDate,
    routes: network.routes,
    shapes: network.shapes.map(packShape),
    stations: network.stations,
    busStops: steps(network.busStops.map((v, i) => (i % 4 === 1 || i % 4 === 2 ? v * 1e6 : v)), 1, 4),
    stats: dailyStats(network),
    activity: activityProfile(network),
  }));
  // Trip ids and shape indexes only make sense together with the network they
  // came from, so the browser must revalidate it (cheaply, via the ETag)
  // instead of reusing a copy from before a rebuild.
  const etag = `"${createHash("sha1").update(body).digest("hex").slice(0, 16)}"`;
  return { network, body, etag };
}

/**
 * Serves the API, and the built web app from `webDir` when there is one.
 * `getNetwork` is called per request, so the server picks up a new day's
 * network as soon as it has been built.
 */
export function startHttpServer(getNetwork: () => Network, port: number, webDir: string): void {
  let prepared = prepare(getNetwork());
  const web = webApp(webDir);

  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    if (prepared.network !== getNetwork()) prepared = prepare(getNetwork());
    const { network } = prepared;
    // Added to the host rather than resolved against it: "//" is a path here, not another host.
    const url = new URL(`http://localhost${req.url ?? "/"}`);

    if (url.pathname === "/api/network") {
      if (req.headers["if-none-match"] === prepared.etag) {
        res.writeHead(304, { ETag: prepared.etag }).end();
        return;
      }
      return sendGzippedJson(res, prepared.body, "no-cache", prepared.etag);
    }

    // Trip ids are only valid for one service date, so responses carry it and
    // the client reloads the network when it changes.
    const serviceDate = network.serviceDate;

    if (url.pathname === "/api/trips") {
      const from = Number(url.searchParams.get("from"));
      const to = Number(url.searchParams.get("to"));
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_S) {
        res.writeHead(400, { "Content-Type": "text/plain" }).end(
          `from and to must be seconds since midnight, at most ${MAX_WINDOW_S} s apart`,
        );
        return;
      }
      const trips = tripsInWindow(network, from, to);
      return sendGzippedJson(res, gzipSync(JSON.stringify({ serviceDate, trips })), "no-cache");
    }

    if (url.pathname === "/api/trip") {
      const details = tripDetails(network, Number(url.searchParams.get("id")));
      if (!details) {
        res.writeHead(404, { "Content-Type": "text/plain" }).end("No such trip");
        return;
      }
      return sendGzippedJson(res, gzipSync(JSON.stringify({ serviceDate, ...details })), "no-cache");
    }

    if (url.pathname === "/api/delays") {
      currentDelays(network).then(
        (rt) => {
          // Flat [trip, seconds late, ...]; null fields mean realtime is off.
          const latest = rt?.latest && network.trips[rt.latest.trip];
          const body = {
            serviceDate,
            updatedAt: rt?.updatedAt ?? null,
            delays: rt ? [...rt.delays].flat() : [],
            canceled: rt ? [...rt.canceled] : [],
            onTimeShare: rt?.onTimeShare ?? null,
            latest: latest
              ? { trip: rt!.latest!.trip, route: latest.route, headsign: latest.headsign, delay: rt!.latest!.delay }
              : null,
          };
          sendGzippedJson(res, gzipSync(JSON.stringify(body)), "no-cache");
        },
        (err) => {
          console.error(err);
          res.writeHead(500, { "Content-Type": "text/plain" }).end("Realtime unavailable");
        },
      );
      return;
    }

    if (url.pathname === "/api/alerts") {
      currentAlerts(network).then(
        (alerts) => sendGzippedJson(res, gzipSync(JSON.stringify({ serviceDate, alerts })), "no-cache"),
        (err) => {
          console.error(err);
          res.writeHead(500, { "Content-Type": "text/plain" }).end("Alerts unavailable");
        },
      );
      return;
    }

    if (url.pathname === "/api/ferries") {
      ferriesFor(serviceDate).then(
        (ferries) => sendGzippedJson(res, gzipSync(JSON.stringify({ serviceDate, ...ferries })), "no-cache"),
        (err) => {
          console.error(err);
          res.writeHead(500, { "Content-Type": "text/plain" }).end("Ferries unavailable");
        },
      );
      return;
    }

    // Not tied to the network: GPS positions, only used in live mode.
    if (url.pathname === "/api/live") {
      liveVehicles().then(
        (vehicles) => sendGzippedJson(res, gzipSync(JSON.stringify({ vehicles })), "no-cache"),
        (err) => {
          console.error(err);
          res.writeHead(500, { "Content-Type": "text/plain" }).end("Live vehicles unavailable");
        },
      );
      return;
    }

    if (url.pathname === "/api/station") {
      const details = stationDetails(network, Number(url.searchParams.get("id")));
      if (!details) {
        res.writeHead(404, { "Content-Type": "text/plain" }).end("No such station");
        return;
      }
      return sendGzippedJson(res, gzipSync(JSON.stringify({ serviceDate, ...details })), "no-cache");
    }

    if (web?.(req, res, url.pathname)) return;
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  };

  const server = createServer((req, res) => {
    try {
      answer(req, res);
    } catch (err) {
      // One odd request must never take the server down.
      const badUrl = err instanceof TypeError && "code" in err && err.code === "ERR_INVALID_URL";
      if (!badUrl) console.error(err);
      if (res.headersSent) res.destroy();
      else res.writeHead(badUrl ? 400 : 500, { "Content-Type": "text/plain" }).end(badUrl ? "Bad request" : "Server error");
    }
  });

  server.listen(port, () =>
    console.log(`${web ? "Site" : "API"} listening on http://localhost:${port}`),
  );
}

const ACTIVITY_BIN_S = 600;

/** Number of trips on the road in each 10-minute slot of the day (144 values). */
function activityProfile(network: Network): number[] {
  const bins = new Array<number>(86_400 / ACTIVITY_BIN_S).fill(0);
  for (const trip of network.trips) {
    const first = Math.max(0, Math.ceil(trip.start / ACTIVITY_BIN_S));
    const last = Math.min(bins.length - 1, Math.floor(trip.end / ACTIVITY_BIN_S));
    for (let i = first; i <= last; i++) bins[i]!++;
  }
  return bins;
}

function sendGzippedJson(
  res: ServerResponse,
  body: Buffer,
  cacheControl: string,
  etag?: string,
): void {
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Encoding": "gzip",
    "Cache-Control": cacheControl,
    ...(etag && { ETag: etag }),
  });
  res.end(body);
}
