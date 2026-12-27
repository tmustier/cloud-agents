/**
 * Safe public image mirroring and optional Google Places enrichment for native map views.
 * Runs in stateless `Egress` so `GOOGLE_PLACES_API_KEY` stays in `Control` and never enters `Agent` or sandboxes.
 */

import { isJsonObject } from "./parse.ts";

export type MirroredImage = {
  bytes: Uint8Array;
  contentType: string;
  name: string;
};

export type PlaceEnrichQuery = {
  name: string;
  lat: number;
  lng: number;
  address?: string;
  area?: string;
  wantPhoto: boolean;
};

export type PlaceEnrichResult = {
  googleMapsUrl?: string;
  photo?: MirroredImage;
};

// agent-default (not a user rule): 2026-12-27 — bounds remote photo fetches so map renders stay fast and small.
const FETCH_TIMEOUT_MS = 8000;
// agent-default (not a user rule): 2026-12-27 — matches mobile photo cards without bloating R2.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// agent-default (not a user rule): 2026-12-27 — caps redirect chains while validating every hop.
const MAX_REDIRECTS = 3;
// agent-default (not a user rule): 2026-12-27 — 900px is crisp at 2x on mobile cards without huge downloads.
const PLACES_PHOTO_MAX_WIDTH = 900;
// agent-default (not a user rule): 2026-12-27 — biases Google Places matching around the agent's coordinates.
const PLACES_BIAS_RADIUS_M = 1500;

const ALLOWED_IMAGE_TYPES = new Map<string, string>([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
]);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (match === null) {
    return false;
  }
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => n < 0 || n > 255)) {
    return true;
  }
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    !host.includes(".")
  ) {
    return true;
  }
  // IPv6 literal (URL.hostname keeps brackets around IPv6 addresses).
  if (host.startsWith("[") || host.includes(":")) {
    return true;
  }
  // Numeric / octal / hex IPv4 shorthand.
  if (/^(?:0x[\da-f]+|\d+)$/i.test(host)) {
    return true;
  }
  return isPrivateIpv4(host);
}

/** Validates that `raw` is a public `https:` URL safe to fetch from the Worker. */
export function parsePublicHttpsUrl(
  raw: string,
  blockedHosts: ReadonlyArray<string | undefined> = [],
): URL | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 2000) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") {
    return undefined;
  }
  if (url.port !== "" && url.port !== "443") {
    return undefined;
  }
  const normalized = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateHost(normalized)) {
    return undefined;
  }
  for (const blocked of blockedHosts) {
    if (blocked && normalized === blocked.trim().toLowerCase().replace(/\.+$/, "")) {
      return undefined;
    }
  }
  return url;
}

/** Inspects leading magic bytes to verify an image buffer is PNG, JPEG, WebP, or GIF. */
export function sniffImageType(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength < 12) {
    return undefined;
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

async function readBoundedBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array | undefined> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > limit) {
      await response.body?.cancel();
      return undefined;
    }
  }
  if (response.body === null) {
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) {
        break;
      }
      const chunk: unknown = step.value;
      if (!ArrayBuffer.isView(chunk)) {
        continue;
      }
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      total += bytes.byteLength;
      if (total > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(bytes);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function imageFilename(url: URL, contentType: string): string {
  const ext = ALLOWED_IMAGE_TYPES.get(contentType) ?? "jpg";
  const last = url.pathname.split("/").pop() ?? "";
  const stem = last
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 40);
  return `${stem || "photo"}.${ext}`;
}

export type FetchImageOptions = {
  blockedHosts?: ReadonlyArray<string | undefined>;
  hostAllowed?: (host: string) => boolean;
  headers?: HeadersInit;
  fetchImpl?: typeof fetch;
};

