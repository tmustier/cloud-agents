import type { Tree } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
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

/** A saved trace can include the waits and end marker of a --press sequence. */
export function recorded() {
  return weighted([
    [1, useThePage],
    [1, actions(() => ["Wait", complete()])],
  ]);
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
