import { note } from "./note.ts";

// agent-default (not a user rule): 2026-12-30 — how long after a finger's last event what it left midway goes back.
const STILL_MS = 2000;

// iOS sometimes fires no event for a lift, so what a finger left midway is put back once there have been no events from
// it for a while. The finger may only be resting, so the drag goes on with its next move.
export class Stillness {
  #timer: ReturnType<typeof setTimeout> | undefined;

  moved(putBack: () => void): void {
    this.over();
    this.#timer = setTimeout(() => {
      note("lost lift", { by: "stillness" });
      putBack();
    }, STILL_MS);
  }

  over(): void {
    clearTimeout(this.#timer);
  }
}
