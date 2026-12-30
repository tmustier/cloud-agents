import { rejects } from "node:assert/strict";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { keepShell, signInAgain } from "../web/shell.ts";
import { device, origin } from "./page-cache.ts";
import { fc } from "./property.ts";

afterEach(() => vi.unstubAllGlobals());

const assets = fc.uniqueArray(
  fc.constantFrom("/assets/a.js", "/assets/b.js", "/assets/c.css", "/assets/d.js"),
  { minLength: 1 },
);
const release = fc
  .record({
    files: assets,
    version: fc.nat(2),
    policy: fc.constantFrom("default-src 'none'", "default-src 'self'"),
  })
  .map(({ files, version, policy }) => ({
    files,
    policy,
    html: `<meta name="files" content="${files.join(" ")}"><title>${version}</title>`,
  }));
const route = fc.constantFrom(
  "/",
  "/focus",
  "/a/a1",
  "/new?project=blue",
  "/settings/models",
  "/a/b/file/notes?line=3",
);
const fault = fc.constantFrom("open", "keys", "match", "add", "put", "delete", "401", "login page");

it("opens only a whole release after each update, cache failure, refusal or eviction, and repairs it on retry", async () => {
  await fc.assert(
    fc.asyncProperty(
      release,
      route,
      fc.array(
        fc.record({
          next: release,
          fail: fc.option(fault, { nil: undefined }),
          evict: fc.option(fc.nat(4), { nil: undefined }),
        }),
        { minLength: 1, maxLength: 8 },
      ),
      async (first, path, steps) => {
        const d = device();
        const install = (page: typeof first) =>
          d.refresh(page.html, { "content-security-policy": page.policy });
        await install(first);
        let current = first;
        for (const { next, fail, evict } of steps) {
          const evicted = evict === undefined ? undefined : (current.files[evict] ?? "/");
          if (evicted !== undefined) {
            d.files.delete(evicted);
          }
          expect(await d.open(path)).toBe(evicted === undefined ? current.html : "network");
          const before = current;
          d.refuse(fail);
          if (fail === "401" || fail === "login page") {
            const body = fail === "401" ? next.html : "Sign in";
            expect(
              await d.refresh(
                Promise.resolve(new Response(body, { status: fail === "401" ? 401 : 200 })),
              ),
            ).toBe(body);
          } else {
            const missing = next.files.some((file) => !d.files.has(file));
            const replacing =
              !d.files.has("/") || next.html !== current.html || current.policy !== next.policy;
            if (
              fail === "open" ||
              fail === "keys" ||
              fail === "match" ||
              (fail === "add" && missing) ||
              (fail === "put" && replacing)
            ) {
              await rejects(install(next), /Cache refused/);
            } else {
              expect(await install(next)).toBe(next.html);
              current = next;
            }
          }
          d.refuse();
          const repaired =
            fail === "put" && evicted !== undefined && next.files.some((file) => file === evicted);
          const whole = current !== before || evicted === undefined || repaired;
          expect(await d.files.get("/")?.clone().text()).toBe(
            current === before && evicted === "/" ? undefined : current.html,
          );
          expect(await d.open(path)).toBe(whole ? current.html : "network");
          expect(await install(next)).toBe(next.html);
          expect(new Set(d.files.keys())).toEqual(new Set(["/", ...next.files]));
          expect(d.files.get("/")?.headers.get("content-security-policy")).toBe(next.policy);
          expect(await d.open(path)).toBe(next.html);
          current = next;
        }
      },
    ),
  );
});

it("does not let a slow response undo a later check that already installed a complete release", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          page: release,
          delay: fc.nat(5),
          refused: fc.boolean(),
        }),
        { minLength: 2, maxLength: 8 },
      ),
      async (checks) => {
        const d = device();
        const requests = checks.map(({ page, delay, refused }, index) => {
          const answer = Promise.withResolvers<Response>();
          return { page, delay, refused, index, answer, result: d.refresh(answer.promise) };
        });
        let installed = -1;
        const arrivals = requests.toSorted((a, b) => a.delay - b.delay);
        for (const group of Map.groupBy(arrivals, (item) => item.delay).values()) {
          const responses = group.map(async ({ page, refused, index, answer, result }) => {
            answer.resolve(
              new Response(page.html, {
                status: refused ? 401 : 200,
                headers: { "content-security-policy": page.policy },
              }),
            );
            if (!refused) {
              installed = Math.max(installed, index);
            }
            const expected = refused ? page.html : checks[installed]?.page.html;
            expect(await result).toBe(expected);
          });
          await Promise.all(responses);
          const newest = checks[installed]?.page;
          expect(await d.open("/")).toBe(newest?.html ?? "network");
          expect(d.files.get("/")?.headers.get("content-security-policy")).toBe(newest?.policy);
          expect(new Set(d.files.keys())).toEqual(new Set(newest ? ["/", ...newest.files] : []));
        }
      },
    ),
  );
});

it("falls back to the network on unreadable storage and leaves other requests alone", async () => {
  await fc.assert(
    fc.asyncProperty(
      release,
      route,
      fc.constantFrom("open", "match", "keys"),
      fc.string(),
      async (page, path, fail, query) => {
        const d = device();
        await d.refresh(page.html);
        const file = `${page.files[0]}?v=${encodeURIComponent(query)}`;
        expect(await d.request(file, "cors")).toBe(page.files[0]);
        d.refuse(fail);
        expect(await d.open(path)).toBe("network");
        expect(await d.request(file, "cors")).toBe(fail === "keys" ? page.files[0] : "network");
        d.calls.length = 0;
        for (const other of [path, file]) {
          expect(d.request(`https://other.example${other}`, "navigate")).toBeUndefined();
          expect(d.request(other, "navigate", "POST")).toBeUndefined();
        }
        expect(d.request("/api/list", "cors")).toBeUndefined();
        expect(d.calls).toEqual([]);
      },
    ),
  );
});

it("goes through the network on sign-in even when storage fails or another tab refreshes, then restores the original address", async () => {
  await fc.assert(
    fc.asyncProperty(release, route, fc.string({ unit: "grapheme" }), async (page, path, text) => {
      const d = device();
      const original = new URL(path, origin);
      original.search += `${original.search ? "&" : ""}q=${encodeURIComponent(text)}`;
      original.hash = "#m3";
      let href = original.href;
      const caches = {
        open: async () => {
          throw new Error("Storage unavailable");
        },
      };
      vi.stubGlobal("window", { caches });
      vi.stubGlobal("caches", caches);
      vi.stubGlobal("location", {
        get href() {
          return href;
        },
        replace(url: string) {
          href = new URL(url, origin).href;
        },
      });
      vi.stubGlobal("history", {
        replaceState(_data: unknown, _unused: string, url: string) {
          href = new URL(url, origin).href;
        },
      });
      vi.stubGlobal("navigator", {});
      await d.refresh(page.html);
      signInAgain();
      expect(href).not.toBe(original.href);
      expect(await d.open(original.href)).toBe(page.html);
      await d.refresh(page.html);
      expect((await d.open(href)) ?? "network").toBe("network");
      keepShell();
      expect(href).toBe(original.href);
      expect(await d.open(href)).toBe(page.html);
    }),
  );
});
