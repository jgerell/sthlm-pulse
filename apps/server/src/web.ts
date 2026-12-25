import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".bin": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".bin", ".pbf"]);

/** The houses come in many small files that seldom change: a day-old one is shown while a new one is fetched. */
function cacheFor(urlPath: string): string {
  if (urlPath.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (urlPath.startsWith("/houses/")) return "public, max-age=86400, stale-while-revalidate=2592000";
  return "no-cache";
}

interface WebFile {
  type: string;
  body: Buffer;
  gzipped: Buffer | null;
  cacheControl: string;
  etag: string;
}

/**
 * Serves the built web app (`vite build` output) from memory. Files under
 * `assets/` have content hashes in their names, so they can be cached for good;
 * the houses for a day, and everything else is revalidated with its ETag. Returns null when there is no build, as in
 * development, where Vite serves the app.
 */
export function webApp(dir: string): ((req: IncomingMessage, res: ServerResponse) => boolean) | null {
  if (!existsSync(join(dir, "index.html"))) return null;

  const files = new Map<string, WebFile>();
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      const ext = extname(name);
      const body = readFileSync(path);
      const urlPath = "/" + relative(dir, path).split(sep).join("/");
      files.set(urlPath, {
        type: TYPES[ext] ?? "application/octet-stream",
        body,
        gzipped: COMPRESSIBLE.has(ext) ? gzipSync(body) : null,
        cacheControl: cacheFor(urlPath),
        etag: `"${createHash("sha1").update(body).digest("base64url")}"`,
      });
    }
  };
  walk(dir);

  return (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const file = files.get(pathname === "/" ? "/index.html" : pathname);
    if (!file) return false;
    const headers = { "Cache-Control": file.cacheControl, ETag: file.etag, Vary: "Accept-Encoding" };
    // A proxy may have marked it as weak.
    if (String(req.headers["if-none-match"] ?? "").includes(file.etag)) {
      res.writeHead(304, headers).end();
      return true;
    }
    const gzip = file.gzipped && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
    const body = gzip ? file.gzipped! : file.body;
    res.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": body.length,
      ...headers,
      ...(gzip && { "Content-Encoding": "gzip" }),
    });
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  };
}
