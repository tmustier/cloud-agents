import { feedbackTool } from "../feedback";
import { defineFeature } from "./feature";

/** Agents report what got in their way, for the daily sorting of those reports. */
export const feedback = defineFeature({
  name: "feedback",
  adds: ({ target }) => ({ tools: [feedbackTool(target)] }),
});
