// agent-default (not a user rule): 2026-12-30 — allow for bursts, small fragments and CPU-expensive headers below 30 CPU seconds.
const WINDOW_BYTES = 64 * 1024 * 1024;
const WINDOW_MESSAGES = 2048;
const WINDOW_MS = 10_000;

/** All requests on this tunnel share one flow-control window in both directions. */
export class GuestBudget {
  readonly #renew: () => Promise<void>;
  #since = Date.now();
  #bytes = 0;
  #messages = 0;
  #pending?: Promise<void>;

  constructor(renew: () => Promise<void>) {
    this.#renew = renew;
  }

  consume(bytes: number): Promise<void> | undefined {
    if (this.#pending) {
      return this.#pending;
    }
    this.#bytes += bytes;
    this.#messages++;
    if (
      this.#bytes < WINDOW_BYTES &&
      this.#messages < WINDOW_MESSAGES &&
      Date.now() - this.#since < WINDOW_MS
    ) {
      return;
    }
    this.#pending = this.#renew().then(() => {
      this.#bytes = 0;
      this.#messages = 0;
      this.#since = Date.now();
      this.#pending = undefined;
    });
    return this.#pending;
  }
}
