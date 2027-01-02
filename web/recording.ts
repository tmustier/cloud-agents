import { askWorkspace, followWorkspace } from "./workspace.ts";

// agent-default (not a user rule): 2026-12-30 — how long the page first has its connection to itself.
const ASK_MS = 2000;

let stop: (() => void) | undefined;
let wanted = false;

export function followRecording(): void {
  followWorkspace((workspace) => {
    const isOn = workspace?.me.recordsUse === true;
    if (isOn === wanted) {
      return;
    }
    wanted = isOn;
    stop?.();
    stop = undefined;
    if (isOn) {
      void import("./recorder.ts").then(
        ({ record }) => {
          if (wanted && stop === undefined) {
            stop = record();
          }
        },
        () => {
          wanted = false;
        },
      );
    }
  });
  setTimeout(askWorkspace, ASK_MS);
}
