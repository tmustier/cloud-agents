import { followWorkspace } from "./workspace.ts";

let stop: (() => void) | undefined;
let wanted = false;

/** Records what happens in the page while its reader has that on. Its code only comes then. */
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
}
