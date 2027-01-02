import { section } from "@earendil-works/pi-durable";
import { defineFeature } from "./feature";

export const trackRecord = defineFeature({
  name: "track-record",
  adds: ({ agent, trackRecord: read }) =>
    agent.parentId === undefined
      ? { sections: [section("track-record", () => read())] }
      : undefined,
});
