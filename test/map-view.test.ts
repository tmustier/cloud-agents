import { describe, expect, it, vi } from "vite-plus/test";
import {
  enrichPlaceWithGooglePlaces,
  extractPageImageUrls,
  fetchPagePreviewImage,
  fetchPublicImage,
  parsePublicHttpsUrl,
  sniffImageType,
} from "../src/map-media.ts";
import {
  distanceMeters,
  formatDistance,
  googleMapsHref,
  isMapView,
  MAP_VIEW_TYPE,
  mapAnswerText,
  onlyDay,
  parseMapView,
} from "../src/map-view.ts";
import {
  DEFAULT_TILE_ATTRIBUTION,
  parseTileRequest,
  tileAnswer,
  tileAttribution,
  tileUpstreamUrl,
} from "../src/tiles.ts";
import {
  isUiView,
  normalizeViewId,
  supersededUiViews,
  uiGuide,
  uiMenuText,
  uiViewKind,
  uiViewType,
} from "../src/ui-views.ts";
import type { UiViewRow } from "../src/ui-views.ts";
import { webRefusal } from "../src/web.ts";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (ch) => ch.charCodeAt(0),
);

const mapFile = (id: string, name: string) => ({
  id,
  name,
  contentType: MAP_VIEW_TYPE,
  size: 120,
});

const urlOfInput = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string" ? input : "url" in input ? input.url : input.href;

const fakeImageFetch: typeof fetch = async (input) => {
  const url = urlOfInput(input);
  if (url === "https://cdn.example.com/good.png") {
    return new Response(PNG, { headers: { "content-type": "image/png" } });
  }
  if (url === "https://cdn.example.com/redir") {
    return new Response(null, {
      status: 302,
      headers: { location: "https://127.0.0.1/internal.png" },
    });
  }
  if (url === "https://cdn.example.com/spoof") {
    return new Response("<svg onload=alert(1)></svg>", {
      headers: { "content-type": "image/png" },
    });
  }
  return new Response("not found", { status: 404 });
};

describe("unified UI registry", () => {
  it("maps registered view kinds to MIME types and exposes concise prompt and guide text", () => {
    expect(uiViewType("map")).toBe(MAP_VIEW_TYPE);
    expect(uiViewKind(MAP_VIEW_TYPE)).toBe("map");
    expect(uiViewKind(`${MAP_VIEW_TYPE}; charset=utf-8`)).toBe("map");
    expect(uiViewKind("application/vnd.cloud-agents.unknown+json")).toBeUndefined();
    expect(isUiView(MAP_VIEW_TYPE)).toBe(true);
    expect(isUiView("text/html")).toBe(false);
    expect(normalizeViewId("Sydney Dinner! Tonight", "map")).toBe("sydney-dinner-tonight");
    expect(normalizeViewId("   ", "map")).toBe("map");
    expect(uiMenuText()).toContain("`ui`");
    expect(uiMenuText()).toContain("`map`");
    expect(uiGuide("map")).toContain("photoUrl");
    expect(uiGuide("map")).toContain("GOOGLE_PLACES_API_KEY");
  });

  it("marks earlier snapshots of the same native view as superseded by the latest", () => {
    const rows: Array<UiViewRow> = [
      {
        kind: "made",
        files: [mapFile("v1", "sydney-dinner.map.json"), mapFile("other", "bondi.map.json")],
      },
      {
        kind: "turn",
        rows: [
          {
            kind: "made",
            files: [mapFile("v2", "sydney-dinner.map.json")],
          },
        ],
      },
      {
        kind: "made",
        files: [mapFile("v3", "sydney-dinner.map.json")],
      },
    ];
    const superseded = supersededUiViews(rows);
    expect(superseded.get("v1")).toBe("v3");
    expect(superseded.get("v2")).toBe("v3");
    expect(superseded.has("v3")).toBe(false);
    expect(superseded.has("other")).toBe(false);
  });
});

