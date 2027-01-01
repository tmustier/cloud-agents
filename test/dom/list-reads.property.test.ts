// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
import { matching } from "../../clients/pi-roam/shared/agent-groups.ts";
import { compactTask } from "../../clients/pi-roam/shared/task-preview.ts";
import { useMatching } from "../../web/matching.ts";
import { api } from "../../web/api.ts";
import { useAgents } from "../../web/hooks.ts";
import {
  storedList,
  storeList,
  kept,
  keep,
  fetchAhead,
  isKeptCurrent,
  chatFrom,
} from "../../web/kept.ts";
import { IDLE } from "../../src/timeline.ts";
import { useChatsAhead } from "../../web/chats-ahead.ts";
import { AgentLine } from "../../web/agent-list.tsx";
import { answers } from "../../web/answers.ts";
import { fc } from "../property.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mounted<T>(
  useValue: () => T,
  run: (read: () => T, render: () => Promise<void>) => Promise<void>,
) {
  const root = createRoot(document.createElement("div"));
  let value: T;
  function Read() {
    value = useValue();
    return null;
  }
  const render = async () => {
    await act(async () => root.render(createElement(Read)));
  };
  try {
    await render();
    await run(() => value, render);
  } finally {
    await act(async () => root.unmount());
    vi.clearAllTimers();
    vi.clearAllMocks();
  }
}

function agent(n: number): AgentRow {
  return {
    id: "one",
    name: `row ${n}`,
    task: "task",
    model: "test",
    status: "idle",
    createdAt: 1,
    updatedAt: n,
    pendingApprovals: 1,
    usageCost: 0,
  };
}

function snapshot(n: number) {
  const row = agent(n);
  return {
    agents: [row],
    approvals: [
      { key: `key ${n}`, agentId: row.id, taskId: "task", tool: "tool", arguments: {}, until: n },
    ],
    cursor: `since ${n}`,
  };
}

const hide = (away: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    value: away ? "hidden" : "visible",
    configurable: true,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

it("only lets the latest live poll replace the saved list or an acknowledged pin", async () => {
  const ask = vi.spyOn(api, "list");
  vi.spyOn(api, "pin").mockResolvedValue(undefined);
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.constantFrom(
          "refresh",
          "leave",
          "pin",
          "unpin",
          "unchanged",
          "return",
          "old",
          "new",
          "fail old",
          "fail new",
        ),
      ),
      async (steps) => {
        let shown = snapshot(0);
        let pinned: boolean | undefined;
        storeList(shown);
        const pending: Array<
          PromiseWithResolvers<Awaited<ReturnType<typeof api.list>>> & {
            n: number;
            cursor?: string;
          }
        > = [];
        let sent = 0;
        let failure: string | undefined;
        ask.mockImplementation((cursor) => {
          const next = {
            ...Promise.withResolvers<Awaited<ReturnType<typeof api.list>>>(),
            n: ++sent,
            cursor,
          };
          pending.push(next);
          return next.promise;
        });
        await mounted(useAgents, async (read) => {
          try {
            await act(async () => {
              vi.advanceTimersByTime(0);
            });
            expect(pending).toHaveLength(1);
            let active: number | undefined = 1;
            const actions = [...steps, "return", "refresh", "pin", "old", "new"];
            while (actions.length || pending.length) {
              const step = actions.shift() ?? "old";
              const visible = document.visibilityState === "visible";
              const edit = step === "pin" || step === "unpin";
              const starts =
                ((step === "refresh" || edit) && visible) || (step === "return" && !visible);
              const before = sent;
              await act(async () => {
                if (edit) {
                  pinned = step === "pin";
                  await read().writes.pin("one", pinned);
                } else if (step === "refresh") {
                  void read().refresh();
                } else if (step === "leave" || step === "return") {
                  hide(step === "leave");
                  if (step === "leave") {
                    active = undefined;
                  }
                } else {
                  const next = step.endsWith("old") ? pending.shift() : pending.pop();
                  if (!next) {
                    return;
                  }
                  const failed = step.startsWith("fail");
                  if (failed) {
                    next.reject(new Error(`failed ${next.n}`));
                  } else if (step === "unchanged") {
                    next.resolve({ agents: [], delta: true, cursor: next.cursor });
                  } else {
                    next.resolve(snapshot(next.n));
                  }
                  if (next.n === active) {
                    failure = failed ? `failed ${next.n}` : undefined;
                    if (!failed) {
                      pinned = undefined;
                      if (step !== "unchanged") {
                        shown = snapshot(next.n);
                      }
                    }
                  }
                }
              });
              expect(sent).toBe(before + Number(starts));
              if (starts) {
                expect(pending.at(-1)?.cursor).toEqual(shown.cursor);
                active = sent;
              }
              expect(read().agents).toEqual(
                pinned === undefined
                  ? shown.agents
                  : shown.agents.map((row) => ({ ...row, pinned })),
              );
              expect(read().approvals.waiting).toEqual(shown.approvals);
              expect(storedList()).toEqual(shown);
              expect(read().problem?.text).toBe(failure);
            }
          } finally {
            await act(async () => hide(false));
          }
        });
      },
    ),
  );
});

