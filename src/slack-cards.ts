import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import { SlackCardStore } from "./slack-card-store";
import type { SlackCall } from "./slack-card-store";
import type { SlackPostResult } from "./slack";
import type { Sql } from "./sql";
import { formatError } from "./parse";

const id = "slack-cards";
export class SlackCards extends LifecycleCapability {
  readonly #store: SlackCardStore;
  readonly #token: () => Promise<string | undefined>;
  readonly #wait: (work: Promise<void>) => void;
  constructor(
    sql: Sql,
    writers: ConstructorParameters<typeof SlackCardStore>[1],
    token: () => Promise<string | undefined>,
    wait: (work: Promise<void>) => void,
  ) {
    super(id);
    this.#store = new SlackCardStore(sql, writers);
    this.#token = token;
    this.#wait = wait;
  }
  keep(call: SlackCall, sent: SlackPostResult) {
    this.#store.keep(call, sent);
    this.changed();
  }
  changed() {
    this.#wait(this.#plan());
  }
  override async onStart() {
    await this.#plan();
  }
  async #plan() {
    try {
      const next = this.#store.next();
      if (next === undefined) {
        return;
      }
      const jobs = this.lifecycle.jobs;
      const current = jobs.get(id);
      const time = Math.max(next, Date.now());
      if (!current || current.time > time) {
        await jobs.push({ id, fn: id, time, singleflight: true });
      }
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "slack_cards_unplanned", error: formatError(error) }));
    }
  }
  async onJob(): Promise<LifecycleJobOutcome> {
    await this.#store.retireOne(this.#token, Date.now());
    const next = this.#store.next();
    return next === undefined ? undefined : { rescheduleAt: Math.max(next, Date.now()) };
  }
}
