import { expect, it } from "vite-plus/test";
import { repliesAt, settledEntry } from "../web/settled.ts";

const known = { entries: [{ id: 11 }, { id: 12 }] };
const idle = { busy: false, queued: [] };

it("counts a chat as read only when it is at rest and connected", () => {
  expect(settledEntry(known, idle, false)).toBe(12);
  expect(settledEntry(known, idle, true)).toBeUndefined();
  expect(settledEntry(known, { ...idle, busy: true }, false)).toBeUndefined();
  const queued = [{ id: 1, text: "next", steer: false }];
  expect(settledEntry(known, { ...idle, queued }, false)).toBeUndefined();
  expect(settledEntry(known, undefined, false)).toBeUndefined();
});

it("offers replies only to the answer the chat shows", () => {
  const agent = { replies: ["Yes", "No"], saidThrough: 12 };
  expect(repliesAt(12, agent)).toEqual(["Yes", "No"]);
  expect(repliesAt(16, agent)).toEqual([]);
  expect(
    repliesAt(16, agent, [
      { id: 12, role: "assistant" },
      { id: 16, role: "summary" },
    ]),
  ).toEqual(["Yes", "No"]);
  expect(
    repliesAt(16, agent, [
      { id: 12, role: "assistant" },
      { id: 14, role: "reset" },
      { id: 16, role: "summary" },
    ]),
  ).toEqual([]);
  expect(repliesAt(8, agent)).toEqual([]);
  expect(repliesAt(undefined, agent)).toEqual([]);
  expect(repliesAt(undefined, { replies: ["Yes"] })).toEqual([]);
});