describe("map view schema", () => {
  it("recognizes its content type only", () => {
    expect(isMapView(MAP_VIEW_TYPE)).toBe(true);
    expect(isMapView(`${MAP_VIEW_TYPE}; charset=utf-8`)).toBe(true);
    expect(isMapView("application/json")).toBe(false);
    expect(isMapView("text/html")).toBe(false);
  });

  it("parses a places map, sanitizing links and deduping ids and tags", () => {
    const parsed = parseMapView({
      viewId: "sydney-dinner",
      title: "Sydney Dinner Tonight",
      subtitle: "Open now near Potts Point",
      anchor: {
        name: "Circular Quay Station",
        lat: -33.8612,
        lng: 151.2108,
        note: "Starting point",
      },
      places: [
        {
          name: "O'denbar UMAMI",
          lat: -33.8707,
          lng: 151.2254,
          category: "food",
          area: "Potts Point",
          address: "119 Macleay St, Potts Point",
          rating: "4.9★",
          price: "$$",
          distance: "2 min walk",
          status: "Happy hour 9–10pm",
          statusTone: "positive",
          tags: ["Walkable", "Japanese", "walkable"],
          url: "https://odenbarumami.com.au/",
          googleMapsUrl: "https://maps.google.com/?cid=12345",
          bookingUrl: "javascript:alert(1)",
          phone: "+61 2 9357 4555",
          photos: [{ fileId: "img-1", caption: "Oden in dashi" }, { fileId: "../bad" }],
        },
        {
          name: "O'denbar UMAMI",
          lat: -33.871,
          lng: 151.226,
          category: "unknown-kind",
          googleMapsUrl: "javascript:alert(1)",
          phone: "not-a-phone!",
        },
      ],
    });
    expect("spec" in parsed).toBe(true);
    if (!("spec" in parsed)) {
      return;
    }
    expect(parsed.spec.viewId).toBe("sydney-dinner");
    expect(parsed.spec.mode).toBe("places");
    expect(parsed.spec.route).toBe(false);
    expect(parsed.spec.anchor?.name).toBe("Circular Quay Station");
    const [first, second] = parsed.spec.places;
    expect(first?.id).toBe("o-denbar-umami");
    expect(second?.id).toBe("o-denbar-umami-2");
    expect(first?.tags).toEqual(["Walkable", "Japanese"]);
    expect(first?.url).toBe("https://odenbarumami.com.au/");
    expect(first?.googleMapsUrl).toBe("https://maps.google.com/?cid=12345");
    expect(first?.bookingUrl).toBeUndefined();
    expect(first?.phone).toBe("+61 2 9357 4555");
    expect(first?.photos).toEqual([{ fileId: "img-1", caption: "Oden in dashi" }]);
    expect(second?.category).toBe("other");
    expect(second?.googleMapsUrl).toBeUndefined();
    expect(second?.phone).toBeUndefined();
  });

  it("always links to Google Maps, preferring verified googleMapsUrl then name + address", () => {
    expect(
      googleMapsHref({
        name: "O'denbar UMAMI",
        lat: -33.8707,
        lng: 151.2254,
        address: "119 Macleay St, Potts Point",
        googleMapsUrl: "https://maps.google.com/?cid=999",
      }),
    ).toBe("https://maps.google.com/?cid=999");

    expect(
      googleMapsHref({
        name: "O'denbar UMAMI",
        lat: -33.8707,
        lng: 151.2254,
        address: "119 Macleay St, Potts Point",
        area: "Potts Point",
      }),
    ).toBe(
      "https://www.google.com/maps/search/?api=1&query=O'denbar%20UMAMI%2C%20119%20Macleay%20St%2C%20Potts%20Point",
    );

    expect(
      googleMapsHref({
        name: "Kiln",
        lat: -33.8782,
        lng: 151.2116,
        area: "Surry Hills",
      }),
    ).toBe("https://www.google.com/maps/search/?api=1&query=Kiln%2C%20Surry%20Hills");

    expect(
      googleMapsHref({
        name: "Hidden Spot",
        lat: -33.8782,
        lng: 151.2116,
      }),
    ).toBe("https://www.google.com/maps/search/?api=1&query=Hidden%20Spot%20-33.87820%2C151.21160");
  });

  it("computes and formats haversine distances cleanly", () => {
    const d = distanceMeters({ lat: -33.8698, lng: 151.2244 }, { lat: -33.8707, lng: 151.2254 });
    expect(d).toBeGreaterThan(100);
    expect(d).toBeLessThan(180);
    expect(formatDistance(136)).toBe("140 m");
    expect(formatDistance(1420)).toBe("1.4 km");
    expect(formatDistance(14_600)).toBe("15 km");
    expect(formatDistance(-5)).toBe("");
  });

  it("infers itinerary mode and route when days or place days are given", () => {
    const parsed = parseMapView({
      title: "Two Days in Sydney",
      days: [{ id: "mon", label: "Mon 28", summary: "Bondi to Surry Hills" }],
      places: [
        {
          name: "Bondi Icebergs",
          lat: -33.895,
          lng: 151.274,
          category: "sight",
          day: "mon",
          time: "09:00",
        },
        {
          name: "Kiln",
          lat: -33.878,
          lng: 151.211,
          category: "food",
          day: "Tue 29",
          time: "19:30",
          booked: true,
        },
      ],
    });
    expect("spec" in parsed).toBe(true);
    if (!("spec" in parsed)) {
      return;
    }
    expect(parsed.spec.mode).toBe("itinerary");
    expect(parsed.spec.route).toBe(true);
    expect(parsed.spec.days).toEqual([
      { id: "mon", label: "Mon 28", summary: "Bondi to Surry Hills" },
      { id: "Tue 29", label: "Tue 29" },
    ]);
    expect(parsed.spec.places[1]?.booked).toBe(true);
  });

  it("rejects missing titles, empty places, or out-of-range coordinates", () => {
    for (const bad of [
      null,
      {},
      { title: "No places", places: [] },
      { title: "Bad lat", places: [{ name: "X", lat: 95, lng: 0 }] },
      { title: "Bad lng", places: [{ name: "X", lat: 0, lng: -200 }] },
      {
        title: "Bad anchor",
        anchor: { name: "Home", lat: Number.NaN, lng: 0 },
        places: [{ name: "X", lat: 0, lng: 0 }],
      },
    ]) {
      expect("error" in parseMapView(bad)).toBe(true);
    }
  });

  it("formats single and multiple picks cleanly for the message box", () => {
    const parsed = parseMapView({
      title: "Sydney Dinner",
      pickPrompt: "Book",
      places: [
        { id: "a", name: "O'denbar UMAMI", lat: -33.87, lng: 151.22, area: "Potts Point" },
        { id: "b", name: "Kiln", lat: -33.88, lng: 151.21, area: "Surry Hills", time: "19:30" },
      ],
    });
    if (!("spec" in parsed)) {
      throw new Error("expected valid spec");
    }
    expect(mapAnswerText(parsed.spec, [])).toBe("");
    expect(mapAnswerText(parsed.spec, ["a"])).toBe("Book: O'denbar UMAMI (Potts Point)");
    expect(mapAnswerText(parsed.spec, ["a", "b"])).toBe(
      "Book (2 from Sydney Dinner):\n- O'denbar UMAMI (Potts Point)\n- Kiln (19:30 · Surry Hills)",
    );
  });
});

