import { describe, expect, it } from "vite-plus/test";
import {
  approvalOutcomeOf,
  approvalPhaseOf,
  decisionKindOf,
  decisionOutcomeOf,
  transitionApproval,
} from "../src/approvals.ts";
import type { ApprovalDecision, ApprovalEvent, ApprovalPhase } from "../src/approvals.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

const allowDecision = (at = 10): ApprovalDecision => ({ allow: true, at });
const refuseDecision = (at = 10, reason = "no"): ApprovalDecision => ({
  allow: false,
  reason,
  at,
});
const editDecision = (at = 10): ApprovalDecision => ({
  allow: true,
  edit: { subject: "Updated" },
  at,
});

describe("ApprovalPhase projection and transitions", () => {
  it("projects every persisted state into a mutually exclusive phase", () => {
    expect(approvalPhaseOf({ until: 100 }, 50)).toEqual({ kind: "pending", until: 100 });
    expect(approvalPhaseOf({ until: 100 }, 100)).toEqual({ kind: "expired", until: 100 });
    expect(approvalPhaseOf({ until: 100, decision: allowDecision(20) }, 50)).toEqual({
      kind: "decided",
      decision: allowDecision(20),
      until: 100,
    });
    expect(approvalPhaseOf({ until: 100, decision: allowDecision(20) }, 100)).toEqual({
      kind: "expired",
      until: 100,
      decision: allowDecision(20),
    });
    expect(
      approvalPhaseOf({ until: 100, decision: allowDecision(20), deliveredAt: 30 }, 200),
    ).toEqual({
      kind: "delivered",
      decision: allowDecision(20),
      deliveredAt: 30,
    });
    expect(
      approvalPhaseOf({ until: 100, decision: refuseDecision(20), withdrawnAt: 25 }, 50),
    ).toEqual({
      kind: "withdrawn",
      withdrawnAt: 25,
      decision: refuseDecision(20),
    });
    // Delivered without a decision is treated as non-delivered (illegal state guarded out).
    expect(approvalPhaseOf({ until: 100, deliveredAt: 30 }, 50)).toEqual({
      kind: "pending",
      until: 100,
    });
  });

  it("enforces idempotency, conflict detection, and terminal delivery/withdrawal rules", () => {
    const pending: ApprovalPhase = { kind: "pending", until: 100 };

    const decided = transitionApproval(pending, {
      kind: "decide",
      decision: allowDecision(10),
      now: 10,
    });
    expect(decided).toEqual({
      ok: true,
      phase: { kind: "decided", decision: allowDecision(10), until: 100 },
      changed: true,
    });
    if (!decided.ok) {
      return;
    }

    // Same decision is idempotent.
    expect(
      transitionApproval(decided.phase, {
        kind: "decide",
        decision: allowDecision(12),
        now: 12,
      }),
    ).toEqual({ ok: true, phase: decided.phase, changed: false });

    // Conflicting allow or different edit is rejected.
    expect(
      transitionApproval(decided.phase, {
        kind: "decide",
        decision: refuseDecision(12),
        now: 12,
      }),
    ).toEqual({ ok: false, reason: "This call was already approved" });
    expect(
      transitionApproval(decided.phase, {
        kind: "decide",
        decision: editDecision(12),
        now: 12,
      }),
    ).toEqual({ ok: false, reason: "This call was already approved without edits." });

    // Deliver transitions decided -> delivered and blocks subsequent withdrawal.
    const delivered = transitionApproval(decided.phase, { kind: "deliver", at: 20 });
    expect(delivered).toEqual({
      ok: true,
      phase: { kind: "delivered", decision: allowDecision(10), deliveredAt: 20 },
      changed: true,
    });
    if (!delivered.ok) {
      return;
    }
    expect(transitionApproval(delivered.phase, { kind: "closeUndelivered", at: 30 })).toEqual({
      ok: true,
      phase: delivered.phase,
      changed: false,
    });

    // Receipt confirmation after expiry still settles to delivered.
    const expiredDecided: ApprovalPhase = {
      kind: "expired",
      until: 100,
      decision: allowDecision(10),
    };
    expect(transitionApproval(expiredDecided, { kind: "deliver", at: 150 })).toEqual({
      ok: true,
      phase: { kind: "delivered", decision: allowDecision(10), deliveredAt: 150 },
      changed: true,
    });

    // Undecided or withdrawn cannot be marked delivered.
    expect(transitionApproval(pending, { kind: "deliver", at: 20 }).ok).toBe(false);
    expect(
      transitionApproval({ kind: "withdrawn", withdrawnAt: 15 }, { kind: "deliver", at: 20 }).ok,
    ).toBe(false);
  });

  it("maps decisions and phases to public outcomes", () => {
    expect(decisionKindOf(allowDecision())).toBe("allow");
    expect(decisionKindOf(refuseDecision())).toBe("refuse");
    expect(decisionKindOf({ allow: false, wrote: true, at: 1 })).toBe("overtaken");
    expect(decisionOutcomeOf(allowDecision())).toBe("approved");
    expect(decisionOutcomeOf(editDecision())).toBe("edited");
    expect(decisionOutcomeOf(refuseDecision())).toBe("refused");
    expect(decisionOutcomeOf({ allow: false, wrote: true, at: 1 })).toBe("overtaken");

    expect(approvalOutcomeOf({ kind: "pending", until: 100 })).toBeUndefined();
    expect(approvalOutcomeOf({ kind: "expired", until: 100 })).toEqual({
      outcome: "expired",
      at: 100,
    });
    expect(
      approvalOutcomeOf({ kind: "withdrawn", withdrawnAt: 42, decision: allowDecision(10) }),
    ).toEqual({
      outcome: "withdrawn",
      at: 42,
    });
  });

  it("preserves ApprovalLifecycle invariants across arbitrary event sequences", async () => {
    const eventArb: fc.Arbitrary<ApprovalEvent> = fc.oneof(
      fc
        .record({ allow: fc.boolean(), now: fc.integer({ min: 0, max: 200 }) })
        .map(({ allow, now }) => ({
          kind: "decide" as const,
          decision: { allow, at: now },
          now,
        })),
      fc.integer({ min: 0, max: 200 }).map((at) => ({ kind: "overtake" as const, at })),
      fc.integer({ min: 0, max: 200 }).map((at) => ({ kind: "deliver" as const, at })),
      fc.integer({ min: 0, max: 200 }).map((at) => ({ kind: "withdrawOpen" as const, at })),
      fc.integer({ min: 0, max: 200 }).map((at) => ({ kind: "closeUndelivered" as const, at })),
      fc.integer({ min: 0, max: 200 }).map((now) => ({ kind: "expire" as const, now })),
    );

    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 25 }), (events) => {
        let phase: ApprovalPhase = { kind: "pending", until: 100 };
        let committedDecision: ApprovalDecision | undefined;
        let wasDelivered = false;
        let wasWithdrawn = false;

        for (const event of events) {
          const result = transitionApproval(phase, event);
          if (!result.ok) {
            continue;
          }
          phase = result.phase;
          if (phase.kind === "delivered") {
            expect(wasWithdrawn).toBe(false);
            wasDelivered = true;
          }
          if (phase.kind === "withdrawn") {
            expect(wasDelivered).toBe(false);
            wasWithdrawn = true;
          }
          const currentDecision =
            phase.kind === "decided" || phase.kind === "delivered"
              ? phase.decision
              : phase.kind === "withdrawn" || phase.kind === "expired"
                ? phase.decision
                : undefined;
          if (committedDecision !== undefined) {
            expect(currentDecision).toEqual(committedDecision);
          } else if (currentDecision !== undefined) {
            committedDecision = currentDecision;
          }
        }
      }),
    );
  });

  it("guards SQLite transitions in Control against illegal delivered/withdrawn combinations", async () => {
    const env = fake<Env>({
      OWNER: "ada",
      TIME_ZONE: "UTC",
      DOMAIN: "",
      PORTAL_DOMAIN: "",
      API_TOKEN: "test",
    });
    const control = new Control(nodeState("control"), env);
    control.spawnAgent({
      id: "a",
      owner: "ada",
      requester: "ada",
      name: "test",
      model: "faux",
      task: "send",
    });
    const ask = {
      owner: "ada",
      requester: "ada",
      taskId: "1",
      key: "ab".repeat(32),
      tool: "send",
      argumentsJson: "{}",
      until: Date.now() + 60_000,
    };
    await control.requestApproval("a", ask);

    // Marking an undecided approval as delivered is a no-op.
    control.markApprovalDelivered("a", ask.taskId, ask.key);
    expect(control.approvals(false)[0]?.deliveredAt).toBeUndefined();

    // Withdrawing prevents subsequent delivery.
    control.withdrawApprovals("a", [ask.taskId], "idle");
    const withdrawnAt = control.approvals(false)[0]?.withdrawnAt;
    expect(withdrawnAt).toBeDefined();
    control.markApprovalDelivered("a", ask.taskId, ask.key);
    expect(control.approvals(false)[0]?.deliveredAt).toBeUndefined();

    // Repeated closeUndelivered preserves original withdrawn_at and returns false.
    expect(control.closeUndelivered("a", ask.taskId, ask.key)).toBe(false);
    expect(control.approvals(false)[0]?.withdrawnAt).toBe(withdrawnAt);
  });
});
