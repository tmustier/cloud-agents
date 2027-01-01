import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { FocusPlace } from "../web/focus-place.ts";

describe("the place in Focus that a newer page takes over", () => {
  let placeIn: (text: string | null) => FocusPlace | undefined;
  beforeAll(async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: () => {} });
    ({ placeIn } = await import("../web/focus-place.ts"));
  });

  it("is what was kept", () => {
    const place = { looked: { key: "a/1", agentId: "a" }, passed: ["b/2"] };
    expect(placeIn(JSON.stringify(place))).toEqual(place);
  });

  it("is none where nothing, or something else, was kept", () => {
    for (const text of [
      null,
      "",
      "{",
      "null",
      "1",
      "{}",
      '{"looked":null}',
      '{"looked":{"key":1}}',
    ]) {
      expect(placeIn(text)).toBeUndefined();
    }
  });
});