/** Fetches a public `https:` image with redirect validation, size cap, and magic-byte verification. */
export async function fetchPublicImage(
  rawUrl: string,
  options: FetchImageOptions = {},
): Promise<MirroredImage | { error: string }> {
  const blocked = options.blockedHosts ?? [];
  const doFetch = options.fetchImpl ?? fetch;
  let current = parsePublicHttpsUrl(rawUrl, blocked);
  if (current === undefined) {
    return { error: "not a public https image URL" };
  }
  if (options.hostAllowed !== undefined && !options.hostAllowed(current.hostname)) {
    return { error: `host ${current.hostname} is not allowed` };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      const headers = new Headers(hop === 0 ? options.headers : undefined);
      if (!headers.has("user-agent")) {
        headers.set("user-agent", "cloud-agents/1.0");
      }
      if (!headers.has("accept")) {
        headers.set("accept", "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1");
      }
      response = await doFetch(current.href, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return { error: "fetch timed out or failed" };
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (location === null || hop === MAX_REDIRECTS) {
        return { error: "too many redirects" };
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch {
        return { error: "invalid redirect URL" };
      }
      const checked = parsePublicHttpsUrl(nextUrl.href, blocked);
      if (checked === undefined) {
        return { error: "redirected to a non-public URL" };
      }
      if (options.hostAllowed !== undefined && !options.hostAllowed(checked.hostname)) {
        return { error: `redirected host ${checked.hostname} is not allowed` };
      }
      current = checked;
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel();
      return { error: `HTTP ${response.status}` };
    }

    const bytes = await readBoundedBytes(response, MAX_IMAGE_BYTES);
    if (bytes === undefined) {
      return { error: `image exceeds ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB` };
    }
    const sniffed = sniffImageType(bytes);
    if (sniffed === undefined) {
      return { error: "response is not a png, jpeg, webp or gif image" };
    }
    return {
      bytes,
      contentType: sniffed,
      name: imageFilename(current, sniffed),
    };
  }
  return { error: "too many redirects" };
}

/**
 * Looks up a place via Google Places API (New) to retrieve its canonical Google Maps URL
 * and (when requested) a mirrored venue photo.
 */
export async function enrichPlaceWithGooglePlaces(
  query: PlaceEnrichQuery,
  apiKey: string,
  options: { fetchImpl?: typeof fetch; blockedHosts?: ReadonlyArray<string | undefined> } = {},
): Promise<PlaceEnrichResult | undefined> {
  const doFetch = options.fetchImpl ?? fetch;
  const textQuery = [query.name, query.address ?? query.area].filter(Boolean).join(", ");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await doFetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
        "x-goog-fieldmask": "places.id,places.googleMapsUri,places.photos",
      },
      body: JSON.stringify({
        textQuery,
        locationBias: {
          circle: {
            center: { latitude: query.lat, longitude: query.lng },
            radius: PLACES_BIAS_RADIUS_M,
          },
        },
        maxResultCount: 1,
      }),
      signal: controller.signal,
    });
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return undefined;
  }
  if (!isJsonObject(body) || !Array.isArray(body["places"])) {
    return undefined;
  }
  const first = body["places"][0];
  if (!isJsonObject(first)) {
    return undefined;
  }
  const uri = typeof first["googleMapsUri"] === "string" ? first["googleMapsUri"] : undefined;
  const googleMapsUrl =
    uri !== undefined && parsePublicHttpsUrl(uri) !== undefined ? uri : undefined;

  let photo: MirroredImage | undefined;
  if (query.wantPhoto && Array.isArray(first["photos"])) {
    const photoItem = first["photos"][0];
    const photoName =
      isJsonObject(photoItem) && typeof photoItem["name"] === "string"
        ? photoItem["name"].trim()
        : undefined;
    if (photoName !== undefined && /^places\/[\w-]+\/photos\/[\w-]+$/.test(photoName)) {
      const mediaUrl = `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=${PLACES_PHOTO_MAX_WIDTH}`;
      const fetched = await fetchPublicImage(mediaUrl, {
        fetchImpl: doFetch,
        blockedHosts: options.blockedHosts,
        headers: { "x-goog-api-key": apiKey },
      });
      if (!("error" in fetched)) {
        photo = fetched;
      }
    }
  }

  if (googleMapsUrl === undefined && photo === undefined) {
    return undefined;
  }
  return {
    ...(googleMapsUrl !== undefined && { googleMapsUrl }),
    ...(photo !== undefined && { photo }),
  };
}
