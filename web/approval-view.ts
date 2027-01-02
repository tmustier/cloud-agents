import { askView } from "../src/ask-view.ts";
import type { AskView } from "../src/ask-view.ts";
import type { Approval } from "./api.ts";

/** What an approval card shows: the Worker's view of it, or this page's own of one that came without. */
export const viewOfApproval = ({
  view,
  tool,
  arguments: said,
  draft,
}: Pick<Approval, "view" | "tool" | "arguments" | "draft">): AskView =>
  view ?? askView(tool, said, draft);
