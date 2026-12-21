---- MODULE ApprovalDelivery ----
EXTENDS Naturals

VARIABLES
  controlState,     \* "none" | "pending" | "decided_allow" | "decided_refuse"
  deliveredAt,      \* FALSE | TRUE
  agentState,       \* "idle" | "parked" | "approved" | "refused"
  httpInFlight      \* "none" | "allow" | "refuse"

vars == <<controlState, deliveredAt, agentState, httpInFlight>>

Init ==
  /\ controlState = "none"
  /\ deliveredAt = FALSE
  /\ agentState = "idle"
  /\ httpInFlight = "none"

\* Agent parks in beforeTool and calls Control.requestApproval().
\* If Control already has a decision (e.g. from an earlier crashed delivery), it returns it immediately!
ParkOrRecover ==
  /\ agentState \in {"idle", "parked"}
  /\ IF controlState = "none"
     THEN /\ controlState' = "pending"
          /\ agentState' = "parked"
          /\ UNCHANGED <<deliveredAt, httpInFlight>>
     ELSE IF controlState = "pending"
     THEN /\ agentState' = "parked"
          /\ UNCHANGED <<controlState, deliveredAt, httpInFlight>>
     ELSE /\ agentState' = IF controlState = "decided_allow" THEN "approved" ELSE "refused"
          /\ deliveredAt' = TRUE
          /\ UNCHANGED <<controlState, httpInFlight>>

\* User calls POST /approvals/:key -> Control.decide() commits decision (or allows idempotent retry if !deliveredAt and same allow).
ControlDecide(allow) ==
  /\ httpInFlight = "none"
  /\ \/ /\ controlState = "pending"
        /\ controlState' = IF allow THEN "decided_allow" ELSE "decided_refuse"
        /\ httpInFlight' = IF allow THEN "allow" ELSE "refuse"
     \/ /\ ~deliveredAt
        /\ controlState = (IF allow THEN "decided_allow" ELSE "decided_refuse")
        /\ controlState' = controlState
        /\ httpInFlight' = IF allow THEN "allow" ELSE "refuse"
  /\ UNCHANGED <<deliveredAt, agentState>>

\* HTTP handler delivers signal to Agent and marks deliveredAt in Control
DeliverToAgent ==
  /\ httpInFlight # "none"
  /\ IF agentState = "parked"
     THEN agentState' = IF httpInFlight = "allow" THEN "approved" ELSE "refused"
     ELSE agentState' = agentState
  /\ deliveredAt' = TRUE
  /\ httpInFlight' = "none"
  /\ UNCHANGED <<controlState>>

\* Worker/RPC drops between Control.decide and Agent.decide
CrashBeforeDeliver ==
  /\ httpInFlight # "none"
  /\ httpInFlight' = "none"
  /\ UNCHANGED <<controlState, deliveredAt, agentState>>

Next ==
  \/ ParkOrRecover
  \/ ControlDecide(TRUE)
  \/ ControlDecide(FALSE)
  \/ DeliverToAgent
  \/ CrashBeforeDeliver

\* Fairness: if a decision was recorded and not yet delivered, either retry or wake eventually delivers it
Fairness ==
  /\ WF_vars(DeliverToAgent)
  /\ WF_vars(ControlDecide(TRUE))
  /\ WF_vars(ControlDecide(FALSE))
  /\ WF_vars(ParkOrRecover)

Spec == Init /\ [][Next]_vars /\ Fairness

ConsistentDecision ==
  /\ (agentState = "approved" => controlState = "decided_allow")
  /\ (agentState = "refused" => controlState = "decided_refuse")

DeliveredMatchesAgent ==
  deliveredAt => agentState \in {"approved", "refused"}

EventuallyDelivered ==
  (controlState \in {"decided_allow", "decided_refuse"}) ~> (agentState \in {"approved", "refused"})
====