const word = fc.constantFrom("sprout", "SEED", "אב", "🌿", "e\u0301", "ΟΣ", "__proto__");
const words = fc.array(word).map((parts) => parts.join(" "));
const repeated = fc.constantFrom(0, 298, 299, 350);
const rows = fc
  .array(
    fc.record({
      name: word,
      task: fc
        .tuple(repeated, word, words)
        .map(([start, middle, end]) => " ".repeat(start) + middle + end),
      activity: words,
      repo: word,
      project: fc.record({ id: word, name: word }),
      updatedAt: fc.nat(3),
    }),
  )
  .map((values) => values.map((value, i): AgentRow => ({ ...agent(0), ...value, id: String(i) })));

function taskIds(agents: Array<AgentRow>, query: string) {
  return matching(agents, query).map((row) => row.id);
}

const rest = async () => {
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
};

it("finds the same rows in the same order from previews as from full tasks, including during rollout", async () => {
  const tasks = vi.spyOn(api, "agents");
  const search = vi.spyOn(api, "search");
  await fc.assert(
    fc.asyncProperty(
      rows,
      fc.oneof(fc.array(word, { minLength: 1, maxLength: 3 }), fc.constant(["ΟΣ"])),
      fc.boolean(),
      fc.boolean(),
      async (agents, tokens, legacy, said) => {
        const query = tokens.join(" \t");
        agents = [
          ...agents,
          { ...agent(1), task: `${" ".repeat(298)}ΟΣΑ` },
          { ...agent(1), id: "two", task: `${" ".repeat(297)}ΟΣΣΑ` },
        ];
        const expected = agents
          .filter((row) =>
            tokens.every((token) =>
              [row.name, row.task, row.activity, row.project?.name, row.repo].some((field) =>
                field?.toLowerCase().includes(token.toLowerCase()),
              ),
            ),
          )
          .toSorted((a, b) => b.updatedAt - a.updatedAt);
        expect(matching(agents, query)).toEqual(expected);
        const previews = agents.map(compactTask);
        tasks.mockResolvedValue(agents);
        search.mockResolvedValue(legacy ? [] : { ids: taskIds(agents, query), found: [] });
        await mounted(
          () => useMatching(previews, query, said),
          async (read) => {
            await rest();
            expect(read().pending).toBe(false);
            expect(read().matches).toEqual(expected.map(compactTask));
          },
        );
      },
    ),
  );
});

it("rechecks hidden words after a list change even when names, tasks and creation times repeat", async () => {
  const search = vi.spyOn(api, "search");
  await fc.assert(
    fc.asyncProperty(
      fc.array(word, { minLength: 1 }),
      word,
      fc.boolean(),
      async (names, query, replace) => {
        let agents = names.map((name, i): AgentRow => ({
          ...agent(0),
          id: String(i),
          name,
          task: `${" ".repeat(320)}${query}`,
        }));
        search.mockImplementation(async (q) => ({ found: [], ids: taskIds(agents, q) }));
        await mounted(
          () => useMatching(agents.map(compactTask), query),
          async (read, render) => {
            await rest();
            expect(read().matches).toEqual(agents.map(compactTask));
            agents = agents.map((row) =>
              replace ? { ...row, id: `new-${row.id}` } : { ...row, task: " ".repeat(330) },
            );
            await render();
            await rest();
            expect(read().matches).toEqual(matching(agents, query).map(compactTask));
          },
        );
      },
    ),
  );
});

