import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import type { BranchHead, LandingBook } from "./landing";

const LOOK = "look";
// agent-default (not a user rule): 2026-12-26 — how long one round of questions to GitHub may take before it counts as hung.
const HUNG_S = 10 * 60;

/** Control's part of following branches: it asks GitHub again when the next one is due. */
export class Landings extends LifecycleCapability {
  readonly book: LandingBook;

  constructor(book: LandingBook) {
    super("landings");
    this.book = book;
  }

  override async onStart(): Promise<void> {
    await this.#plan();
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    await this.book.look(Date.now());
    const next = this.book.nextLookAt();
    return next === undefined ? undefined : { rescheduleAt: Math.max(next, Date.now()) };
  }

  /** Takes what an agent's sandbox says, and asks GitHub about what is new in it. */
  async report(agentId: string, heads: ReadonlyArray<BranchHead>): Promise<void> {
    this.book.report(agentId, heads, Date.now());
    await this.book.look(Date.now());
    await this.#plan();
  }

  /** Plans the next look for when the next branch is due, in place of one planned before. */
  async #plan(): Promise<void> {
    const jobs = this.lifecycleServices?.jobs;
    const next = this.book.nextLookAt();
    if (jobs !== undefined && next !== undefined) {
      await jobs.push({
        id: LOOK,
        fn: LOOK,
        time: Math.max(next, Date.now()),
        singleflight: true,
        hungTimeoutSeconds: HUNG_S,
      });
    }
  }
}
