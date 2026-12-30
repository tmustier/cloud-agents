import { note } from "./note.ts";

// agent-default (not a user rule): 2026-12-30 — how long nothing is heard of a finger before what it left midway goes back.
const STILL_MS = 2000;

/**
 * Puts back what a finger holds midway once nothing was heard of it for a while, as iOS at times says nothing of a
 * lift. The finger may also only rest, so the drag goes on: with its next move it has hold again.
 */
export class Stillness {
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** Has `putBack` run unless this is told of the finger again. */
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
