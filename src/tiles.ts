/**
 * Proxies map tiles for native interactive maps (`web/slippy-map.tsx`) from Esri basemaps so the page keeps
 * `img-src 'self'` and readers' devices never contact third-party tile servers directly.
 */

export type TileStyle = "light" | "dark";
export type TileRequest = { style: TileStyle; z: number; x: number; y: number };

// agent-default (not a user rule): 2026-12-27 — Esri street/dark canvas basemaps cover z 0..19 cleanly.
const MAX_ZOOM = 19;
// agent-default (not a user rule): 2026-12-27 — map tiles change rarely; cache for a week.
const TILE_CACHE = "private, max-age=604800, immutable";

/** Parses `/tiles/:style/:z/:x/:y` path parts; returns undefined when any coordinate is out of bounds. */
export function parseTileRequest(parts: ReadonlyArray<string>): TileRequest | undefined {
  if (parts.length !== 5 || parts[0] !== "tiles") {
    return undefined;
  }
  const style = parts[1];
  if (style !== "light" && style !== "dark") {
    return undefined;
  }
  const rawZ = parts[2];
  const rawX = parts[3];
  const rawY = parts[4];
  if (
    rawZ === undefined ||
    rawX === undefined ||
    rawY === undefined ||
    !/^\d{1,2}$/.test(rawZ) ||
    !/^\d{1,7}$/.test(rawX) ||
    !/^\d{1,7}$/.test(rawY)
  ) {
    return undefined;
  }
  const z = Number(rawZ);
  const x = Number(rawX);
  const y = Number(rawY);
  if (z < 0 || z > MAX_ZOOM) {
    return undefined;
  }
  const limit = 2 ** z;
  if (x < 0 || x >= limit || y < 0 || y >= limit) {
    return undefined;
  }
  return { style, z, x, y };
}

/** Canonical upstream Esri basemap tile URL for a validated tile coordinate (ArcGIS uses z/y/x). */
export function tileUpstreamUrl({ style, z, x, y }: TileRequest): string {
  const service = style === "dark" ? "Canvas/World_Dark_Gray_Base" : "World_Street_Map";
  return `https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/${z}/${y}/${x}`;
}

/** Fetches a map tile (using Cloudflare edge cache when present) and returns it with safe static image headers. */
export async function tileAnswer(
  tile: TileRequest,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  const upstream = tileUpstreamUrl(tile);
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const cacheKey = new Request(upstream, { method: "GET" });
  const cached = cache === undefined ? undefined : await cache.match(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const response = await fetch(upstream, {
    headers: { "user-agent": "cloud-agents/1.0" },
  });
  if (!response.ok) {
    return new Response("tile unavailable", {
      status: response.status === 404 ? 404 : 502,
      headers: { "cache-control": "no-store" },
    });
  }
  const contentType = response.headers.get("content-type")?.startsWith("image/")
    ? (response.headers.get("content-type") ?? "image/png")
    : "image/png";
  const answer = new Response(response.body, {
    headers: {
      "cache-control": TILE_CACHE,
      "content-type": contentType,
      "x-content-type-options": "nosniff",
    },
  });
  if (cache !== undefined) {
    const put = cache.put(cacheKey, answer.clone()).catch(() => {});
    if (ctx !== undefined) {
      ctx.waitUntil(put);
    }
  }
  return answer;
}
