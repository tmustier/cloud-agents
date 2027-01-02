import { always } from "@antithesishq/bombadil";
import type { Tree } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";
import type { Action, ActionTemplate } from "@antithesishq/bombadil/browser";
import { useThePage } from "./page.rules.ts";
import { isFingerPress } from "./press.ts";

function find(tree: Tree<ActionTemplate>, step: string): ActionTemplate | undefined {
  if ("branches" in tree) {
    for (const [, child] of tree.branches) {
      const action = find(child, step);
      if (action !== undefined) {
        return action;
      }
    }
  } else if (
    (tree.value === "Back" && step === "Going back") ||
    (tree.value === "Forward" && step === "Going forward") ||
    (tree.value === "Reload" && (step === "Reload" || step === "Reloading page"))
  ) {
    return tree.value;
  } else if (typeof tree.value === "object" && "SetViewport" in tree.value) {
    const { width, height } = tree.value.SetViewport;
    return step === `Setting viewport to ${width}x${height}` ? tree.value : undefined;
  } else if (typeof tree.value === "object" && "Custom" in tree.value) {
    const { name, args } = tree.value.Custom;
    if (
      args[0] === step ||
      `${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")})` === step
    ) {
      return tree.value;
    }
  }
  return undefined;
}

const complete = registerCustomAction("ReplayComplete", () => Promise.resolve());

// agent-default (not a user rule): 2027-01-02 — how many looks at the page a button that isn't there yet gets to come.
const LOOKS = 8;
/** Longer than `lasting` in `page.rules.ts` gives what is wrong to pass. */
const settle = registerCustomAction("Settle", async () => {
  await new Promise((resolve) => {
    setTimeout(resolve, 1200);
  });
});

/** These do nothing without what they name, so they are worth a wait. The others can be done anywhere. */
const NEEDS = new Set(["FingerPress", "FingerWrite", "WriteWords"]);

/** Stands for a step in what Bombadil says, which has no other way to be told. */
const missing = registerCustomAction("NotThere", (_document, _window, _step: string) =>
  Promise.resolve(),
);

/** Of what a trace has, the explorer never types by key. */
type Step = Exclude<Action, { TypeText: unknown }>;

/** How `find` knows an action that the page has to offer first. */
function wanted(action: Step): string | undefined {
  if (typeof action === "string") {
    return action === "Back" ? "Going back" : action === "Forward" ? "Going forward" : undefined;
  }
  if (!("Custom" in action) || !NEEDS.has(action.Custom.name)) {
    return undefined;
  }
  const { name, args } = action.Custom;
  return `${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;
}

const isOver = extract(
  ({ lastAction }) =>
    lastAction !== null &&
    typeof lastAction === "object" &&
    "Custom" in lastAction &&
    lastAction.Custom.name === "ReplayComplete",
);
/** Ends Bombadil, which has no action for that, with its `--exit-on-violation`. */
export const replayGoesOn = always(() => !isOver.current);

/**
 * The steps of a trace. Bombadil's own `--reproduce` ends at the first that the page doesn't offer at that moment, which
 * is a matter of milliseconds: three of four replays of one trace ended before half of it. Here a button has a moment to
 * come, and what never comes is named and left out.
 */
export function recorded(steps: ReadonlyArray<Step>) {
  const left = [...steps];
  const ending: Array<ActionTemplate> = ["Wait", settle(), "Wait", complete()];
  let looks = 0;
  return actions((): Array<ActionTemplate> => {
    const [action] = left;
    if (action !== undefined) {
      const name = wanted(action);
      const isThere = name === undefined || find(useThePage.generate(), name) !== undefined;
      if (!isThere && looks < LOOKS) {
        looks++;
        return ["Wait"];
      }
      left.shift();
      looks = 0;
      return [isThere ? action : missing(name)];
    }
    return [ending.shift() ?? "Wait"];
  });
}

/** Exact actions from a log, or the first available tap with a given label, in order. */
export function replay(steps: ReadonlyArray<string>) {
  const pressed = extract(({ lastAction, window }) => ({
    acted: lastAction !== null && lastAction !== "Wait",
    finger: isFingerPress(lastAction),
    landed: window.lastPress !== undefined,
    documentStarted: window.performance.timeOrigin,
  }));
  let next = 0;
  let previousDocument: number | undefined;
  return actions(() => {
    const { acted, finger, landed, documentStarted } = pressed.current;
    // A full navigation, even to the same URL after sign-in, replaces the window that recorded the press.
    const navigated = previousDocument !== undefined && previousDocument !== documentStarted;
    previousDocument = documentStarted;
    if (acted && (!finger || landed || navigated)) {
      next++;
    }
    if (next === steps.length) {
      next++;
      return [complete()];
    }
    const step = steps[next];
    return [step === undefined ? "Wait" : (find(useThePage.generate(), step) ?? "Wait")];
  });
}
