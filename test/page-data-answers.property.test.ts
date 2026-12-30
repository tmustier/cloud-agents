import { afterEach, expect, it, vi } from "vite-plus/test";
import { answerPage } from "./answer-page.ts";
import { fc } from "./property.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const turn = fc.record({ time: fc.nat(8), fails: fc.boolean(), early: fc.boolean() });

it("shows the latest successful answer or edit, and any newer failure, in any response order", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(turn, { minLength: 1, maxLength: 8 }),
      fc.option(fc.nat(8)),
      fc.boolean(),
      async (turns, editAt, inListener) => {
        const { kept } = await answerPage();
        const { Question } = await import("../web/question.ts");
        const waiting = turns.map(() => Promise.withResolvers<string>());
        const question = new Question<string>(
          "one",
          (note) => {
            const next = waiting.shift();
            if (!next) {
              throw new Error("Duplicate request");
            }
            notes.push(note);
            return next.promise;
          },
          { device: (value) => `saved:${value}` },
        );
        const notes: Array<(value: string) => void> = [];
        const pending = turns.map(({ time, fails, early }, index) => {
          const reply = waiting[0];
          const done = question.refresh();
          expect(question.look()).toBe(done);
          return { time, fails, early, index, reply, done };
        });
        const answers = new Map<number, string>();
        const errors = new Set<number>();
        const edit = () => {
          if (answers.size && !answers.has(turns.length)) {
            answers.set(turns.length, "edit");
            question.change(() => "edit");
          }
        };
        const leave = question.listen(() => {
          if (inListener && question.known().value !== undefined) {
            edit();
          }
        });
        let asking = true;
        const check = () => {
          const newest = Math.max(...answers.keys());
          const value = answers.get(newest);
          const failed = Math.max(...errors);
          expect(question.known()).toEqual({
            value,
            isWhole: value !== undefined,
            isAsked: asking,
            problem:
              failed >= newest && errors.size
                ? { text: `error:${failed}`, signedOut: false }
                : undefined,
          });
          expect(kept.answerOnDevice("one")).toBe(
            value === undefined ? undefined : `saved:${value}`,
          );
        };
        for (const { time, fails, early, index, reply, done } of pending.toSorted(
          (a, b) => a.time - b.time,
        )) {
          if (early) {
            answers.set(index, `early:${index}`);
            notes[index]?.(`early:${index}`);
            check();
          }
          if (editAt !== null && editAt <= time) {
            edit();
          }
          if (!reply) {
            throw new Error("Missing request");
          }
          if (fails) {
            errors.add(index);
            reply.reject(new Error(`error:${index}`));
          } else {
            answers.set(index, `final:${index}`);
            reply.resolve(`final:${index}`);
          }
          await done;
          if (index === turns.length - 1) {
            asking = false;
          }
          check();
        }
        leave();
        if (answers.size) {
          expect(question.known().problem).toBeUndefined();
        }
      },
    ),
  );
});

it("shares final views by URL, retries failures and never reads a settled view again", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          id: fc.constantFrom("one", "two", "__proto__"),
          fails: fc.boolean(),
          copies: fc.integer({ min: 1, max: 4 }),
        }),
        { minLength: 2, maxLength: 12 },
      ),
      fc.oneof(
        fc.constant(null),
        fc.jsonValue().map((picture) => ({ picture })),
      ),
      fc.boolean(),
      async (steps, invalid, cached) => {
        const { kept } = await answerPage();
        const { answers } = await import("../web/answers.ts");
        const calls: Array<string> = [];
        const found = new Map<string, number>();
        for (const { id } of steps) {
          const url = `/api/files/${id}`;
          if (cached && id === "one") {
            found.set(url, 0);
            kept.storeOnDevice(`desktop${url}`, { picture: url, at: 0 });
          } else {
            kept.storeOnDevice(`desktop${url}`, invalid);
          }
          kept.storeOnDevice(`map${url}`, invalid);
          expect(answers.mapView(url).known().value).toBeUndefined();
        }
        for (const { id, fails, copies } of steps) {
          const url = `/api/files/${id}`;
          const before = calls.length;
          vi.stubGlobal("fetch", async (path: string) => {
            calls.push(path);
            return Response.json(fails ? null : { picture: path, at: calls.length });
          });
          await Promise.all(Array.from({ length: copies }, () => answers.desktopView(url).look()));
          expect(calls.slice(before)).toEqual(found.has(url) ? [] : [url]);
          if (!fails && !found.has(url)) {
            found.set(url, calls.length);
          }
          const at = found.get(url);
          const view = answers.desktopView(url);
          expect(view.known().value).toEqual(at === undefined ? undefined : { picture: url, at });
          expect(Boolean(view.known().problem)).toBe(at === undefined);
          if (at !== undefined) {
            const count = calls.length;
            view.again();
            await Promise.resolve();
            expect(calls).toHaveLength(count);
          }
        }
      },
    ),
  );
});

it("coalesces callers on return, cancels queued retries and ignores every late result on departure", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 8 }),
      fc.boolean(),
      fc.boolean(),
      async (callers, queued, fails) => {
        const { kept, items } = await answerPage();
        const { Question } = await import("../web/question.ts");
        const reply = Promise.withResolvers<string>();
        const read = vi.fn(() => reply.promise);
        const q = new Question("of/one", read, { device: String });
        const first = q.look();
        for (let i = 0; i < callers; ++i) {
          q.again();
        }
        if (!queued) {
          await Promise.resolve();
        }
        const current = q.look();
        kept.forgetAll();
        if (fails) {
          reply.reject(new Error("no reply"));
        } else {
          reply.resolve("private");
        }
        await Promise.all([first, current, q.look()]);
        expect(read).toHaveBeenCalledTimes(queued ? 1 : 2);
        expect(q.known()).toEqual({
          isWhole: false,
          isAsked: false,
          problem: undefined,
          value: undefined,
        });
        expect(items.size).toBe(0);
      },
    ),
  );
});

