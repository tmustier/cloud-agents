import { describe, expect, it } from "vite-plus/test";
import { isMapView, MAP_VIEW_TYPE, mapAnswerText, parseMapView } from "../src/map-view.ts";
import { parseTileRequest, tileUpstreamUrl } from "../src/tiles.ts";
import { webRefusal } from "../src/web.ts";

describe("map view schema", () => {
  it("recognizes its content type only", () => {
    expect(isMapView(MAP_VIEW_TYPE)).toBe(true);
    expect(isMapView(`${MAP_VIEW_TYPE}; charset=utf-8`)).toBe(true);
    expect(isMapView("application/json")).toBe(false);
    expect(isMapView("text/html")).toBe(false);
  });

  it("parses a places map, sanitizing links and deduping ids and tags", () => {
    const parsed = parseMapView({
      title: "Sydney Dinner Tonight",
      subtitle: "Open now near Potts Point",
      anchor: { name: "Spicers Potts Point", lat: -33.8698, lng: 151.2244, note: "Your hotel" },
      places: [
        {
          name: "O'denbar UMAMI",
          lat: -33.8707,
          lng: 151.2254,
          category: "food",
          area: "Potts Point",
          rating: "4.9★",
          price: "$$",
          distance: "2 min walk",
          status: "Happy hour 9–10pm",
          statusTone: "positive",
          tags: ["Walkable", "Japanese", "walkable"],
          url: "https://odenbarumami.com.au/",
          bookingUrl: "javascript:alert(1)",
          phone: "+61 2 9357 4555",
          photos: [{ fileId: "img-1", caption: "Oden in dashi" }, { fileId: "../bad" }],
        },
        {
          name: "O'denbar UMAMI",
          lat: -33.871,
          lng: 151.226,
          category: "unknown-kind",
          phone: "not-a-phone!",
        },
      ],
    });
    expect("spec" in parsed).toBe(true);
    if (!("spec" in parsed)) {
      return;
    }
    expect(parsed.spec.mode).toBe("places");
    expect(parsed.spec.route).toBe(false);
    expect(parsed.spec.anchor?.name).toBe("Spicers Potts Point");
    const [first, second] = parsed.spec.places;
    expect(first?.id).toBe("o-denbar-umami");
    expect(second?.id).toBe("o-denbar-umami-2");
    expect(first?.tags).toEqual(["Walkable", "Japanese"]);
    expect(first?.url).toBe("https://odenbarumami.com.au/");
    expect(first?.bookingUrl).toBeUndefined();
    expect(first?.phone).toBe("+61 2 9357 4555");
    expect(first?.photos).toEqual([{ fileId: "img-1", caption: "Oden in dashi" }]);
    expect(second?.category).toBe("other");
    expect(second?.phone).toBeUndefined();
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

describe("map tile proxy", () => {
  it("validates style and z/x/y bounds and constructs Esri basemap URLs", () => {
    const light = parseTileRequest(["tiles", "light", "15", "30143", "19655"]);
    expect(light).toEqual({ style: "light", z: 15, x: 30_143, y: 19_655 });
    expect(light && tileUpstreamUrl(light)).toBe(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/15/19655/30143",
    );
    const dark = parseTileRequest(["tiles", "dark", "0", "0", "0"]);
    expect(dark && tileUpstreamUrl(dark)).toBe(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/0/0/0",
    );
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
});
