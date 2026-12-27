import { expect, it } from "vite-plus/test";
import { mayAct, mayPress, maySearch, singleKeyOf } from "../web/shortcuts.ts";
import type { Focus } from "../web/shortcuts.ts";

it("keeps shortcuts away from what the keyboard is used for", () => {
  const may: Record<Focus, { act: boolean; search: boolean }> = {
    page: { act: true, search: true },
    "empty message": { act: true, search: true },
    message: { act: false, search: true },
    field: { act: false, search: true },
    dialog: { act: false, search: false },
    desktop: { act: false, search: false },
  };
  for (const focus of ["page", "empty message", "message", "field", "dialog", "desktop"] as const) {
    expect({ act: mayAct(focus), search: maySearch(focus) }, focus).toEqual(may[focus]);
  }
});

const press = (key: string, held = {}) =>
  singleKeyOf({ key, metaKey: false, ctrlKey: false, altKey: false, ...held }, [
    "next",
    "answer-2",
    "keys",
  ]);

it("takes a letter alone only where nothing would write it, and no key that is held with another", () => {
  expect(mayPress("page")).toBe(true);
  expect(mayPress("empty message")).toBe(false);
  expect(press("j")).toBe("next");
  expect(press("2")).toBe("answer-2");
  expect(press("?")).toBe("keys");
  expect(press("e")).toBeUndefined();
  expect(press("j", { ctrlKey: true })).toBeUndefined();
});
