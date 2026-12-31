// @vitest-environment jsdom
import { act as reactAct, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

import { api } from "../../web/api.ts";
import { useBringBack, usePutOff, useWithoutAway } from "../../web/away.ts";
import { useEndings } from "../../web/endings.ts";
import { HeldPresses, useHeld } from "../../web/held.tsx";
import { ListWrites, listWrites } from "../../web/list-writes.ts";
import { useMatching } from "../../web/matching.ts";
import { Portal } from "../../web/portal.tsx";
import { useSaving } from "../../web/save-file.ts";
import { SecretCard } from "../../web/secret-card.tsx";

const act = (work: () => void | Promise<void>) => reactAct<void>(work);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const agent = (id: string, name = id): AgentRow => ({
  id,
  name,
  task: `${name} task`,
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  createdAt: 1,
  updatedAt: 1,
  usageCost: 0,
});

describe("useMatching stale-query fix", () => {
  it("clears previous query excerpts immediately while a new query is pending", async () => {
    const first = Promise.withResolvers<Awaited<ReturnType<typeof api.search>>>();
    const second = Promise.withResolvers<Awaited<ReturnType<typeof api.search>>>();
    const search = vi
      .spyOn(api, "search")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const rows = [agent("a1", "alpha"), agent("b1", "beta")];
    let query = "alpha";
    let current: ReturnType<typeof useMatching> | undefined;

    function Probe() {
      const value = useMatching(rows, query, true);
      useLayoutEffect(() => {
        current = value;
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    await act(() => root.render(createElement(Probe)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(current?.pending).toBe(true);
    expect(current?.found).toEqual([]);

    await act(async () => {
      first.resolve({
        ids: ["a1"],
        found: [{ agentId: "a1", row: "r1", at: 10, excerpt: ["alpha match"] }],
      });
      await first.promise;
    });
    expect(current?.pending).toBe(false);
    expect(current?.found).toEqual([
      { agentId: "a1", row: "r1", at: 10, excerpt: ["alpha match"] },
    ]);

    // Switching query must NOT keep stale "alpha" excerpts while "beta" is loading.
    query = "beta";
    await act(() => root.render(createElement(Probe)));
    expect(current?.pending).toBe(true);
    expect(current?.found).toEqual([]);
    expect(current?.state.phase).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(search).toHaveBeenCalledTimes(2);
    expect(current?.found).toEqual([]);

    await act(async () => {
      second.resolve({
        ids: ["b1"],
        found: [{ agentId: "b1", row: "r2", at: 20, excerpt: ["beta match"] }],
      });
      await second.promise;
    });
    expect(current?.pending).toBe(false);
    expect(current?.found).toEqual([{ agentId: "b1", row: "r2", at: 20, excerpt: ["beta match"] }]);

    await act(() => root.unmount());
  });
});

describe("useSaving re-entrancy guard", () => {
  it("ignores overlapping save() calls while a read is already in flight", async () => {
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const deferred = Promise.withResolvers<File>();
    const read = vi.fn(() => deferred.promise);

    let current: ReturnType<typeof useSaving> | undefined;
    function Probe() {
      const saving = useSaving(read);
      useLayoutEffect(() => {
        current = saving;
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    await act(() => root.render(createElement(Probe)));
    expect(current?.state).toBe("rests");

    await act(() => {
      current?.save();
      current?.save();
      current?.save();
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(current?.state).toBe("reads");

    await act(async () => {
      deferred.resolve(new File(["hello"], "notes.txt", { type: "text/plain" }));
      await deferred.promise;
    });
    expect(current?.state).toBe("rests");
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await act(() => root.unmount());
  });
});

describe("Portal state cleanup", () => {
  it("clears opened iframe on close and on reload failure", async () => {
    const openPortal = vi
      .spyOn(api, "openPortal")
      .mockResolvedValueOnce({ url: "https://portal.test/1", address: "https://portal.test/1" })
      .mockRejectedValueOnce(new Error("portal down"));

    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(createElement(Portal, { id: "a1", port: 3000, title: "App", shared: false }));
    });
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe("https://portal.test/1");

    // Reload failure clears opened iframe.
    const reload = container.querySelector<HTMLButtonElement>("button[aria-label='Reload']");
    expect(reload).not.toBeNull();
    await act(async () => {
      reload?.click();
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toContain("portal down");

    // Open again, then close -> opened clears immediately and does not flash stale iframe on reopen.
    const pendingReopen = Promise.withResolvers<{ url: string; address: string }>();
    openPortal
      .mockResolvedValueOnce({ url: "https://portal.test/2", address: "https://portal.test/2" })
      .mockReturnValueOnce(pendingReopen.promise);

    await act(async () => {
      reload?.click();
    });
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe("https://portal.test/2");

    await act(async () => {
      root.render(createElement(Portal, { id: "a1", port: 3000, title: undefined, shared: false }));
    });
    expect(container.querySelector("iframe")).toBeNull();

    await act(async () => {
      root.render(createElement(Portal, { id: "a1", port: 3000, title: "App", shared: false }));
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toContain("Opening…");

    await act(async () => {
      pendingReopen.resolve({ url: "https://portal.test/3", address: "https://portal.test/3" });
      await pendingReopen.promise;
    });
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe("https://portal.test/3");

    await act(() => root.unmount());
  });
});

describe("SecretCard unmount guard", () => {
  it("ignores late allSecrets() resolution after unmount", async () => {
    const deferred = Promise.withResolvers<Awaited<ReturnType<typeof api.allSecrets>>>();
    vi.spyOn(api, "allSecrets").mockReturnValue(deferred.promise);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const container = document.createElement("div");
    const root = createRoot(container);
    const row = agent("a1");

    await act(() => {
      root.render(
        createElement(
          HeldPresses,
          null,
          createElement(SecretCard, {
            agent: row,
            ask: {
              id: "ask-1",
              question: "Need key",
              options: [],
              secret: { name: "API_KEY", use: { kind: "env" } },
            },
            onAnswered: async () => {},
            leaves: false,
          }),
        ),
      );
    });

    await act(() => root.unmount());
    await act(async () => {
      deferred.resolve([]);
      await deferred.promise;
    });
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe("HeldPresses typed targets with spaces", () => {
  it("tracks later and endings by typed payload without string splitting", async () => {
    const laterMock = vi.spyOn(api, "later").mockResolvedValue(undefined);
    const unwatchMock = vi.spyOn(api, "unwatch").mockResolvedValue(undefined);
    const rows = [agent("agent with space", "Spaced")];
    const writes = listWrites(() => {});

    let current:
      | {
          held: ReturnType<typeof useHeld>;
          shown: ReadonlyArray<AgentRow>;
          putOff: ReturnType<typeof usePutOff>;
          back: ReturnType<typeof useBringBack>;
          endings: ReturnType<typeof useEndings>;
        }
      | undefined;

    function Probe() {
      const held = useHeld();
      const shown = useWithoutAway(rows) ?? [];
      const putOff = usePutOff();
      const back = useBringBack(shown);
      const endings = useEndings("agent with space");
      useLayoutEffect(() => {
        current = { held, shown, putOff, back, endings };
      });
      return null;
    }

    const root = createRoot(document.createElement("div"));
    await act(() =>
      root.render(
        createElement(
          ListWrites,
          { value: writes },
          createElement(HeldPresses, null, createElement(Probe)),
        ),
      ),
    );

    await act(() => {
      current?.putOff(rows[0]!, "news");
      current?.endings.endWatch("https://github.com/owner/repo with space");
    });
    expect(current?.shown[0]?.later).toBeDefined();
    expect(current?.endings.keeps("https://github.com/owner/repo with space")).toBe(false);

    // Bringing back cancels the held "later" press before dispatch.
    await act(async () => {
      await current?.back.show("agent with space");
    });
    expect(current?.shown[0]?.later).toBeUndefined();
    expect(laterMock).not.toHaveBeenCalled();

    // Ending watch commits after hold window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(unwatchMock).toHaveBeenCalledWith(
      "agent with space",
      "https://github.com/owner/repo with space",
    );

    await act(() => root.unmount());
  });
});

describe("file-comments sign-out cleanup", () => {
  it("clears unfinished comments map on owner departure", async () => {
    vi.resetModules();
    const { useComments } = await import("../../web/file-comments.tsx");
    const { forgetAll } = await import("../../web/owner.ts");

    const surface = {
      isProse: false,
      select: () => undefined,
      press: () => undefined,
      ranges: () => [],
      rect: () => undefined,
      about: () => ({ code: "const x = 1;", on: "line 1" }),
    };
    const emptyMessage: ReadonlyArray<never> = [];
    const comments = {
      message: {
        message: () => emptyMessage,
        watch: () => () => {},
        replace: () => {},
      },
      add: () => {},
      toMessage: undefined,
    };

    let current: ReturnType<typeof useComments> | undefined;
    function Probe() {
      const value = useComments("file-1", surface, comments);
      useLayoutEffect(() => {
        current = value;
      });
      return null;
    }

    const container = document.createElement("div");
    let root = createRoot(container);
    await act(() => root.render(createElement(Probe)));

    await act(() => {
      current?.write({
        place: { start: 0, end: 5 },
        code: "const",
        on: "line 1",
        text: "secret draft comment",
      });
    });
    expect(current?.writing?.text).toBe("secret draft comment");

    // Remounting while still signed in restores the unfinished comment.
    await act(() => root.unmount());
    root = createRoot(container);
    await act(() => root.render(createElement(Probe)));
    expect(current?.writing?.text).toBe("secret draft comment");
    await act(() => root.unmount());

    // Signing out triggers onDeparture and clears the module-level unfinished Map.
    forgetAll();

    root = createRoot(container);
    await act(() => root.render(createElement(Probe)));
    expect(current?.writing).toBeUndefined();
    await act(() => root.unmount());
  });
});
