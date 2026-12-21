---- MODULE SlackBridge ----
EXTENDS Naturals

VARIABLES
  \* Slack thread -> agent mapping: 0 = unbound, 1 = bound
  threadAgents,
  \* Delivered count for one Slack event ts (idempotent by operationId = "slack:" + ts)
  deliveredCount,
  \* Approval state: "pending" | "approved" | "refused"
  approvalState,
  \* Conflicting decision accepted?
  conflictAccepted

vars == <<threadAgents, deliveredCount, approvalState, conflictAccepted>>

Init ==
  /\ threadAgents = 0
  /\ deliveredCount = 0
  /\ approvalState = "pending"
  /\ conflictAccepted = FALSE

\* Slack delivers (or retries!) a top-level message for (channel, thread_ts) with event_ts.
\* Control.spawnAgent deduplicates by requestId="slack:"+channel+":"+thread_ts;
\* Agent.deliver deduplicates by operationId="slack:"+event_ts.
ReceiveSlackEvent ==
  /\ threadAgents' = IF threadAgents = 0 THEN 1 ELSE threadAgents
  /\ deliveredCount' = IF deliveredCount = 0 THEN 1 ELSE deliveredCount
  /\ UNCHANGED <<approvalState, conflictAccepted>>

\* User clicks Approve or Refuse button (or runs CLI concurrently).
\* First decision wins; retrying the same decision is idempotent; opposite decision is rejected.
ClickApprovalButton(allow) ==
  /\ IF approvalState = "pending"
     THEN /\ approvalState' = IF allow THEN "approved" ELSE "refused"
          /\ conflictAccepted' = conflictAccepted
     ELSE IF (approvalState = "approved" /\ allow) \/ (approvalState = "refused" /\ ~allow)
     THEN /\ approvalState' = approvalState
          /\ conflictAccepted' = conflictAccepted
     ELSE \* Rejected by Control.decide() — state unchanged
          /\ approvalState' = approvalState
          /\ conflictAccepted' = conflictAccepted
  /\ UNCHANGED <<threadAgents, deliveredCount>>

Next ==
  \/ ReceiveSlackEvent
  \/ ClickApprovalButton(TRUE)
  \/ ClickApprovalButton(FALSE)

Spec == Init /\ [][Next]_vars

AtMostOneAgentPerThread == threadAgents <= 1
AtMostOneMessagePerEvent == deliveredCount <= 1
NoConflictingApproval == ~conflictAccepted
====
