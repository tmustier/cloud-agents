/**
 * Registry of native curated UI views rendered directly in the conversation (`ui` tool).
 * Every view uses `application/vnd.cloud-agents.<kind>+json` in R2, shares `LiveAnswers`
 * for pick-to-composer replies, and supports in-place updates via a stable `id`.
 */

import { MAP_PHOTOS_DEFAULT } from "./agent-rules.ts";
import { MAP_VIEW_TYPE } from "./map-view.ts";
import { DESKTOP_VIEW_TYPE, FILE_VIEW_TYPE } from "./work-views.ts";
import { SIGN_IN_VIEW_TYPE } from "./sign-in-view.ts";

export const UI_VIEW_KINDS = ["map", "desktop", "file"] as const;

export type UiViewKind = (typeof UI_VIEW_KINDS)[number];

/** Every kind in a conversation: also what the platform shows by itself. */
export type ShownViewKind = UiViewKind | "sign-in";

/** What the MIME types of all native views start with. */
export const UI_VIEW_TYPES = "application/vnd.cloud-agents.";

const KIND_SET: ReadonlySet<string> = new Set(UI_VIEW_KINDS);

export const isUiViewKind = (value: string): value is UiViewKind => KIND_SET.has(value);

/** MIME type stored in R2 for a native view kind. */
export function uiViewType(kind: ShownViewKind): string {
  switch (kind) {
    case "map":
      return MAP_VIEW_TYPE;
    case "desktop":
      return DESKTOP_VIEW_TYPE;
    case "file":
      return FILE_VIEW_TYPE;
    case "sign-in":
      return SIGN_IN_VIEW_TYPE;
  }
}

/** Returns the native view kind for an R2 content-type, or undefined when not a native view. */
export function uiViewKind(contentType: string): ShownViewKind | undefined {
  const match = /^application\/vnd\.cloud-agents\.([a-z0-9-]+)\+json(?:$|;)/i.exec(
    contentType.trim(),
  );
  const kind = match?.[1]?.toLowerCase();
  return kind === "sign-in" || (kind !== undefined && isUiViewKind(kind)) ? kind : undefined;
}

export const isUiView = (contentType: string): boolean => uiViewKind(contentType) !== undefined;

/** Normalizes a view id or title into a safe slug used for filenames and in-place updates. */
export function normalizeViewId(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 48);
  return clean === "" ? fallback : clean;
}

/** Short catalog line included in every agent prompt so agents know what views exist without schema bloat. */
export function uiMenuText(): string {
  return [
    "Showing something to use: call the `ui` tool for native mobile-first views — omit `data` first to read a kind's schema and guidelines, then pass `data` to render (reuse `id` to update an earlier view in place). Available kinds:",
    "- `map`: places, restaurants, hotels, routes, and day-by-day itineraries (interactive tiles, pins, photos by default, filters, Google Maps links, full-screen mobile sheet, pick-to-reply).",
    "- `desktop`: your screen as it is now, which your owner can watch live in the conversation or open to use, such as to sign in for you.",
    "- `file`: a file of your workspace, or what changed in it, readable in the conversation.",
    "For bespoke one-off interactive pages outside these kinds (such as a calculator, diagram, or walkthrough), write a single HTML file and send it with `send_file`. For plain decisions, use `ask_owner`.",
  ].join("\n");
}

