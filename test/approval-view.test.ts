import { expect, it } from "vite-plus/test";
import { askLines, askView, readable, unmarked } from "../src/ask-view.ts";
import { viewOfApproval } from "../web/approval-view.ts";

it("draws a card as the Worker says, so that a page loaded before a release shows a tool it doesn't know", () => {
  const call = { tool: "tool_of_a_later_release", arguments: { edits: [{ new: "- **One.**" }] } };
  const view = { title: "Change the text?", fields: [], body: "**Add**\n\n- **One.**" };
  expect(viewOfApproval({ ...call, view })).toBe(view);
  expect(viewOfApproval(call)).toEqual(askView(call.tool, call.arguments));
});

it("prints the arguments of a tool without a card of its own as text, not as JSON", () => {
  const said = 'After a bug: "find them all".\n- **Finish it.**';
  expect(readable([{ new: said }])).toBe(
    `New:\n  After a bug: "find them all".\n  - **Finish it.**`,
  );
  expect(readable({ to: ["a@b.c", "d@e.f"], count: 2, nested: { on: true } })).toBe(
    "To: a@b.c, d@e.f\nCount: 2\nNested:\n  On: true",
  );
  expect(readable([{ id: 1 }, { id: 2 }])).toBe("Id: 1\nId: 2");
  expect(readable("as it is")).toBe("as it is");
  expect(askView("some__tool", { edits: [{ new: said }] }).fields).toEqual([
    { name: "Edits", value: readable([{ new: said }]) },
  ]);
});

it("reads Markdown as plain text where nothing draws it, as in Slack", () => {
  expect(unmarked('- **Fix the class.** "2 * 3 * 4" and *so* on\n  - __deep__\n* last')).toBe(
    '• Fix the class. "2 * 3 * 4" and so on\n  • deep\n• last',
  );
  const view = askView("how_owner_decides", { edits: [{ new: "- **One.** two" }] });
  expect(askLines(view)).toBe("Add:\n• One. two");
  expect(view.rich).toBe("**Add**\n\n- **One.** two");
});
