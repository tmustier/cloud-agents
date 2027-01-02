import { readAudio } from "../audio";
import { defineFeature } from "./feature";

export const audio = defineFeature({
  name: "audio",
  adds: ({ file }) => ({ tools: [readAudio(file)] }),
});
