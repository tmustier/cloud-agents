/**
 * Schema and validation for native interactive map / places / itinerary views (`ui({ kind: "map" })`).
 * Stored in R2 as `application/vnd.cloud-agents.map+json` and rendered natively in the web app (`web/map-view.tsx`).
 */

import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

export const MAP_VIEW_TYPE = "application/vnd.cloud-agents.map+json";

export const isMapView = (contentType: string): boolean =>
  /^application\/vnd\.cloud-agents\.map\+json(?:$|;)/i.test(contentType.trim());

export const MAP_CATEGORIES = [
  "food",
  "drink",
  "coffee",
  "stay",
  "sight",
  "shop",
  "activity",
  "transit",
  "other",
] as const;

export type MapCategory = (typeof MAP_CATEGORIES)[number];

export type MapStatusTone = "positive" | "warning" | "neutral";

export type MapAnchor = {
  name: string;
  lat: number;
  lng: number;
  note?: string;
};

export type MapDay = {
  id: string;
  label: string;
  summary?: string;
};

export type MapPhoto = {
  fileId: string;
  caption?: string;
};

export type MapPlace = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category: MapCategory;
  area?: string;
  address?: string;
  rating?: string;
  price?: string;
  hours?: string;
  status?: string;
  statusTone?: MapStatusTone;
  distance?: string;
  note?: string;
  tags?: Array<string>;
  url?: string;
  bookingUrl?: string;
  googleMapsUrl?: string;
  phone?: string;
  photos?: Array<MapPhoto>;
  day?: string;
  order?: number;
  time?: string;
  duration?: string;
  travel?: string;
  booked?: boolean;
};

export type MapViewSpec = {
  version: 1;
  viewId?: string;
  title: string;
  subtitle?: string;
  mode: "places" | "itinerary";
  anchor?: MapAnchor;
  days?: Array<MapDay>;
  places: Array<MapPlace>;
  route: boolean;
  pickPrompt?: string;
};

// agent-default (not a user rule): 2026-12-27 — keeps inline mobile maps fast and payloads bounded.
const MAX_PLACES = 60;
// agent-default (not a user rule): 2026-12-27
const MAX_DAYS = 21;
// agent-default (not a user rule): 2026-12-27
const MAX_TAGS = 8;
// agent-default (not a user rule): 2026-12-27
const MAX_PHOTOS = 6;
// agent-default (not a user rule): 2026-12-27
const MAX_SHORT = 160;
// agent-default (not a user rule): 2026-12-27
const MAX_NOTE = 600;

const CATEGORY_BY_NAME: ReadonlyMap<string, MapCategory> = new Map(
  MAP_CATEGORIES.map((category) => [category, category]),
);
const TONE_BY_NAME: ReadonlyMap<string, MapStatusTone> = new Map([
  ["positive", "positive"],
  ["warning", "warning"],
  ["neutral", "neutral"],
]);
const PHONE = /^[+\d][\d\s().-]{2,30}$/;
const FILE_ID = /^[\w-]{1,100}$/;

function cleanText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.replaceAll(/\s+/g, " ").trim();
  return trimmed === "" ? undefined : trimmed.slice(0, limit);
}

function safeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 2000) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function safePhone(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return PHONE.test(trimmed) ? trimmed : undefined;
}

function parseCoords(
  raw: JsonObject,
  label: string,
): { lat: number; lng: number } | { error: string } {
  const lat = raw["lat"];
  const lng = raw["lng"];
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { error: `${label}: lat must be a number between -90 and 90.` };
  }
  if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { error: `${label}: lng must be a number between -180 and 180.` };
  }
  return { lat, lng };
}

function slugify(name: string, used: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "")
      .slice(0, 40) || "place";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n++;
  }
  used.add(candidate);
  return candidate;
}

function parsePhotos(raw: unknown): Array<MapPhoto> | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const photos: Array<MapPhoto> = [];
  for (const item of raw) {
    if (photos.length >= MAX_PHOTOS) {
      break;
    }
    if (typeof item === "string" && FILE_ID.test(item.trim())) {
      photos.push({ fileId: item.trim() });
    } else if (isJsonObject(item) && typeof item["fileId"] === "string") {
      const fileId = item["fileId"].trim();
      if (FILE_ID.test(fileId)) {
        const caption = cleanText(item["caption"], MAX_SHORT);
        photos.push(caption === undefined ? { fileId } : { fileId, caption });
      }
    }
  }
  return photos.length === 0 ? undefined : photos;
}

