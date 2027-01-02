import { pageUseTool } from "../page-use-tool";
import { defineFeature } from "./feature";

export const pageUse = defineFeature({
  name: "page-use",
  adds: ({ pageUse: read }) => ({ tools: [pageUseTool(read)] }),
});
