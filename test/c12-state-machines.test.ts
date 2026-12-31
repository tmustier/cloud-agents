import { describe, expect, it, vi } from "vite-plus/test";
import type { WebSocketLike } from "@earendil-works/pi-roam/v1";
import { createRepoCache } from "../clients/pi-roam/cloud/cloud-sessions.ts";
import { shouldRefreshList } from "../clients/pi-roam/cloud/fresh-list.ts";
import { decideArchiveSync, decideListArchive } from "../clients/pi-roam/cloud/placements.ts";
import { PiConnections } from "../src/pi-session/connections.ts";

function fakeSocket(): WebSocketLike & { emit(type: "close" | "error"): void } {
  const listeners = new Map<string, Set<() => void>>();
  return {
    binaryType: "arraybuffer",
    readyState: 1,
    send() {},
    close() {},
    addEventListener(type: string, listener: (...args: Array<never>) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(() => listener());
    },
    removeEventListener() {},
    emit(type) {
      for (const fn of listeners.get(type) ?? []) {
        fn();
      }
    },
  };
}

describe("PiConnections state machine", () => {
  it("transitions idle -> opening -> open -> closing -> idle and deduplicates error+close", async () => {
    const connections = new PiConnections();
    expect(connections.state).toBe("idle");

    const openDeferred = Promise.withResolvers<{ close(): Promise<void> }>();
    const closeDeferred = Promise.withResolvers<void>();
    const close = vi.fn(() => closeDeferred.promise);
    const waitUntil = vi.fn();
    const socket = fakeSocket();

    const replacing = connections.replace(socket, () => openDeferred.promise, waitUntil);
    expect(connections.state).toBe("opening");

    openDeferred.resolve({ close });
    await replacing;
    expect(connections.state).toBe("open");

    socket.emit("error");
    socket.emit("close");
    expect(connections.state).toBe("closing");
    expect(close).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);

    closeDeferred.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(connections.state).toBe("idle");
  });

  it("closes connection if socket closes while opening", async () => {
    const connections = new PiConnections();
    const openDeferred = Promise.withResolvers<{ close(): Promise<void> }>();
    const close = vi.fn(async () => {});
    const waitUntil = vi.fn();
    const socket = fakeSocket();

    const replacing = connections.replace(socket, () => openDeferred.promise, waitUntil);
    expect(connections.state).toBe("opening");

    socket.emit("close");
    expect(connections.state).toBe("closing");
    expect(waitUntil).toHaveBeenCalledTimes(1);

    openDeferred.resolve({ close });
    await replacing;
    await waitUntil.mock.calls[0]?.[0];
    expect(close).toHaveBeenCalledTimes(1);
    expect(connections.state).toBe("idle");
  });

  it("serializes overlapping replacements and waits for previous close before opening next", async () => {
    const connections = new PiConnections();
    const events: Array<string> = [];
    const close1 = Promise.withResolvers<void>();
    const socket1 = fakeSocket();
    const socket2 = fakeSocket();

    await connections.replace(
      socket1,
      async () => {
        events.push("open1");
        return {
          close: async () => {
            events.push("close1:start");
            await close1.promise;
            events.push("close1:end");
          },
        };
      },
      () => {},
    );

    const replace2 = connections.replace(
      socket2,
      async () => {
        events.push("open2");
        return { close: async () => void events.push("close2") };
      },
      () => {},
    );
    await Promise.resolve();
    expect(events).toEqual(["open1", "close1:start"]);

    close1.resolve();
    await replace2;
    expect(events).toEqual(["open1", "close1:start", "close1:end", "open2"]);
    expect(connections.state).toBe("open");
  });

  it("returns to idle when open() rejects", async () => {
    const connections = new PiConnections();
    const socket = fakeSocket();
    await expect(
      connections.replace(
        socket,
        async () => {
          throw new Error("boom");
        },
        () => {},
      ),
    ).rejects.toThrow("boom");
    await Promise.resolve();
    expect(connections.state).toBe("idle");
  });
});

describe("createRepoCache", () => {
  it("does not let a stale rejected fetch wipe a newer cache entry", async () => {
    let time = 0;
    const cache = createRepoCache(() => time, 1000);
    const first = Promise.withResolvers<ReadonlyArray<string>>();
    const p1 = cache.get(() => first.promise);

    time = 2000;
    const p2 = cache.get(async () => ["org/repo"]);
    await expect(p2).resolves.toEqual(["org/repo"]);

    first.reject(new Error("stale timeout"));
    await expect(p1).rejects.toThrow("stale timeout");
    await Promise.resolve();

    const load3 = vi.fn(async () => ["org/other"]);
    await expect(cache.get(load3)).resolves.toEqual(["org/repo"]);
    expect(load3).not.toHaveBeenCalled();
  });
});

describe("placement 3-way archive sync decisions", () => {
  it("decides Pi -> Worker archive/restore only for cloud placements with changed archived flag", () => {
    expect(
      decideArchiveSync("s1", { at: "here", connection: "", agent: "", archived: false }, true),
    ).toEqual({ kind: "noop" });
    expect(
      decideArchiveSync(
        "s1",
        { at: "cloud", connection: "c1", agent: "a1", archived: false },
        false,
      ),
    ).toEqual({ kind: "noop" });
    expect(
      decideArchiveSync(
        "s1",
        { at: "cloud", connection: "c1", agent: "a1", archived: false },
        true,
      ),
    ).toEqual({ kind: "archive", agent: "a1" });
    expect(
      decideArchiveSync("s1", { at: "cloud", connection: "c1", agent: "", archived: true }, false),
    ).toEqual({ kind: "restore", agent: "s1" });
  });

  it("decides Worker -> Pi archive follow only when local placement did not concurrently change", () => {
    expect(decideListArchive(false, false, true)).toEqual({ kind: "follow", archived: true });
    expect(decideListArchive(true, true, false)).toEqual({ kind: "follow", archived: false });
    expect(decideListArchive(false, true, false)).toEqual({ kind: "noop" });
    expect(decideListArchive(false, false, false)).toEqual({ kind: "noop" });
  });
});

describe("shouldRefreshList", () => {
  it("scopes throttling per connection key or reader object", () => {
    const readerA = {};
    const readerB = {};
    expect(shouldRefreshList(readerA, 10_000, 2500)).toBe(true);
    expect(shouldRefreshList(readerA, 11_000, 2500)).toBe(false);
    expect(shouldRefreshList(readerB, 11_000, 2500)).toBe(true);
    expect(shouldRefreshList(readerA, 12_500, 2500)).toBe(true);

    expect(shouldRefreshList("conn-a", 20_000, 2500)).toBe(true);
    expect(shouldRefreshList("conn-b", 20_100, 2500)).toBe(true);
    expect(shouldRefreshList("conn-a", 21_000, 2500)).toBe(false);
  });
});