describe("map media mirroring and Google Places enrichment", () => {
  it("blocks non-https, loopback, private IP, and deployment URLs", () => {
    expect(parsePublicHttpsUrl("https://images.example.com/a.jpg")?.hostname).toBe(
      "images.example.com",
    );
    for (const bad of [
      "http://images.example.com/a.jpg",
      "https://localhost/a.jpg",
      "https://127.0.0.1/a.jpg",
      "https://10.0.0.5/a.jpg",
      "https://169.254.169.254/latest/meta-data",
      "https://192.168.1.1/a.jpg",
      "https://[::1]/a.jpg",
      "https://user:pass@images.example.com/a.jpg",
      "https://images.example.com:8443/a.jpg",
      "https://agents.example.com/files/secret",
    ]) {
      expect(parsePublicHttpsUrl(bad, ["agents.example.com"])).toBeUndefined();
    }
  });

  it("sniffs PNG, JPEG, GIF, and WebP magic bytes and rejects HTML/SVG", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      "image/jpeg",
    );
    expect(sniffImageType(new TextEncoder().encode("<html><body>nope</body></html>"))).toBe(
      undefined,
    );
  });

  it("mirrors valid https images, blocks unsafe redirects, and rejects spoofed MIME types", async () => {
    const ok = await fetchPublicImage("https://cdn.example.com/good.png", {
      fetchImpl: fakeImageFetch,
    });
    expect("bytes" in ok && ok.contentType === "image/png" && ok.name === "good.png").toBe(true);

    const redir = await fetchPublicImage("https://cdn.example.com/redir", {
      fetchImpl: fakeImageFetch,
    });
    expect("error" in redir && redir.error.includes("non-public")).toBe(true);

    const spoof = await fetchPublicImage("https://cdn.example.com/spoof", {
      fetchImpl: fakeImageFetch,
    });
    expect("error" in spoof && spoof.error.includes("not a png")).toBe(true);
  });

  it("enriches a place via Google Places API with canonical URL and mirrored photo", async () => {
    const seenKeys: Array<string | null> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = urlOfInput(input);
      const headers = new Headers(init?.headers);
      seenKeys.push(headers.get("x-goog-api-key"));
      if (url === "https://places.googleapis.com/v1/places:searchText") {
        return Response.json({
          places: [
            {
              id: "p1",
              googleMapsUri: "https://maps.google.com/?cid=777",
              photos: [{ name: "places/p1/photos/ph1" }],
            },
          ],
        });
      }
      if (url === "https://places.googleapis.com/v1/places/p1/photos/ph1/media?maxWidthPx=900") {
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await enrichPlaceWithGooglePlaces(
      {
        name: "O'denbar UMAMI",
        lat: -33.8707,
        lng: 151.2254,
        address: "119 Macleay St, Potts Point",
        wantPhoto: true,
      },
      "test-places-key",
      { fetchImpl: fakeFetch },
    );
    expect(result?.googleMapsUrl).toBe("https://maps.google.com/?cid=777");
    expect(result?.photo?.contentType).toBe("image/png");
    expect(seenKeys).toEqual(["test-places-key", "test-places-key"]);
  });

  it("sends the Places key only to Google's API, never where a photo redirects, and returns nothing of it", async () => {
    const key = "private-places-key";
    const sent: Array<{ url: string; key: string | null }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = urlOfInput(input);
      sent.push({ url, key: new Headers(init?.headers).get("x-goog-api-key") });
      if (url === "https://places.googleapis.com/v1/places:searchText") {
        return Response.json({
          places: [
            {
              googleMapsUri: "https://maps.google.com/?cid=1",
              photos: [{ name: "places/p1/photos/ph1" }],
            },
          ],
        });
      }
      if (url.startsWith("https://places.googleapis.com/v1/places/p1/photos/ph1/media")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://lh3.googleusercontent.com/photo" },
        });
      }
      if (url === "https://lh3.googleusercontent.com/photo") {
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };
    const result = await enrichPlaceWithGooglePlaces(
      { name: "Bar", lat: 0, lng: 0, wantPhoto: true },
      key,
      { fetchImpl: fakeFetch },
    );
    expect(result?.photo?.contentType).toBe("image/png");
    expect(sent.map(({ url }) => new URL(url).host)).toEqual([
      "places.googleapis.com",
      "places.googleapis.com",
      "lh3.googleusercontent.com",
    ]);
    expect(sent.map(({ key: sentKey }) => sentKey)).toEqual([key, key, null]);
    expect(sent.some(({ url }) => url.includes(key))).toBe(false);
    expect(
      JSON.stringify({ ...result, photo: { ...result?.photo, bytes: undefined } }),
    ).not.toContain(key);
  });

  it("extracts and mirrors OpenGraph/Twitter preview images from venue pages safely", async () => {
    const html = `<!doctype html><html><head>
      <meta name="twitter:image" content="/img/twitter.png">
      <meta property="og:image" content="https://cdn.example.com/hero.png?a=1&amp;b=2">
      <meta property="og:image:secure_url" content="https://127.0.0.1/blocked.png">
    </head><body>Hi</body></html>`;
    const urls = extractPageImageUrls(html, new URL("https://venue.example.com/rooms"));
    expect(urls).toEqual([
      "https://cdn.example.com/hero.png?a=1&b=2",
      "https://venue.example.com/img/twitter.png",
    ]);

    const fakeFetch: typeof fetch = async (input) => {
      const url = urlOfInput(input);
      if (url === "https://venue.example.com/rooms") {
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url === "https://cdn.example.com/hero.png?a=1&b=2") {
        return new Response("broken", { status: 404 });
      }
      if (url === "https://venue.example.com/img/twitter.png") {
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };

    const preview = await fetchPagePreviewImage("https://venue.example.com/rooms", {
      fetchImpl: fakeFetch,
    });
    expect(preview?.contentType).toBe("image/png");
    expect(preview?.name).toBe("twitter.png");
  });
});