it("stops offering a correction when the list has an exact match", async () => {
  const search = vi.spyOn(api, "search");
  await fc.assert(
    fc.asyncProperty(word, word, async (original, extra) => {
      const query = `${original}z`;
      const old = { ...agent(0), task: original };
      let agents: Array<AgentRow> = [old];
      search.mockImplementation(async (q) => {
        const ids = taskIds(agents, q);
        return ids.length ? { found: [], ids } : { found: [], ids: [old.id], corrected: original };
      });
      await mounted(
        () => useMatching(agents, query, true),
        async (read, render) => {
          await rest();
          expect(read().corrected).toBe(original);
          expect(read().matches).toEqual([old]);
          agents = [{ ...old, task: "gone" }];
          await render();
          expect(read().matches).toEqual([]);
          const next = { ...old, id: "next", task: `${extra} ${query}` };
          agents = [old, next];
          await render();
          await rest();
          expect(read().corrected).toBeUndefined();
          expect(read().matches).toEqual([next]);
        },
      );
    }),
  );
});

it("lets only the last search finish, even going back to the same query", async () => {
  const search = vi.spyOn(api, "search");
  const requests = fc.array(fc.record({ word, fails: fc.boolean(), order: fc.nat() }), {
    minLength: 2,
  });
  await fc.assert(
    fc.asyncProperty(requests, async (steps) => {
      const calls = steps.map(({ word, fails, order }, i) => ({
        ...Promise.withResolvers<Awaited<ReturnType<typeof api.search>>>(),
        query: `${word} ${i % 2}`,
        order,
        fails,
        i,
      }));
      const agents = calls.map(({ query, i }) => ({
        ...agent(i),
        id: String(i),
        task: `${" ".repeat(320)}${query}`,
      }));
      const previews = agents.map(compactTask);
      let query = "";
      await mounted(
        () => useMatching(previews, query, true),
        async (read, render) => {
          for (const call of calls) {
            query = call.query;
            search.mockReturnValueOnce(call.promise);
            await render();
            await rest();
            expect(read().pending).toBe(true);
          }
          let done = false;
          for (const call of calls.toSorted((a, b) => a.order - b.order)) {
            const found = [
              { agentId: String(call.i), row: `row:${call.i}`, at: 1, excerpt: [call.query] },
            ];
            const problem = `failed ${call.i}`;
            const before = read();
            await act(async () => {
              if (call.fails) {
                call.reject(new Error(problem));
              } else {
                call.resolve({ ids: taskIds(agents, call.query), found });
              }
            });
            if (call === calls.at(-1)) {
              done = true;
              expect(read().found).toEqual(call.fails ? [] : found);
              expect(read().problem).toBe(call.fails ? problem : undefined);
              expect(read().matches).toEqual(
                call.fails ? [] : matching(agents, query).map(compactTask),
              );
            } else {
              expect(read()).toEqual(before);
            }
            expect(read().pending).toBe(!done);
          }
          const last = query;
          query = "";
          await render();
          expect(read().found).toEqual([]);
          query = last;
          await render();
          expect(read().pending).toBe(true);
          expect(read().problem).toBeUndefined();
        },
      );
    }),
  );
});