const MAP_GUIDE = `# UI view: map

Renders a native interactive map + swipeable photo place cards (or chronological itinerary) right in the conversation, with a full-screen mobile sheet, pin-to-card sync, tag filters, day tabs, dashed routes, Google Maps links, and pick-to-reply chips.

Call \`ui({ kind: "map", id: "<optional-slug>", data: { ... } })\`. Reuse the same \`id\` (e.g. \`"sydney-dinner"\`) when revising a shortlist or itinerary so the older map collapses to "Updated below".

## Payload (\`data\`)
- \`title\` (string, required): short heading (fits on one line on mobile).
- \`subtitle\` (string, optional): brief one-line context.
- \`mode\` ("places" | "itinerary", optional): inferred as \`"itinerary"\` when \`days\` or \`place.day\` is set.
- \`route\` (boolean, optional): connect stops in order (defaults to true in itinerary mode, false in places mode).
- \`pickPrompt\` (string, optional): short verb for the Pick button and reply chip, e.g. \`"Book"\` or \`"Shortlist"\`.
- \`anchor\` (optional): \`{ name, lat, lng, note? }\` shown as a home pin (e.g. hotel).
- \`days\` (optional): \`[{ id?, label, summary? }]\` for itinerary day tabs.
- \`places\` (required, 1–60 items):
  - \`name\` (required), \`lat\` (required), \`lng\` (required)
  - \`id\` (optional), \`category\` (\`food\`|\`drink\`|\`coffee\`|\`stay\`|\`sight\`|\`shop\`|\`activity\`|\`transit\`|\`other\`)
  - \`area\`, \`address\` (include address or area so Google Maps opens the real venue card), \`googleMapsUrl\` (optional direct Google Maps link)
  - \`rating\` (e.g. \`"4.9★"\`), \`price\` (short, e.g. \`"$$$"\` or \`"£206"\`), \`hours\`, \`distance\` (short, e.g. \`"5 min walk"\`)
  - \`status\` (live cue, e.g. \`"Live 21:30 on SevenRooms"\`), \`statusTone\` (\`"positive"\`|\`"warning"\`|\`"neutral"\`)
  - \`note\` (concise reason to go or what to order; shown in the place detail screen), \`tags\` (up to 8 filter pills)
  - \`url\` (website), \`bookingUrl\` (direct booking link), \`phone\`
  - \`photoUrl\` / \`photoUrls\` (https:// image URLs — mirrored into R2 automatically), \`photo\` / \`photos\` (sandbox image paths, existing R2 fileIds, or \`{ url | path | fileId, caption? }\`, up to 6 per place)
  - Itinerary fields: \`day\`, \`order\`, \`time\`, \`duration\`, \`travel\` (from previous stop), \`booked\` (boolean)

## Pictures and links
- ${MAP_PHOTOS_DEFAULT}
- Any \`photoUrl\` is fetched and mirrored into R2 automatically; unreachable URLs are skipped with a note rather than failing the map.
- When a place has no explicit photo yet, the platform automatically looks for a photo via \`GOOGLE_PLACES_API_KEY\` (when configured in Settings → Secrets) and falls back to the venue's \`url\` / \`bookingUrl\` preview image (\`og:image\`). Passing explicit \`photoUrl\` values is still the surest way to get great photos for every card.
- Include \`address\` (or \`area\`) on every place so the Maps button opens the real Google Maps venue page.

## Minimal example
\`\`\`json
{
  "kind": "map",
  "id": "sydney-dinner",
  "data": {
    "title": "Dinner tonight",
    "pickPrompt": "Book",
    "anchor": { "name": "Circular Quay Station", "lat": -33.8612, "lng": 151.2108 },
    "places": [
      {
        "name": "O'denbar UMAMI",
        "lat": -33.8707,
        "lng": 151.2254,
        "category": "food",
        "area": "Potts Point",
        "address": "119 Macleay St, Potts Point NSW 2011",
        "rating": "4.9★",
        "price": "$$",
        "distance": "2 min walk",
        "status": "Happy hour 9–10pm",
        "statusTone": "positive",
        "note": "Cozy dashi oden counter two doors up.",
        "tags": ["Walkable", "Japanese"],
        "photoUrl": "https://example.com/odenbar.jpg",
        "url": "https://odenbarumami.com.au/"
      }
    ]
  }
}
\`\`\``;

const DESKTOP_GUIDE = `# UI view: desktop

Shows your sandbox's screen in the conversation as it is at the time of the call. Your owner can press the picture to watch it live there, or open the desktop to use it.

Call \`ui({ kind: "desktop", data: { note: "…" } })\`, with the page or program already in view.

## Payload (\`data\`)
- \`note\` (string, optional): what to look at or do there, in a sentence, such as "Sign in to the archive here, then tell me.".

An agent on a runner has no such desktop.`;

const FILE_GUIDE = `# UI view: file

Shows a text file of your workspace in the conversation, as it is at the time of the call: the first lines, with the rest a press away.

Call \`ui({ kind: "file", data: { path: "src/app.ts" } })\`.

## Payload (\`data\`)
- \`path\` (string, required): from your working directory, or absolute.
- \`changes\` (boolean, optional): show what you changed in it instead of what it says: in a repository, since your work began; elsewhere, a new file whole. Not on a runner.
- \`lines\` (string, optional): only these lines, such as "40-80".
- \`note\` (string, optional): why it is worth looking at, in a sentence.

A picture, a recording or a page goes with \`send_file\`, which also sends a file to download.`;

/** Returns the on-demand schema and mobile design guide for a registered UI view kind. */
export function uiGuide(kind: UiViewKind): string {
  switch (kind) {
    case "map":
      return MAP_GUIDE;
    case "desktop":
      return DESKTOP_GUIDE;
    case "file":
      return FILE_GUIDE;
  }
}

export type UiViewRow =
  | {
      readonly kind: "made";
      readonly files: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly contentType: string;
      }>;
    }
  | { readonly kind: "turn"; readonly rows: ReadonlyArray<UiViewRow> }
  | { readonly kind: string };

/** Maps each superseded native UI view file id to the latest file id for the same `(contentType, name)`. */
export function supersededUiViews(rows: ReadonlyArray<UiViewRow>): Map<string, string> {
  const groups = new Map<string, Array<string>>();
  const visit = (items: ReadonlyArray<UiViewRow>) => {
    for (const row of items) {
      if (row.kind === "made" && "files" in row) {
        for (const file of row.files) {
          if (uiViewKind(file.contentType) === undefined) {
            continue;
          }
          const key = `${file.contentType}\0${file.name}`;
          const list = groups.get(key) ?? [];
          list.push(file.id);
          groups.set(key, list);
        }
      } else if (row.kind === "turn" && "rows" in row) {
        visit(row.rows);
      }
    }
  };
  visit(rows);
  const superseded = new Map<string, string>();
  for (const ids of groups.values()) {
    const latest = ids.at(-1);
    if (latest === undefined || ids.length < 2) {
      continue;
    }
    for (const id of ids.slice(0, -1)) {
      superseded.set(id, latest);
    }
  }
  return superseded;
}
