import { expect, it } from "vite-plus/test";
import { archiveEnds, addedSince } from "../src/archive.ts";
import { lossOf, stopLabel } from "../web/archive.ts";

it("names what a press would end, across the family, including paused schedules and portals", () => {
  const parent = { id: "a", portals: [{ port: 8000 }] };
  const child = { id: "b", schedules: [{ id: "s", paused: true }], watches: ["url", "a second"] };
  const ends = archiveEnds([parent, child]);
  expect(lossOf(ends)).toBe("a schedule, 2 watches and a portal");
  expect(lossOf(archiveEnds([{ id: "a" }]))).toBe("");
  expect(addedSince(ends, archiveEnds([parent]))).toBe(false);
  expect(addedSince(ends, archiveEnds([child, parent]))).toBe(false);
  expect(addedSince(ends, archiveEnds([{ ...child, watches: ["different"] }]))).toBe(true);
  expect(addedSince(ends, archiveEnds([{ ...child, id: "new" }]))).toBe(true);
});

it("says how many other agents Stop reaches", () => {
  expect([0, 1, 5].map(stopLabel)).toEqual([
    "Stop this agent",
    "Stop it and its agent",
    "Stop it and its 5 agents",
  ]);
});
