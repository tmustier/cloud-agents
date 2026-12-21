---- MODULE AgentOrchestration ----
EXTENDS Naturals

CONSTANTS WaitMode \* TRUE for wait:true signal, FALSE for async child_result message

VARIABLES
  \* Parent tool state: "idle" | "spawning" | "parked" | "returned" | "woken_by_msg"
  parentState,
  \* Control registry: 0 = not registered, 1 = registered for requestId
  spawnCount,
  \* Child execution state: "absent" | "running" | "done" | "failed" | "aborted"
  childState,
  \* Child pending_replies row: "none" | "pending" | "delivered"
  replyRow,
  \* Sync job queued on child DO
  syncQueued,
  \* Parent signal/message received count (must be at most 1!)
  parentSignals,
  parentMessages

vars == <<parentState, spawnCount, childState, replyRow, syncQueued, parentSignals, parentMessages>>

Init ==
  /\ parentState = "idle"
  /\ spawnCount = 0
  /\ childState = "absent"
  /\ replyRow = "none"
  /\ syncQueued = FALSE
  /\ parentSignals = 0
  /\ parentMessages = 0

\* Parent executes agent_start (can replay after crash before parking/returning!)
\* Control deduplicates by requestId; child.start() deduplicates by operationId.
ParentStart ==
  /\ parentState \in {"idle", "spawning"}
  /\ spawnCount' = IF spawnCount = 0 THEN 1 ELSE spawnCount
  /\ childState' = IF childState = "absent" THEN "running" ELSE childState
  /\ replyRow' = IF replyRow = "none" THEN "pending" ELSE replyRow
  /\ syncQueued' = IF replyRow = "pending" /\ childState \in {"done", "failed", "aborted"} THEN TRUE ELSE syncQueued
  /\ parentState' = "spawning"
  /\ UNCHANGED <<parentSignals, parentMessages>>

\* Parent finishes agent_start tool call (parks if WaitMode, returns immediately if async)
ParentParkOrReturn ==
  /\ parentState = "spawning"
  /\ IF WaitMode
     THEN IF parentSignals > 0
          THEN parentState' = "returned"
          ELSE parentState' = "parked"
     ELSE parentState' = "returned"
  /\ UNCHANGED <<spawnCount, childState, replyRow, syncQueued, parentSignals, parentMessages>>

\* Child settles into done, failed, or aborted; onWake triggers sync job
ChildSettles(outcome) ==
  /\ childState = "running"
  /\ outcome \in {"done", "failed", "aborted"}
  /\ childState' = outcome
  /\ syncQueued' = TRUE
  /\ UNCHANGED <<parentState, spawnCount, replyRow, parentSignals, parentMessages>>

\* Sync job runs and delivers settled reply to parent (idempotent by signalKey or operationId)
DeliverReply ==
  /\ syncQueued
  /\ childState \in {"done", "failed", "aborted"}
  /\ replyRow = "pending"
  /\ IF WaitMode
     THEN /\ parentSignals' = IF parentSignals = 0 THEN 1 ELSE parentSignals
          /\ parentMessages' = parentMessages
          /\ parentState' = IF parentState = "parked" THEN "returned" ELSE parentState
     ELSE /\ parentMessages' = IF parentMessages = 0 THEN 1 ELSE parentMessages
          /\ parentSignals' = parentSignals
          /\ parentState' = IF parentState = "returned" THEN "woken_by_msg" ELSE parentState
  /\ replyRow' = "delivered"
  /\ syncQueued' = FALSE
  /\ UNCHANGED <<spawnCount, childState>>

\* Transient RPC failure during DeliverReply: replyRow stays "pending", syncQueued stays TRUE (Lifecycle retries!)
DeliverReplyFails ==
  /\ syncQueued
  /\ childState \in {"done", "failed", "aborted"}
  /\ replyRow = "pending"
  /\ syncQueued' = TRUE
  /\ UNCHANGED <<parentState, spawnCount, childState, replyRow, parentSignals, parentMessages>>

\* Parent wakes from park if signal arrived before park committed
ParentWakeFromPark ==
  /\ parentState = "parked"
  /\ parentSignals > 0
  /\ parentState' = "returned"
  /\ UNCHANGED <<spawnCount, childState, replyRow, syncQueued, parentSignals, parentMessages>>

Next ==
  \/ ParentStart
  \/ ParentParkOrReturn
  \/ ChildSettles("done")
  \/ ChildSettles("failed")
  \/ ChildSettles("aborted")
  \/ DeliverReply
  \/ DeliverReplyFails
  \/ ParentWakeFromPark

Fairness ==
  /\ WF_vars(ParentParkOrReturn)
  /\ WF_vars(DeliverReply)
  /\ WF_vars(ParentWakeFromPark)

Spec == Init /\ [][Next]_vars /\ Fairness

NoDuplicateSpawn == spawnCount <= 1
AtMostOneDelivery == parentSignals <= 1 /\ parentMessages <= 1
EventuallyNotified ==
  (childState \in {"done", "failed", "aborted"}) ~>
    (IF WaitMode THEN parentSignals = 1 /\ parentState = "returned" ELSE parentMessages = 1)
====
