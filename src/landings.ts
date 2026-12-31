import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import type { PullClosure } from "./github-watch";
import { planLook } from "./landing";
import type { BranchHead, LandingBook } from "./landing";
import { formatError } from "./parse";

/** Control's part of following branches: it asks GitHub again when the next one is due. */
export class Landings extends LifecycleCapability {
  readonly book: LandingBook;
  #looking: Promise<void> | undefined;

  constructor(book: LandingBook) {
    super("landings");
    this.book = book;
  }

  override async onStart(): Promise<void> {
    await this.#plan();
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    await this.#look();
    const next = this.book.nextLookAt();
    return next === undefined ? undefined : { rescheduleAt: Math.max(next, Date.now()) };
  }

  async closed(repo: string, number: number, closure: PullClosure): Promise<void> {
    if (this.book.closed(repo, number, closure)) {
      await this.#plan();
    }
  }

  /** Takes what an agent's sandbox says, and asks GitHub about what is new in it. */
  async report(agentId: string, heads: ReadonlyArray<BranchHead>): Promise<void> {
    this.book.report(agentId, heads, Date.now());
    await this.#look();
    await this.#plan();
  }

  async #look(): Promise<void> {
    if (this.#looking) {
      await this.#looking;
    }
    this.#looking ??= this.book.look(Date.now()).finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  /** A look that can't be planned must not keep Control from starting, or an agent's report from being kept. */
  async #plan(): Promise<void> {
    const jobs = this.lifecycleServices?.jobs;
    if (jobs === undefined) {
      return;
    }
    try {
      await planLook(jobs, this.book.nextLookAt(), Date.now());
    } catch (error: unknown) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "landings_unplanned", error: formatError(error) }));
    }
  }
}
