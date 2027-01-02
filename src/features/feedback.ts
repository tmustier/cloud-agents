import { feedbackTool } from "../feedback";
import { defineFeature } from "./feature";

export const feedback = defineFeature({
  name: "feedback",
  adds: ({ target }) => ({ tools: [feedbackTool(target)] }),
});
