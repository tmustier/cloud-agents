import { rejects } from "node:assert/strict";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

const device = storage();
const tab = storage();
const login = "kept/list-session";
const last = "kept/signed-in-at";
const answer = "kept/answer/projects";
const workspace = "kept/workspace/2";
const me = fc.constantFrom("ada", "élise@example.test", "jo+two@example.test");
const words = fc.string({ unit: "grapheme", maxLength: 8 });
const broken = fc.constantFrom("{", "null", "{}", '{"toString":0}', '"missing"', "1e999", "[]");
const account = (owner: string) => ({
  me: { owner, role: "member" },
  members: [],
  sharing: "private",
});
const boot = (owner: string) =>
  JSON.stringify({ workspace: account(owner), agents: [], approvals: [] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", tab);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function signIn(owner: string) {
  device.clear();
  tab.clear();
  device.setItem(login, JSON.stringify({ id: "old", owner }));
  device.setItem(last, String(Date.now()));
  device.setItem(workspace, JSON.stringify(account(owner)));
  device.setItem(answer, JSON.stringify([owner]));
}

async function open(html?: string) {
  vi.resetModules();
  const screen = new EventTarget();
  vi.stubGlobal("window", screen);
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      visibilityState: "visible",
      querySelector: () => (html === undefined ? null : { textContent: html, remove() {} }),
    }),
  );
  const kept = await import("../web/kept.ts");
  kept.storedList();
  const owner = await import("../web/owner.ts");
  return { kept, owner, screen };
}

it("resumes a sleeping tab's words only for their writer, even when the new HTML is torn", async () => {
  await fc.assert(
    fc.asyncProperty(
      me,
      me,
      words,
      fc.boolean(),
      fc.option(fc.oneof(broken, fc.constantFrom('{"agents":[]}', '{"models":{}}'))),
      async (writer, reader, text, parked, raw) => {
        signIn(reader);
        const body = { message: [text], isSaved: false, writer };
        if (writer !== reader && parked) {
          tab.setItem(
            `waiting/${encodeURIComponent(reader)}/draft/new`,
            JSON.stringify({ message: ["earlier"], writer: reader, isSaved: false }),
          );
        }
        tab.setItem("draft/new", JSON.stringify(body));
        const { owner } = await open(raw ?? undefined);
        const drafts = await import("../web/draft.ts");
        const { api } = await import("../web/api.ts");
        const save = vi.spyOn(api, "keepDraft").mockResolvedValue({ count: 1 });
        try {
          expect(owner.session?.owner).toBe(reader);
          const expected = writer === reader ? [text] : parked ? ["earlier"] : [];
          expect(drafts.storedDraft("new")).toEqual(expected);
          drafts.saveDrafts();
          await vi.runAllTimersAsync();
          expect(save.mock.calls.map(([, body]) => body.message)).toEqual(
            expected.length ? [expected] : [],
          );
          if (writer !== reader) {
            expect(tab.getItem(`waiting/${encodeURIComponent(writer)}/draft/new`)).toBe(
              JSON.stringify(body),
            );
          }
        } finally {
          // Vitest keeps each spied-on module in its restore set even after mockRestore().
          vi.restoreAllMocks();
        }
      },
    ),
  );
});

it("reuses a cached answer only with a recent timestamp and evidence of the same writer", async () => {
  await fc.assert(
    fc.asyncProperty(
      me,
      me,
      fc.boolean(),
      fc.boolean(),
      fc.option(broken),
      fc.constantFrom(0, 7, 8),
      async (previous, reader, marker, people, damaged, days) => {
        signIn(previous);
        if (!marker) {
          device.setItem(login, "{");
        }
        if (!people) {
          device.removeItem(workspace);
        }
        device.setItem(last, damaged ?? String(Date.now() - days * 86_400_000));
        const { kept, owner } = await open(boot(reader));
        expect(owner.session?.owner).toBe(reader);
        expect(kept.wasBootedFresh()).toBe(true);
        const reusable = damaged === null && days <= 7 && (marker || people) && previous === reader;
        expect(kept.answerOnDevice("projects")).toEqual(reusable ? [reader] : undefined);
      },
    ),
  );
});

it("treats an unreadable owner like an unknown writer, including in damaged earlier session records", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("", null, 0, { toString: 0 }, "\ud800", ["ada"]),
      fc.constantFrom("invalid", "missing", "truncated"),
      async (bad, marker) => {
        signIn("ada");
        device.setItem(workspace, JSON.stringify({ me: { owner: bad } }));
        if (marker === "missing") {
          device.removeItem(login);
        } else {
          device.setItem(
            login,
            marker === "invalid" ? JSON.stringify({ id: "valid", owner: bad }) : "{",
          );
        }
        const { owner, kept } = await open();
        expect(owner.session?.owner).toBeUndefined();
        expect(owner.ownerHeaders().get("x-page-owner")).toBeNull();
        expect(kept.answerOnDevice("projects")).toBeUndefined();
      },
    ),
  );
});

it("coalesces identity checks, binds writes to that writer, and ignores a late check, response or body after a tab change", async () => {
  await fc.assert(
    fc.asyncProperty(
      me,
      fc.integer({ min: 1, max: 5 }),
      fc.constantFrom("check", "headers", "body", "none"),
      fc.constantFrom("pageshow", "storage", "later"),
      async (reader, count, when, event) => {
        signIn(reader);
        const { owner, screen } = await open();
        const { api } = await import("../web/api.ts");
        const checks = Promise.withResolvers<void>();
        const headers = Promise.withResolvers<void>();
        const body = Promise.withResolvers<void>();
        const requests: Array<{ url: string; writer: string | null }> = [];
        let bodies = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          requests.push({ url, writer: new Headers(init.headers).get("x-page-owner") });
          if (url === "/api/whoami") {
            await checks.promise;
            return Response.json({ owner: reader });
          }
          await headers.promise;
          const response = Response.json({ operationId: url });
          const read = response.json.bind(response);
          response.json = async <T>() => {
            bodies += 1;
            await body.promise;
            return read<T>();
          };
          return response;
        });
        const stopped = vi.fn();
        owner.onDeparture(stopped);
        const results = Promise.allSettled(
          Array.from({ length: count }, (_, i) =>
            api.send("chat", { id: `id${i}`, files: [], text: `message ${i}`, steer: false }),
          ),
        );
        const expected = encodeURIComponent(reader);
        expect(requests).toEqual([{ url: "/api/whoami", writer: expected }]);
        const change = (at: string) => {
          if (when === at) {
            device.setItem(login, JSON.stringify({ id: "next", owner: "new" }));
            device.setItem(answer, '["new"]');
            if (event !== "later") {
              screen.dispatchEvent(Object.assign(new Event(event), { key: login }));
            }
          }
        };
        change("check");
        checks.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(requests).toHaveLength(when === "check" ? 1 : 1 + count);
        expect(requests.every((request) => request.writer === expected)).toBe(true);
        change("headers");
        headers.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(bodies).toBe(when === "check" || when === "headers" ? 0 : count);
        change("body");
        body.resolve();
        for (const result of await results) {
          if (when === "none") {
            expect(result.status).toBe("fulfilled");
          } else {
            expect(result).toMatchObject({ status: "rejected", reason: { name: "SignedOut" } });
          }
        }
        expect(stopped).toHaveBeenCalledTimes(when === "none" ? 0 : 1);
        if (when !== "none") {
          // Vitest retains the error stack of each `.rejects` assertion until the test finishes.
          await rejects(api.models(), { name: "SignedOut" });
          expect(device.getItem(answer)).toBe('["new"]');
        }
      },
    ),
  );
});
