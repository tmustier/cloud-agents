import { expect, it } from "vite-plus/test";
import { askView } from "../src/ask-view.ts";
import { viewOfApproval } from "../web/approval-view.ts";

it("draws a card as the Worker says, so that a page loaded before a release shows a tool it doesn't know", () => {
  const call = { tool: "tool_of_a_later_release", arguments: { edits: [{ new: "- **One.**" }] } };
  const view = { title: "Change the text?", fields: [], body: "**Add**\n\n- **One.**" };
  expect(viewOfApproval({ ...call, view })).toBe(view);
  expect(viewOfApproval(call)).toEqual(askView(call.tool, call.arguments));
  expect(viewOfApproval(call).fields).toEqual([
    { name: "Edits", value: expect.stringContaining('"new"') },
  ]);
});