function parseTags(raw: unknown): Array<string> | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const seen = new Set<string>();
  const tags: Array<string> = [];
  for (const item of raw) {
    if (tags.length >= MAX_TAGS) {
      break;
    }
    const text = cleanText(item, 40);
    if (text !== undefined && !seen.has(text.toLowerCase())) {
      seen.add(text.toLowerCase());
      tags.push(text);
    }
  }
  return tags.length === 0 ? undefined : tags;
}

/** Validates an untrusted map view payload and returns a normalized spec or an error message. */
export function parseMapView(raw: unknown): { spec: MapViewSpec } | { error: string } {
  if (!isJsonObject(raw)) {
    return { error: "Map view must be a JSON object." };
  }
  const title = cleanText(raw["title"], MAX_SHORT);
  if (title === undefined) {
    return { error: "title is required." };
  }
  if (!Array.isArray(raw["places"]) || raw["places"].length === 0) {
    return { error: "places must be a non-empty array." };
  }
  if (raw["places"].length > MAX_PLACES) {
    return { error: `places can hold at most ${MAX_PLACES} entries.` };
  }

  let anchor: MapAnchor | undefined;
  if (raw["anchor"] !== undefined) {
    if (!isJsonObject(raw["anchor"])) {
      return { error: "anchor must be an object with name, lat and lng." };
    }
    const anchorName = cleanText(raw["anchor"]["name"], MAX_SHORT);
    if (anchorName === undefined) {
      return { error: "anchor.name is required." };
    }
    const coords = parseCoords(raw["anchor"], "anchor");
    if ("error" in coords) {
      return coords;
    }
    const note = cleanText(raw["anchor"]["note"], MAX_SHORT);
    anchor = { name: anchorName, ...coords, ...(note !== undefined && { note }) };
  }

  const days: Array<MapDay> = [];
  const dayIds = new Set<string>();
  if (raw["days"] !== undefined) {
    if (!Array.isArray(raw["days"])) {
      return { error: "days must be an array." };
    }
    for (const [index, entry] of raw["days"].slice(0, MAX_DAYS).entries()) {
      if (!isJsonObject(entry)) {
        return { error: `days[${index}] must be an object.` };
      }
      const label = cleanText(entry["label"], MAX_SHORT);
      const id = cleanText(entry["id"], 60) ?? label;
      if (id === undefined || label === undefined) {
        return { error: `days[${index}] needs a label.` };
      }
      if (!dayIds.has(id)) {
        dayIds.add(id);
        const summary = cleanText(entry["summary"], MAX_SHORT);
        days.push({ id, label, ...(summary !== undefined && { summary }) });
      }
    }
  }

  const usedIds = new Set<string>();
  const places: Array<MapPlace> = [];
  let hasPlaceDay = false;
  for (const [index, entry] of raw["places"].entries()) {
    if (!isJsonObject(entry)) {
      return { error: `places[${index}] must be an object.` };
    }
    const name = cleanText(entry["name"], MAX_SHORT);
    if (name === undefined) {
      return { error: `places[${index}].name is required.` };
    }
    const coords = parseCoords(entry, `places[${index}] (${name})`);
    if ("error" in coords) {
      return coords;
    }
    const rawId = cleanText(entry["id"], 60);
    const id =
      rawId !== undefined && !usedIds.has(rawId)
        ? (usedIds.add(rawId), rawId)
        : slugify(name, usedIds);
    const rawCategory = cleanText(entry["category"], 20)?.toLowerCase();
    const category: MapCategory =
      (rawCategory === undefined ? undefined : CATEGORY_BY_NAME.get(rawCategory)) ?? "other";
    const rawTone = cleanText(entry["statusTone"], 20)?.toLowerCase();
    const statusTone: MapStatusTone | undefined =
      rawTone === undefined ? undefined : TONE_BY_NAME.get(rawTone);
    const day = cleanText(entry["day"], 60);
    if (day !== undefined) {
      hasPlaceDay = true;
      if (!dayIds.has(day) && days.length < MAX_DAYS) {
        dayIds.add(day);
        days.push({ id: day, label: day });
      }
    }
    const order =
      typeof entry["order"] === "number" && Number.isFinite(entry["order"])
        ? Math.max(0, Math.round(entry["order"]))
        : undefined;
    const area = cleanText(entry["area"], MAX_SHORT);
    const address = cleanText(entry["address"], MAX_SHORT);
    const rating = cleanText(entry["rating"], 60);
    const price = cleanText(entry["price"], 40);
    const hours = cleanText(entry["hours"], MAX_SHORT);
    const status = cleanText(entry["status"], MAX_SHORT);
    const distance = cleanText(entry["distance"], 60);
    const note = cleanText(entry["note"], MAX_NOTE);
    const tags = parseTags(entry["tags"]);
    const url = safeUrl(entry["url"]);
    const bookingUrl = safeUrl(entry["bookingUrl"]);
    const googleMapsUrl = safeUrl(entry["googleMapsUrl"]);
    const phone = safePhone(entry["phone"]);
    const photos = parsePhotos(entry["photos"]);
    const time = cleanText(entry["time"], 40);
    const duration = cleanText(entry["duration"], 40);
    const travel = cleanText(entry["travel"], MAX_SHORT);
    const booked = entry["booked"] === true ? true : undefined;

    places.push({
      id,
      name,
      ...coords,
      category,
      ...(area !== undefined && { area }),
      ...(address !== undefined && { address }),
      ...(rating !== undefined && { rating }),
      ...(price !== undefined && { price }),
      ...(hours !== undefined && { hours }),
      ...(status !== undefined && { status }),
      ...(statusTone !== undefined && { statusTone }),
      ...(distance !== undefined && { distance }),
      ...(note !== undefined && { note }),
      ...(tags !== undefined && { tags }),
      ...(url !== undefined && { url }),
      ...(bookingUrl !== undefined && { bookingUrl }),
      ...(googleMapsUrl !== undefined && { googleMapsUrl }),
      ...(phone !== undefined && { phone }),
      ...(photos !== undefined && { photos }),
      ...(day !== undefined && { day }),
      ...(order !== undefined && { order }),
      ...(time !== undefined && { time }),
      ...(duration !== undefined && { duration }),
      ...(travel !== undefined && { travel }),
      ...(booked !== undefined && { booked }),
    });
  }

  const rawMode = raw["mode"];
  const mode: "places" | "itinerary" =
    rawMode === "itinerary" || rawMode === "places"
      ? rawMode
      : days.length > 0 || hasPlaceDay
        ? "itinerary"
        : "places";
  const route = typeof raw["route"] === "boolean" ? raw["route"] : mode === "itinerary";
  const subtitle = cleanText(raw["subtitle"], MAX_SHORT);
  const pickPrompt = cleanText(raw["pickPrompt"], 60);
  const viewId = cleanText(raw["viewId"], 60);

  return {
    spec: {
      version: 1,
      ...(viewId !== undefined && { viewId }),
      title,
      ...(subtitle !== undefined && { subtitle }),
      mode,
      ...(anchor !== undefined && { anchor }),
      ...(days.length > 0 && { days }),
      places,
      route,
      ...(pickPrompt !== undefined && { pickPrompt }),
    },
  };
}

