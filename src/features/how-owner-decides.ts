import { howOwnerDecidesTool } from "../how-owner-decides";
import { defineFeature } from "./feature";

export const howOwnerDecides = defineFeature({
  name: "how-owner-decides",
  adds: ({ howOwnerDecides: text }) => ({ tools: [howOwnerDecidesTool(text)] }),
});
