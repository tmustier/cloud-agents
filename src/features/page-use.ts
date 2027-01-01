import { pageUseTool } from "../page-use-tool";
import { defineFeature } from "./feature";

/** Agents see how their owner uses the web page, so that they can fit it to them. */
export const pageUse = defineFeature({
  name: "page-use",
  adds: ({ pageUse: read }) => ({ tools: [pageUseTool(read)] }),
});
