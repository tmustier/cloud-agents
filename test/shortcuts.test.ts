import { expect, it } from "vite-plus/test";
import { mayAct, maySearch } from "../web/shortcuts.ts";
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
