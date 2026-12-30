import { expect, it, vi } from "vite-plus/test";
import { PART, partsOf, STARTED } from "../web/file-parts.ts";
import { distanceTo, joined, paragraphAt } from "../web/pdf-text.ts";
import { reachesOf } from "../web/text-reach.ts";
import { fc } from "./property.ts";

const line = fc.record({
  indent: fc.constantFrom(0, 0, 25),
  width: fc.integer({ min: 100, max: 300 }),
  gap: fc.constantFrom(12, 12, 35),
  word: fc.constantFrom("café", "water", "book", "zoölogy", "été"),
});

it("selects and quotes the same PDF paragraph when its text is split across spans", async () => {
  await fc.assert(
    fc.property(fc.array(line, { minLength: 1 }), fc.integer({ min: 1, max: 5 }), (lines, zoom) => {
      let y = 0;
      const page = lines.map(({ indent, width, gap, word }) => {
        y += gap;
        return { box: { left: indent, right: indent + width, top: y, bottom: y + 10 }, text: word };
      });
      const split = page.flatMap(({ box: { left, right, top, bottom }, text }) => {
        const mid = Math.floor((left + right) / 2);
        return [
          {
            box: { left: left * zoom, right: mid * zoom, top: top * zoom, bottom: bottom * zoom },
            text: text.slice(0, 2),
          },
          {
            box: { left: mid * zoom, right: right * zoom, top: top * zoom, bottom: bottom * zoom },
            text: text.slice(2),
          },
        ];
      });
      const boxes = page.map((run) => run.box);
      const halves = split.map((run) => run.box);
      for (const index of boxes.keys()) {
        const { first, last } = paragraphAt(boxes, index);
        expect(first).toBeLessThanOrEqual(index);
        expect(last).toBeGreaterThanOrEqual(index);
        expect(paragraphAt(halves, 2 * index + 1)).toEqual({
          first: 2 * first,
          last: 2 * last + 1,
        });
        expect(joined(split.slice(2 * first, 2 * last + 2))).toBe(
          lines
            .slice(first, last + 1)
            .map((row) => row.word)
            .join(" "),
        );
      }
    }),
  );
});

it("a text span can reach a finger in a gap without abandoning its own words or covering another line", async () => {
  await fc.assert(
    fc.property(fc.array(line), (lines) => {
      let y = 0;
      const boxes = lines.map(({ indent, width, gap }) => {
        y += gap;
        return { left: indent, right: indent + width, top: y, bottom: y + 10 };
      });
      const reaches = reachesOf(boxes, { left: 0, right: 400, top: 0, bottom: y + 20 });
      for (const [i, reach] of reaches.entries()) {
        for (const [j, box] of boxes.entries()) {
          const d = distanceTo(reach, (box.left + box.right) / 2, (box.top + box.bottom) / 2);
          expect(d === 0).toBe(i === j);
        }
      }
    }),
  );
});

const fetchPart = vi.hoisted(() => vi.fn<(url: string, init: RequestInit) => Promise<Response>>());
vi.mock("../web/owner.ts", () => ({ fetchForOwner: fetchPart }));
const source = Buffer.alloc(STARTED + 2 * PART).map((_, i) => i % 251);

it("concurrent PDF reads agree with one whole file and fetch each missing part just once", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.integer({ min: 1, max: source.length }),
      fc.array(fc.tuple(fc.nat(), fc.nat()), { minLength: 1, maxLength: 5 }),
      fc.constantFrom("ok", "left", "short"),
      fc.boolean(),
      async (scheduler, size, pairs, state, ahead) => {
        const { signal } = new AbortController();
        const file = source.subarray(0, size);
        const first = file.subarray(0, STARTED);
        const start = scheduler.schedule(Promise.resolve(), "first").then(() => {
          if (state === "left") {
            throw new Error("left");
          }
          return state === "short" ? first.subarray(0, -1) : first;
        });
        const parts = partsOf("/file", size, start);
        const asked: Array<string> = [];
        fetchPart.mockReset().mockImplementation((_url, init) => {
          const range = new Headers(init.headers).get("range") ?? "";
          asked.push(range);
          const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
          const bytes = new Uint8Array(file.subarray(Number(from), Number(to) + 1));
          return scheduler.schedule(Promise.resolve(new Response(bytes, { status: 206 })), range);
        });
        const ranges = pairs.map(([x, y]) => {
          const a = x % (size + 1);
          const b = y % (size + 1);
          return [Math.min(a, b), Math.max(a, b)] as const;
        });
        const expected = new Set<string>();
        let loaded = state === "ok" ? first.length : 0;
        for (let from = loaded; from < size; from += PART) {
          const end = Math.min(from + PART, size);
          if (ahead || ranges.some(([a, b]) => Math.max(a, from) < Math.min(b, end))) {
            expected.add(`bytes=${from}-${end - 1}`);
            loaded += end - from;
          }
        }
        const reads = ranges.map(async ([a, b]) => {
          const actual = await parts.read(a, b, signal);
          expect(Buffer.compare(actual, file.subarray(a, b))).toBe(0);
        });
        if (ahead) {
          reads.push(parts.readAhead(signal));
        }
        await scheduler.waitFor(Promise.all(reads));
        await scheduler.waitIdle();
        expect(asked.toSorted()).toEqual([...expected].toSorted());
        expect(parts.arrived()).toBe(loaded);
      },
    ),
  );
});

it("retries short responses without counting missing bytes or caching zeroes", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uint8Array({ minLength: 1 }), fc.nat(), async (tail, n) => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const start = source.subarray(0, STARTED);
        const parts = partsOf("/file", STARTED + tail.length, Promise.resolve(start));
        fetchPart
          .mockReset()
          .mockResolvedValueOnce(new Response(tail.slice(0, n % tail.length), { status: 206 }))
          .mockResolvedValueOnce(new Response(tail.slice(), { status: 206 }));
        const read = parts.read(STARTED, parts.size, new AbortController().signal);
        await vi.runAllTimersAsync();
        expect(await read).toEqual(tail);
        expect(parts.arrived()).toBe(parts.size);
        expect(fetchPart).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    }),
  );
});
