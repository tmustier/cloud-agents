/**
 * Worker-internal `caches.default` helper for auth-gated immutable media responses.
 * Keys use synthetic non-routable URLs scoped by authenticated owner and resource identity;
 * callers must run authentication and authorization before consulting the cache.
 */

// agent-default (not a user rule): 2027-01-01 — internal Cloudflare edge cache TTL for immutable auth-gated media.
const EDGE_CACHE_CONTROL = "public, max-age=604800, immutable";
// agent-default (not a user rule): 2027-01-01 — cap Worker-internal edge cache entries at 10 MiB.
export const MAX_EDGE_CACHE_BYTES = 10 * 1024 * 1024;

export function entryImageCacheKey(
  owner: string,
  agentId: string,
  entryId: number,
  index: number,
  variant: "full" | "thumb" | "strip" = "full",
): string {
  const suffix = variant === "full" ? "" : `/${variant}`;
  return `https://cache.internal/v1/entry-image/${encodeURIComponent(owner)}/${encodeURIComponent(agentId)}/${entryId}/${index}${suffix}`;
}

export function fileCacheKey(
  owner: string,
  fileId: string,
  variant: "full" | "still" | "thumb" | "strip",
): string {
  return `https://cache.internal/v1/file/${encodeURIComponent(owner)}/${encodeURIComponent(fileId)}/${variant}`;
}

function edgeCache(): Cache | undefined {
  return typeof caches === "undefined" ? undefined : caches.default;
}

function clientResponse(cached: Response): Response {
  const headers = new Headers(cached.headers);
  headers.set("cache-control", "no-store");
  return new Response(cached.body, {
    status: cached.status,
    statusText: cached.statusText,
    headers,
  });
}

function cacheableHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  headers.delete("set-cookie");
  headers.set("cache-control", EDGE_CACHE_CONTROL);
  return headers;
}

function declaredBytes(headers: Headers): number | undefined {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw.trim())) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

async function readBounded(
  body: ReadableStream<unknown>,
  limit: number,
): Promise<Uint8Array | undefined> {
  const reader = body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!ArrayBuffer.isView(value)) {
        await reader.cancel();
        return undefined;
      }
      const chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.byteLength;
      if (total > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

async function storeInCache(
  cache: Cache,
  key: Request,
  cloned: Response,
  knownSize: number | undefined,
): Promise<void> {
  const size = knownSize ?? declaredBytes(cloned.headers);
  if (size !== undefined) {
    if (size > MAX_EDGE_CACHE_BYTES) {
      await cloned.body?.cancel();
      return;
    }
    const headers = cacheableHeaders(cloned.headers);
    if (!headers.has("content-length")) {
      headers.set("content-length", String(size));
    }
    await cache.put(
      key,
      new Response(cloned.body, {
        status: cloned.status,
        statusText: cloned.statusText,
        headers,
      }),
    );
    return;
  }
  if (cloned.body === null) {
    return;
  }
  const bytes = await readBounded(cloned.body, MAX_EDGE_CACHE_BYTES);
  if (bytes === undefined) {
    return;
  }
  const headers = cacheableHeaders(cloned.headers);
  headers.set("content-length", String(bytes.byteLength));
  await cache.put(
    key,
    new Response(bytes, {
      status: cloned.status,
      statusText: cloned.statusText,
      headers,
    }),
  );
}

/**
 * Serves an already-authorized immutable media response through Cloudflare's edge cache when available.
 * Pass `cacheUrl === undefined` to bypass the cache (for example on Range requests, `?as=page`, or oversized files).
 */
export async function cachedMedia(
  cacheUrl: string | undefined,
  load: () => Promise<{ response: Response; size?: number }>,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  const cache = cacheUrl === undefined ? undefined : edgeCache();
  const key =
    cache === undefined || cacheUrl === undefined
      ? undefined
      : new Request(cacheUrl, { method: "GET" });
  if (cache !== undefined && key !== undefined) {
    const cached = await cache.match(key).catch(() => undefined);
    if (cached !== undefined) {
      return clientResponse(cached);
    }
  }
  const { response, size } = await load();
  if (
    cache !== undefined &&
    key !== undefined &&
    response.status === 200 &&
    (size === undefined || size <= MAX_EDGE_CACHE_BYTES)
  ) {
    const declared = declaredBytes(response.headers);
    if (declared === undefined || declared <= MAX_EDGE_CACHE_BYTES) {
      const cloned = response.clone();
      const put = storeInCache(cache, key, cloned, size).catch(() => {});
      if (ctx !== undefined) {
        ctx.waitUntil(put);
      }
    }
  }
  return response;
}
