import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProjectImageStore } from "../src/project-images.ts";
import type { KeptProjectImage } from "../src/project-images.ts";
import { nodeSql } from "./node-sql.ts";

const HOUR = 60 * 60_000;
const NOW = Date.UTC(2027, 0, 1);

function setUp() {
  vi.useFakeTimers({ now: NOW });
  return new ProjectImageStore(nodeSql(new DatabaseSync(":memory:")));
}
afterEach(() => void vi.useRealTimers());

const of = (id: string, more: Partial<KeptProjectImage> = {}): KeptProjectImage => ({
  id,
  size: 1,
  commit: "abc",
  platform: "x86_64",
  repo: "me/shop",
  branch: "main",
  provider: "e2b",
  begunAt: Date.now(),
  savedAt: Date.now(),
  ...more,
});

it("gives a new agent its branch's latest image on its provider, or else the repository's", () => {
  const images = setUp();
  images.keep("a", of("first"), 0);
  images.keep("a", of("second"), 0);
  images.keep("a", of("fix", { branch: "fix" }), 0);
  images.keep("a", of("elsewhere", { provider: "sailbox" }), 0);
  images.keep("a", of("other", { repo: "me/other" }), 0);
  const taken = (branch: string, provider: "e2b" | "sailbox" | "cloudflare") =>
    images.take("b", "me/shop", branch, provider).image?.id;
  expect(taken("main", "e2b")).toBe("second");
  expect(taken("fix", "e2b")).toBe("fix");
  expect(taken("new", "e2b")).toBe("fix");
  expect(taken("main", "sailbox")).toBe("elsewhere");
  expect(taken("main", "cloudflare")).toBeUndefined();
  vi.setSystemTime(NOW + 72 * HOUR);
  expect(taken("main", "e2b")).toBeUndefined();
  expect(images.list()).toEqual([]);
});

it("does not keep what was being set up when its repository was forgotten", () => {
  const images = setUp();
  const { generation } = images.take("a", "me/shop", "main", "e2b");
  const { generation: other } = images.take("b", "me/other", "main", "e2b");
  images.forget("Me/Shop");
  expect(images.keep("a", of("one"), generation)).toBe(false);
  expect(images.keep("b", of("two", { repo: "me/other" }), other)).toBe(true);
  expect(images.forget()).toBe(1);
  expect(images.list()).toEqual([]);
  expect(images.keep("b", of("three", { repo: "me/other" }), other)).toBe(false);
});

it("lets go of an image once nobody would start from it and no agent's backups are on it", () => {
  const images = setUp();
  images.keep("maker", of("old"), 0);
  images.take("user", "me/shop", "main", "e2b");
  images.keep("maker", of("new"), 0);
  expect(images.unused()).toEqual([]);
  vi.setSystemTime(NOW + 1);
  images.release("maker", Date.now());
  expect(images.unused()).toEqual([]);
  const at = Date.now();
  images.release("user", at);
  expect(images.unused()).toEqual(["old"]);
  images.drop(["old"]);
  expect(images.list().map(({ id }) => id)).toEqual(["new"]);

  // It came back while its backups were being deleted.
  images.take("user", "me/shop", "main", "e2b");
  images.release("user", at);
  images.forget("me/shop");
  expect(images.unused()).toEqual([]);
  vi.setSystemTime(NOW + 2);
  images.release("user", Date.now());
  expect(images.unused()).toEqual(["new"]);
});