describe("map tile proxy", () => {
  it("validates style and z/x/y bounds, defaults to OpenStreetMap, and expands configured HTTPS tile templates", () => {
    const config = {
      lightUrl: "https://tiles.example.com/light/{z}/{x}/{y}.png",
      darkUrl: "https://tiles.example.com/dark/{z}/{x}/{y}.png",
    };
    const light = parseTileRequest(["tiles", "light", "15", "30143", "19655"]);
    expect(light).toEqual({ style: "light", z: 15, x: 30_143, y: 19_655 });
    expect(light && tileUpstreamUrl(light)).toBe(
      "https://tile.openstreetmap.org/15/30143/19655.png",
    );
    expect(
      light && tileUpstreamUrl(light, { lightUrl: "http://insecure.example/{z}/{x}/{y}.png" }),
    ).toBeUndefined();
    expect(light && tileUpstreamUrl(light, config)).toBe(
      "https://tiles.example.com/light/15/30143/19655.png",
    );
    const dark = parseTileRequest(["tiles", "dark", "0", "0", "0"]);
    expect(dark && tileUpstreamUrl(dark, config)).toBe("https://tiles.example.com/dark/0/0/0.png");
    expect(tileAttribution()).toBe(DEFAULT_TILE_ATTRIBUTION);
    expect(tileAttribution(config)).toBe("");
    expect(tileAttribution({ ...config, attribution: "© Example Maps" })).toBe("© Example Maps");
    for (const bad of [
      ["tiles", "satellite", "1", "0", "0"],
      ["tiles", "light", "20", "0", "0"],
      ["tiles", "light", "1", "2", "0"],
      ["tiles", "light", "1", "0", "-1"],
      ["tiles", "light", "1", "0"],
    ]) {
      expect(parseTileRequest(bad)).toBeUndefined();
    }
  });

  it("allows GET /tiles/:style/:z/:x/:y through the page API boundary", () => {
    const okUrl = new URL("https://agents.example.com/tiles/light/15/30143/19655");
    expect(webRefusal(new Request(okUrl, { method: "GET" }), okUrl)).toBeUndefined();
    const badUrl = new URL("https://agents.example.com/tiles/evil/15/30143/19655");
    expect(webRefusal(new Request(badUrl, { method: "GET" }), badUrl)).toBe("not available here");
  });

  it("answers 502 when the tile server can't be reached, as when a proxy closes the socket", async () => {
    const tile = parseTileRequest(["tiles", "light", "3", "7", "4"]);
    expect(tile).toBeDefined();
    const fetch = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
    vi.stubGlobal("fetch", fetch);
    try {
      const answer = tile && (await tileAnswer(tile));
      expect(answer?.status).toBe(502);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

const placeOn = (id: string, day?: string) => ({
  id,
  name: id,
  lat: 0,
  lng: 0,
  category: "other" as const,
  ...(day !== undefined && { day }),
});

describe("onlyDay", () => {
  const today = { id: "today", label: "Today" };

  it("is the one day that holds every place, which is no choice beside All", () => {
    expect(onlyDay({ days: [today], places: [placeOn("a", "today"), placeOn("b", "today")] })).toBe(
      today,
    );
  });

  it("is none when a day leaves places out or there are several", () => {
    expect(
      onlyDay({ days: [today], places: [placeOn("a", "today"), placeOn("b")] }),
    ).toBeUndefined();
    expect(
      onlyDay({
        days: [today, { id: "tomorrow", label: "Tomorrow" }],
        places: [placeOn("a", "today")],
      }),
    ).toBeUndefined();
    expect(onlyDay({ places: [placeOn("a")] })).toBeUndefined();
  });
});