it("shows a previously read bill while updating, keeping totals without identities only for this month", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.array(fc.nat(1000), { minLength: 1, maxLength: 10 }),
      async (now, old, readOnce, costs) => {
        const { kept } = await answerPage();
        const { answers, THIS_MONTH } = await import("../web/answers.ts");
        const month = "2026-09";
        const day = `${month}-01`;
        const query = now ? "" : `month=${month}`;
        const bills = answers.bills(now ? THIS_MONTH : month);
        const fresh = {
          month,
          months: [month],
          days: [day],
          plans: [],
          keys: costs.map((cost, index) => ({
            cost,
            day,
            agentId: `agent-${index}`,
            model: "mini",
          })),
        };
        const first = {
          ...fresh,
          ...(old && { isOld: true, sailbox: { rows: [], ...(readOnce && { readAt: 1 }) } }),
        };
        const calls: Array<string> = [];
        const seen = new Set<unknown>();
        const leave = bills.listen(() => {
          const { value } = bills.known();
          if (value) {
            seen.add(value);
          }
        });
        vi.stubGlobal("fetch", async (url: string) => {
          calls.push(url);
          return Response.json(calls.length === 1 ? first : fresh);
        });
        await Promise.all([bills.look(), bills.look()]);
        leave();
        const paths = [now ? "/api/bills?kept" : `/api/bills?kept&${query}`];
        if (old) {
          paths.push(now ? "/api/bills" : `/api/bills?${query}`);
        }
        expect(calls).toEqual(paths);
        expect([...seen]).toEqual(old && readOnce ? [first, fresh] : [fresh]);
        expect(kept.answerOnDevice("bills")).toEqual(
          now
            ? {
                ...fresh,
                sources: [],
                covered: [],
                keys: [{ day, model: "mini", agentId: "", cost: costs.reduce((a, b) => a + b, 0) }],
              }
            : undefined,
        );
        expect(kept.answerOnDevice(`bills/${month}`)).toBeUndefined();
      },
    ),
  );
});

const order = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

it("applies project and profile saves once, even when older reads finish after them", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          id: fc.constantFrom("one", "two", "__proto__"),
          name: fc.constantFrom("A", "a", "one", "É", "é"),
        }),
        { minLength: 1, maxLength: 6 },
      ),
      fc.nat(),
      async (saves, agents) => {
        const { kept } = await answerPage();
        const { answers, keepProject, keepProfile } = await import("../web/answers.ts");
        const projects = new Map([["one", { id: "one", name: "Old", agents }]]);
        const profiles = new Map<string, { name: string }>();
        kept.storeOnDevice("projects", [...projects.values()]);
        kept.storeOnDevice("profiles", []);
        const replies: Array<PromiseWithResolvers<Response>> = [];
        vi.stubGlobal("fetch", () => {
          const response = Promise.withResolvers<Response>();
          replies.push(response);
          return response.promise;
        });
        const done: Array<Promise<void>> = [];
        for (const { id, name } of saves) {
          keepProject({ id, name });
          keepProfile({ name });
          done.push(answers.projects.look(), answers.profiles.look());
          projects.delete(id);
          projects.set(id, { id, name, agents: id === "one" ? agents : 0 });
          profiles.set(name.toLowerCase(), { name });
        }
        expect(replies).toHaveLength(done.length);
        for (const [index, reply] of replies.entries()) {
          if (index >= done.length - 2) {
            reply.reject(new Error("offline"));
          } else {
            reply.resolve(Response.json(index % 2 === 0 ? { projects: [] } : []));
          }
          await done[index];
          expect(answers.projects.known().value).toEqual([...projects.values()].sort(order));
          expect(answers.profiles.known().value).toEqual([...profiles.values()].sort(order));
        }
      },
    ),
  );
});

it("asks ahead for missing shared answers once and leaves per-item answers for their screens", async () => {
  const shared = ["projects", "profiles", "repositories", "secrets", "runners"] as const;
  await fc.assert(
    fc.asyncProperty(
      fc.subarray([...shared]),
      fc.integer({ min: 1, max: 6 }),
      async (cached, callers) => {
        const { kept } = await answerPage();
        const { answers, askAhead, FIRST_DAYS, THIS_MONTH } = await import("../web/answers.ts");
        for (const name of cached) {
          kept.storeOnDevice(name, []);
        }
        const privateReads = [
          answers.changesOf("a"),
          answers.usageOf("b"),
          answers.bills("2026-08"),
          answers.usage(FIRST_DAYS + 1),
        ];
        const paths: Array<string> = [];
        vi.stubGlobal("fetch", async (url: string) => {
          paths.push(url);
          throw new Error("offline");
        });
        for (let i = 0; i < callers; i++) {
          askAhead();
        }
        for (const name of shared) {
          expect(answers[name].known().isAsked).toBe(!cached.includes(name));
        }
        expect(answers.bills(THIS_MONTH).known().isAsked).toBe(true);
        expect(answers.usage(FIRST_DAYS).known().isAsked).toBe(true);
        expect(privateReads.every((q) => !q.known().isAsked)).toBe(true);
        expect(new Set(paths).size).toBe(paths.length);
        const all = [
          ...Object.values(answers),
          answers.usage(FIRST_DAYS),
          answers.bills(THIS_MONTH),
        ];
        await Promise.all(
          all.flatMap((q) => (typeof q !== "function" && q.known().isAsked ? [q.look()] : [])),
        );
        expect(new Set(paths).size).toBe(paths.length);
      },
    ),
  );
});
