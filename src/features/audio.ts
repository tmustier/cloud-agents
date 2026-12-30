import { readAudio } from "../audio";
import { defineFeature } from "./feature";

/** Agents listen to a recording on their machine, with a model that takes audio. */
export const audio = defineFeature({
  name: "audio",
  adds: ({ file }) => ({ tools: [readAudio(file)] }),
});
