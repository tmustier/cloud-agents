import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { LASTS_MS, RENEW_AFTER_MS } from "./keep-warm";
import type { Answered } from "./miss-counter";
import { formatError } from "./parse";

const ID = "keep-warm";

export type WarmHost = {
  last: () => Answered | undefined;
  pays: (renewals: number) => Promise<boolean>;
  renew: () => Promise<boolean>;
};

export class KeepWarm extends LifecycleCapability {
  readonly #host: WarmHost;

  constructor(host: WarmHost) {
    super("cloud-agent-keep-warm");
    this.#host = host;
  }

  async arm(): Promise<void> {
    const last = this.#host.last();
    const jobs = this.lifecycleServices?.jobs;
    if (last?.provider !== "anthropic" || jobs === undefined || jobs.get(ID) !== undefined) {
      return;
    }
    await jobs.push({ id: ID, fn: "renew", time: last.at + RENEW_AFTER_MS, singleflight: true });
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    const last = this.#host.last();
    if (last?.provider !== "anthropic") {
      return undefined;
    }
    const now = Date.now();
    const due = last.at + RENEW_AFTER_MS;
    if (now < due) {
      return { rescheduleAt: due };
    }
    if (now - last.at >= LASTS_MS) {
      return undefined;
    }
    const renewals = Math.round((last.at - (last.restedAt ?? last.at)) / RENEW_AFTER_MS);
    return (await this.#host.pays(renewals)) && (await this.#host.renew())
      ? { rescheduleAt: Date.now() + RENEW_AFTER_MS }
      : undefined;
  }

  onJobError(_context: LifecycleJobContext, error: unknown): LifecycleJobOutcome {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "keep_warm_failed", error: formatError(error) }));
    return undefined;
  }
}
