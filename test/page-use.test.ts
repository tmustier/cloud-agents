import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vite-plus/test";
import type { AppEvent } from "../src/app-events.ts";
import { PageUse, screenOf } from "../src/page-use.ts";
import { pageUseTool, windowOf } from "../src/page-use-tool.ts";
import { fake } from "./node-worker.ts";

const NOON = Date.parse("2027-01-02T12:00:00Z");
const s = (seconds: number) => NOON + seconds * 1000;
const tap = (at: number, path: string, control: string, more = {}): AppEvent => [
  s(at),
  "tapped",
  path,
  { control, on: "button", ...more },
];
const went = (at: number, from: string, to: string, by = "tap"): AppEvent => [
  s(at),
  "went",
  to,
  { from, by },
];

function report(events: ReadonlyArray<AppEvent>, more = {}): string {
  const use = new PageUse({ from: NOON, to: s(3600), ...more });
  use.addVisit({ device: "ios-1", events });
  return use.text();
}
const part = (text: string, title: string) =>
  text
    .split("\n\n")
    .find((one) => one.startsWith(`## ${title}`))
    ?.split("\n")
    .slice(1) ?? [];

const HOP: ReadonlyArray<AppEvent> = [
  [s(0), "opened", "/"],
  tap(2, "/", "agent-list/Item a"),
  went(2.1, "/", "/a/one"),
  [s(3), "swiped", "/a/one", { on: "div", by: [3, -200] }],
  [s(20), "swiped", "/a/one", { on: "div", by: [150, 4] }],
  went(20.1, "/a/one", "/", "swipe"),
  tap(22, "/", "agent-list/Item a"),
  went(22.1, "/", "/a/two"),
  tap(30, "/a/two", "message-box/MessageBox .send"),
  [s(30.4), "did", "/a/two", { what: "POST /agents/:id/messages" }],
];

const answer = async (message: string) => {
  const tool = pageUseTool(async () => {
    throw new Error(message);
  });
  return tool.execute({}, fake({}), BACKGROUND_CONTEXT);
};

describe("how the page is used", () => {
  it("names a screen by its address, without whose it is", () => {
    expect(
      ["/", "/a/0b1c", "/a/0b1c/changes", "/a/0b1c/portal/80", "/settings/models", "/x"].map(
        screenOf,
      ),
    ).toEqual(["threads", "chat", "chat/changes", "chat/portal", "models", "elsewhere"]);
  });

  it("tells a screen that is only passed through, and how each move came about", () => {
    const text = report(HOP);
    expect(part(text, "Passed through")).toEqual(["- chat → threads → chat: 1×"]);
    expect(part(text, "Ways between screens")).toContain(
      "- chat → threads: 1× (swipe 1), after 18 s",
    );
  });

  it("counts what a thing took since the page came up, whichever order its events came in", () => {
    const job =
      "- message-box/MessageBox .send ⇒ POST /agents/:id/messages: 1×, 30 s, 4 presses and 1 scrolls at the median, mostly threads → chat → threads → chat (100%)";
    expect(part(report(HOP), "What got done")).toEqual([job]);
    expect(part(report(HOP.toReversed()), "What got done")).toEqual([job]);
  });

  it("gives what was held for its undo to the press that decided it, not to the one it was sent at", () => {
    const text = report([
      [s(0), "opened", "/focus"],
      tap(4, "/focus", "focus-view/Card Archive"),
      [s(4.1), "decided", "/focus", { ms: 5000 }],
      tap(8.9, "/focus", "focus-view/Pager Next card"),
      [s(9.2), "did", "/focus", { what: "POST /agents/:id/archive" }],
      tap(20, "/focus", "focus-view/Card Archive"),
      [s(20.1), "decided", "/focus", { ms: 5000 }],
      tap(21, "/focus", "held/HeldPress Undo"),
      [s(21.1), "took back", "/focus"],
    ]);
    expect(part(text, "What got done").map((line) => line.split(":")[0])).toEqual([
      "- focus-view/Card Archive ⇒ can be undone first",
    ]);
    expect(part(text, "What took effect")).toEqual(["- POST /agents/:id/archive: 1×"]);
    expect(part(text, "Taken back")).toEqual(["- held/HeldPress Undo: 1×"]);
  });

  it("finds presses that lead nowhere, and what comes around one control", () => {
    const dead = { isUnheard: true };
    const text = report(
      [
        [s(0), "opened", "/"],
        tap(1, "/", "a/B Open"),
        tap(2, "/", "a/B Save", dead),
        tap(2.5, "/", "a/B Save", dead),
        tap(3, "/", "a/B Save"),
        tap(9, "/", "a/B Close"),
      ],
      { control: "B Save" },
    );
    expect(part(text, "Pressed without effect")).toEqual(["- a/B Save @ threads: 2×"]);
    expect(part(text, "Pressed 3 times")).toEqual(["- a/B Save @ threads: 1×"]);
    expect(part(text, "Just before")).toEqual(["- a/B Save: 2×", "- a/B Open: 1×"]);
    expect(part(text, "Just after")).toEqual(["- a/B Save: 2×", "- a/B Close: 1×"]);
  });

  it("counts no time while the page is away or nobody touches it", () => {
    const text = report([
      [s(0), "opened", "/"],
      [s(50), "put away", "/"],
      [s(600), "brought back", "/focus"],
      tap(610, "/focus", "a/B Open"),
      tap(900, "/focus", "a/B Open"),
    ]);
    expect(text).toContain("1 minutes in use, in 1 stretches of 50 s");
  });

  it("gives the reason when it can't be read, as just after a release", async () => {
    expect(await answer('The RPC receiver does not implement the method "pageUse".')).toMatchObject(
      { isError: true, output: [{ text: expect.stringContaining("for an hour") }] },
    );
    expect(await answer("No storage")).toMatchObject({
      output: [{ text: "The use of the page could not be read: No storage" }],
    });
  });

  it("looks at a week unless told otherwise, and refuses what is no time", () => {
    expect(windowOf({}, NOON)).toEqual({ from: NOON - 7 * 86_400_000, to: NOON });
    expect(windowOf({ from: "2027-01-02T00:00:00Z", most: 5 }, NOON)).toMatchObject({ most: 5 });
    for (const wrong of [{ from: "soon" }, { from: "2027-02-01" }, { most: 0 }, { control: "" }]) {
      expect(windowOf(wrong, NOON)).toBeUndefined();
    }
  });
});
