import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import { nextAlert, sendDueAlert } from "./approval-alert";
import type { ApprovalNotice } from "./approval-alert";
import type { Delivery } from "./owner-message";
import type { Sql } from "./sql";

const ALERT = "approval-alert";

/** Wakes Control for a first delivery even if no agent or device contacts it again. */
export class ApprovalAlertJobs extends LifecycleCapability {
  readonly #sql: Sql;
  readonly #send: (notice: ApprovalNotice) => Promise<Delivery>;

  constructor(sql: Sql, send: (notice: ApprovalNotice) => Promise<Delivery>) {
    super(ALERT);
    this.#sql = sql;
    this.#send = send;
  }

  override onStart(): Promise<void> {
    return this.arm();
  }

  async arm(newRequest = false): Promise<void> {
    const now = Date.now();
    const next = newRequest ? now : nextAlert(this.#sql, now);
    const jobs = this.lifecycle.jobs;
    if (next !== undefined && (newRequest || (jobs.get(ALERT)?.time ?? Infinity) > next)) {
      await jobs.push({ id: ALERT, fn: ALERT, time: Math.max(now, next), singleflight: true });
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    await sendDueAlert(this.#sql, this.#send);
    const next = nextAlert(this.#sql, Date.now());
    return next === undefined ? undefined : { rescheduleAt: Math.max(next, Date.now()) };
  }
}