/** Returns the canonical Google Maps URL for a place, preferring its verified `googleMapsUrl` when present. */
export function googleMapsHref(
  place: Pick<MapPlace, "name" | "lat" | "lng" | "address" | "area" | "googleMapsUrl">,
): string {
  if (place.googleMapsUrl !== undefined) {
    return place.googleMapsUrl;
  }
  const where = place.address ?? place.area;
  const query =
    where !== undefined
      ? `${place.name}, ${where}`
      : `${place.name} ${place.lat.toFixed(5)},${place.lng.toFixed(5)}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** Great-circle distance in meters between two WGS84 coordinates. */
export function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * sinLng * sinLng;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/** Human-friendly distance label from meters (e.g. "180 m", "1.4 km"). */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) {
    return "";
  }
  if (meters < 1000) {
    return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  }
  if (meters < 10_000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${Math.round(meters / 1000)} km`;
}

/** Formats the reader's picked places from a map view as plain text for the message box. */
export function mapAnswerText(spec: MapViewSpec, pickedIds: ReadonlyArray<string>): string {
  const byId = new Map(spec.places.map((place) => [place.id, place]));
  const picked = pickedIds.flatMap((id) => {
    const place = byId.get(id);
    return place === undefined ? [] : [place];
  });
  if (picked.length === 0) {
    return "";
  }
  const verb =
    spec.pickPrompt ?? (spec.mode === "itinerary" ? "Selected from itinerary" : "Picked");
  if (picked.length === 1) {
    const [only] = picked;
    if (only === undefined) {
      return "";
    }
    const where = [only.day, only.time, only.area].filter(Boolean).join(" · ");
    return `${verb}: ${only.name}${where === "" ? "" : ` (${where})`}`;
  }
  const lines = picked.map((place) => {
    const where = [place.day, place.time, place.area].filter(Boolean).join(" · ");
    return `- ${place.name}${where === "" ? "" : ` (${where})`}`;
  });
  return `${verb} (${picked.length} from ${spec.title}):\n${lines.join("\n")}`;
}