it("resumes the latest prefetch once after a hidden tab or lost connection, without running a queued read while away", async () => {
  const snapshot = vi.spyOn(api, "snapshot");
  const action = fc.constantFrom(
    "leave",
    "return",
    "offline",
    "online",
    "new",
    "repeat",
    "open",
    "close",
    "still",
  );
  await fc.assert(
    fc.asyncProperty(fc.array(action, { maxLength: 12 }), async (steps) => {
      let version = 1;
      let selected: string | undefined;
      let away = false;
      let offline = false;
      let last: number | undefined;
      const list = { current: null };
      const seen: Array<{ version: number; signal?: AbortSignal }> = [];
      const expected: Array<number> = [];
      snapshot.mockImplementation(async (_, signal) => {
        seen.push({ version, signal });
        throw new Error("unavailable");
      });
      await mounted(
        () => useChatsAhead([agent(version)], selected, list),
        async (_, render) => {
          try {
            for (const step of ["still", ...steps, "online", "return", "close", "still"]) {
              if (step === "new") {
                version += 1;
              } else if (step === "offline" || step === "online") {
                offline = step === "offline";
                window.dispatchEvent(new Event(step));
              } else if (step === "leave" || step === "return") {
                away = step === "leave";
                hide(away);
              } else if (step === "open" || step === "close") {
                selected = step === "open" ? agent(version).id : undefined;
              }
              await render();
              if (away || offline) {
                last = undefined;
                expect(seen.every(({ signal }) => signal?.aborted)).toBe(true);
              }
              if (step === "still" || step === "repeat" || offline || away) {
                await vi.runOnlyPendingTimersAsync();
                if (!away && !offline) {
                  if (!selected && last !== version) {
                    expected.push(version);
                  }
                  last = selected ? undefined : version;
                }
                expect(seen.map(({ version }) => version)).toEqual(expected);
              }
            }
          } finally {
            window.dispatchEvent(new Event("online"));
            hide(false);
          }
        },
      );
    }),
  );
});

const chatSnapshot = (revision: number) => ({
  type: "snapshot" as const,
  revision: String(revision),
  entries: [{ id: revision, role: "user" as const, parts: [] }],
  live: IDLE,
});

it("does not let a slow prefetch swallow later list versions or overwrite an open chat", async () => {
  const snapshot = vi.spyOn(api, "snapshot");
  let n = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer({ min: 1, max: 5 }), { maxLength: 10 }),
      fc.constantFrom("live", "leave", "stay", "stay"),
      fc.boolean(),
      fc.boolean(),
      async (updates, action, fails, warm) => {
        const id = `chat-${n++}`;
        const latest = Math.max(1, ...updates);
        const first = Promise.withResolvers<Awaited<ReturnType<typeof api.snapshot>>>();
        snapshot
          .mockReset()
          .mockImplementationOnce(() => first.promise)
          .mockResolvedValue(chatSnapshot(latest));
        const all = [warm ? undefined : 1, ...updates].map((revision) => fetchAhead(id, revision));
        expect(snapshot).toHaveBeenCalledTimes(1);
        if (action === "live") {
          keep(id, chatFrom(chatSnapshot(latest + 1)), latest + 1, "never");
        } else if (action === "leave") {
          hide(true);
          hide(false);
        }
        if (fails) {
          first.reject(new Error("lost connection"));
        } else {
          first.resolve(chatSnapshot(1));
        }
        await Promise.all(all);
        const refresh = action === "stay" && updates.some((version) => warm || version > 1);
        expect(snapshot).toHaveBeenCalledTimes(refresh ? 2 : 1);
        const expected =
          action === "live"
            ? latest + 1
            : action === "leave" || (fails && !refresh)
              ? undefined
              : latest;
        expect(kept(id)?.timeline.revision).toBe(expected?.toString());
        expect(isKeptCurrent(id, latest)).toBe(
          expected !== undefined && (!warm || action === "live" || refresh),
        );
      },
    ),
  );
});

it("tells the owner when a thread returns, without empty details or extra separators", async () => {
  vi.spyOn(answers.workspace, "look").mockResolvedValue(undefined);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(undefined, "", "Tickets ready", "朝の列車", "🚋"),
        async (read, interrupted, done, activity) => {
          const row = {
            ...agent(1),
            pendingApprovals: 0,
            later: { at: 2, until: 4 },
            seenAt: read ? 5 : undefined,
            needsAt: interrupted ? 3 : undefined,
            activity,
          };
          await act(async () =>
            root.render(
              createElement(AgentLine, {
                node: { agent: row, children: [] },
                now: 5,
                isSent: false,
                isDone: done,
              }),
            ),
          );
          const returned = !read && !interrupted;
          expect(host.querySelector(".name")?.hasAttribute("data-unread")).toBe(returned);
          const expected = [
            ...(returned ? ["Back from Later"] : []),
            ...((done || returned) && activity ? [activity] : []),
          ];
          expect(
            [...host.querySelectorAll(".line > span")].map((part) => part.textContent?.trimEnd()),
          ).toEqual(expected);
        },
      ),
    );
  } finally {
    await act(async () => root.unmount());
  }
});
