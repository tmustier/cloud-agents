import { beforeEach, expect, it, vi } from "vite-plus/test";
import { fileAnswer, partOf } from "../src/downloads.ts";
import { api, env, notObject } from "./input-request.ts";
import { Directory, fake, nodeState, objects, Speech } from "./node-worker.ts";
import { fc } from "./property.ts";

beforeEach(() => {
  objects.Directory.getByName.mockReturnValue(new Directory(nodeState("directory"), env));
  objects.Control.getByName.mockReturnValue(fake({ agentForRoute: () => ({ owner: env.OWNER }) }));
});

const text = fc.string({ unit: "grapheme" });
const index = fc.oneof(
  fc.nat({ max: 20 }),
  fc.constant(0),
  fc.nat(),
  fc.constant(Number.MAX_SAFE_INTEGER),
);

it("a single byte range returns exactly the requested bytes and positions, or no bytes if it misses", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ maxLength: 48 }),
      fc.constantFrom("bytes", "BYTES", "Bytes"),
      fc.constantFrom("interval", "open", "tail"),
      index,
      index,
      async (bytes, unit, kind, first, last) => {
        const size = bytes.length;
        const start = kind === "tail" ? Math.max(0, size - first) : first;
        const stop = kind === "interval" ? Math.max(first, last) + 1 : size;
        const range = `${unit}=${kind === "tail" ? `-${first}` : kind === "open" ? `${first}-` : `${first}-${stop - 1}`}`;
        const slice = bytes.slice(start, stop);
        const get = vi.fn(
          (_key: string, { range }: { range?: { offset: number; length: number } }) => ({
            body: range ? bytes.slice(range.offset, range.offset + range.length) : bytes,
          }),
        );
        Object.assign(env.FILES, { get });
        objects.Control.getByName.mockReturnValue(
          fake({
            getFile: () => ({
              id: "rec",
              name: "rec.wav",
              r2Key: "key",
              contentType: "audio/wav",
              size,
            }),
          }),
        );
        const response = await api("GET", "/api/files/rec", undefined, { range });
        expect(response.status).toBe(slice.length === 0 ? 416 : 206);
        expect(get).toHaveBeenCalledTimes(slice.length === 0 ? 0 : 1);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(slice);
        expect(response.headers.get("content-range")).toBe(
          `bytes ${slice.length === 0 ? "*" : `${start}-${start + slice.length - 1}`}/${size}`,
        );
      },
    ),
  );
});

it("long decimal offsets do not wrap around, and multiple ranges are not read as one", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 1_000_000 }),
      fc.integer({ min: 20, max: 400 }),
      (size, digits) => {
        const far = "9".repeat(digits);
        expect(partOf(`bytes=${far}-`, size)).toBe("none");
        expect(partOf(`bytes=-${far}`, size)).toEqual({ offset: 0, length: size });
        expect(partOf(`bytes=0-${far}`, size)).toEqual({ offset: 0, length: size });
        expect(partOf(`bytes=0-0,1-${far}`, size)).toBeUndefined();
      },
    ),
  );
});

it("a download has a single RFC 8187 name and usable headers even for damaged stored metadata", async () => {
  await fc.assert(
    fc.property(
      text,
      fc.constantFrom("'()*", "a\r\nb", "🦔", "\udc18", "\ud800", ""),
      fc.constantFrom(
        "audio/wav",
        "text/plain; charset=utf-8",
        "\r\nextra: header",
        "audio/例",
        "\0",
        "",
      ),
      (name, extra, contentType) => {
        const file = { id: "one", name: name + extra, contentType, size: 0 };
        const { headers } = fileAnswer("", file);
        const header = headers.get("content-disposition") ?? "";
        expect(header).toMatch(/^attachment; filename\*=UTF-8''(?:[\w!#$&+.^`|~-]|%[\dA-F]{2})*$/);
        expect(decodeURIComponent(header.split("''")[1] ?? "")).toBe(file.name.toWellFormed());
        expect(headers.get("content-type")).toBe(
          contentType.startsWith("audio/wav") || contentType.startsWith("text/")
            ? contentType
            : "application/octet-stream",
        );
        expect(headers.has("extra")).toBe(false);
      },
    ),
  );
});

it("a bad sample request never starts or contacts the speech container", async () => {
  const ctx = nodeState("speech");
  const start = vi.fn(() => {
    throw new Error("the sample reached the speech engine");
  });
  Object.assign(ctx.container ?? {}, { running: false, images: { speech: "test" }, start });
  objects.Speech.getByName.mockReturnValue(new Speech(ctx, env));
  const tooLong = fc
    .nat({ max: 40 })
    .map((extra) => JSON.stringify({ text: "x".repeat(301 + extra) }));
  await fc.assert(
    fc.asyncProperty(fc.oneof(notObject, tooLong), async (body) => {
      const response = await api("POST", "/api/voice/sample", body);
      expect(start).not.toHaveBeenCalled();
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.stringMatching(/\S/) });
    }),
  );
});

function speechServer(reply: (request: Request) => Response) {
  const ctx = nodeState("speech");
  ctx.storage.kv.put("token", "test");
  const serve = vi.fn((url: string, init: RequestInit) => reply(new Request(url, init)));
  Object.assign(ctx.container ?? {}, {
    running: true,
    setInactivityTimeout: async () => {},
    getTcpPort: () => ({ fetch: serve }),
  });
  objects.Speech.getByName.mockReturnValue(new Speech(ctx, env));
  return serve;
}

it("a page sample reaches speech as text, language, speed and voice, and only those fields", async () => {
  const calls: Array<Request> = [];
  speechServer((request) => {
    calls.push(request);
    return new Response("audio");
  });
  await fc.assert(
    fc.asyncProperty(
      text,
      fc.constantFrom("en", "fr-CA", "zh-Hans"),
      fc.integer({ min: 5, max: 20 }),
      async (words, language, n) => {
        const body = { text: `Read: ${words}`, language, speed: n / 10, voice: "supertonic-F2" };
        const response = await api(
          "POST",
          "/api/voice/sample",
          JSON.stringify({ ...body, extra: true }),
        );
        expect(response.headers.get("content-type")).toBe("audio/wav");
        expect(await response.text()).toBe("audio");
        expect(await calls.shift()?.json()).toEqual({ ...body, text: body.text.trim() });
      },
    ),
  );
});

it("voice negotiation hands the speech server the same participant name, encoded once", async () => {
  const calls: Array<Request> = [];
  speechServer((request) => {
    calls.push(request);
    return fake({ webSocket: null });
  });
  const members = objects.Directory.getByName("directory");
  await fc.assert(
    fc.asyncProperty(
      text,
      fc.constantFrom("é", "東京", "%E3%81%80", "\n", "🎧"),
      async (name, suffix) => {
        const user = members.upsertUser({ owner: env.OWNER, displayName: `A${name}${suffix}B` });
        const url = "/api/agents/one/voice/room?silence=0.8";
        expect((await api("GET", url)).status).toBe(403);
        expect((await api("GET", url, undefined, { upgrade: "h2c" })).status).toBe(426);
        expect(calls).toHaveLength(0);
        const response = await api("GET", url, undefined, { upgrade: "websocket" });
        expect(response.status).toBe(502);
        const upstream = calls.shift();
        expect(upstream?.headers.get("x-participant-name")).toBe(
          encodeURIComponent(user.displayName),
        );
        expect(upstream?.headers.get("x-participant-id")).toBe(user.owner);
        expect(upstream?.url).toMatch(/\/room\?silence=0.8$/);
      },
    ),
  );
});
