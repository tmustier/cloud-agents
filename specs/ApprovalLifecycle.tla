---- MODULE ApprovalLifecycle ----
EXTENDS Naturals

\* Control SQLite record, Agent KV signal receipt, Pi ToolTask state, and tool execution count.
VARIABLES decision, delivered, withdrawn, expired, task, receipt, execCount
vars == <<decision, delivered, withdrawn, expired, task, receipt, execCount>>

Init ==
  /\ decision = "none"
  /\ delivered = FALSE
  /\ withdrawn = FALSE
  /\ expired = FALSE
  /\ task = "parked"
  /\ receipt = FALSE
  /\ execCount = 0

\* Control commits the first decision; competing presses with the same allow are idempotent.
Decide(allow) ==
  /\ decision = "none" /\ ~withdrawn /\ ~expired
  /\ decision' = IF allow THEN "allow" ELSE "refuse"
  /\ UNCHANGED <<delivered, withdrawn, expired, task, receipt, execCount>>

\* Owner sends a message to the agent instead of deciding on the card.
Overtake ==
  /\ decision = "none" /\ ~withdrawn /\ ~expired
  /\ decision' = "overtaken"
  /\ UNCHANGED <<delivered, withdrawn, expired, task, receipt, execCount>>

\* Worker signals Pi. If the acknowledgement from Pi or Control is lost, the KV receipt stays pending.
\* Even when Control confirms immediately, Pi's asynchronous beforeTool wake may still write a receipt
\* that agent sync later confirms and clears.
DeliverSignal(ack) ==
  /\ decision # "none" /\ ~delivered /\ ~withdrawn /\ ~expired /\ task = "parked"
  /\ task' = IF decision = "allow" THEN "ran" ELSE "blocked"
  /\ execCount' = IF decision = "allow" THEN execCount + 1 ELSE execCount
  /\ delivered' = ack
  /\ receipt' \in (IF ack THEN BOOLEAN ELSE {TRUE})
  /\ UNCHANGED <<decision, withdrawn, expired>>

\* Agent sync or an owner retry press confirms a durable KV receipt with Control.
ConfirmReceipt(ack) ==
  /\ receipt
  /\ delivered' = IF ack THEN TRUE ELSE delivered
  /\ receipt' = ~ack
  /\ UNCHANGED <<decision, withdrawn, expired, task, execCount>>

\* Pi reopens before the signal arrives; requestApproval deduplicates and returns the committed decision.
ReopenRecover ==
  /\ decision # "none" /\ ~withdrawn /\ ~expired /\ task = "parked"
  /\ task' = IF decision = "allow" THEN "ran" ELSE "blocked"
  /\ execCount' = IF decision = "allow" THEN execCount + 1 ELSE execCount
  /\ delivered' = TRUE
  /\ UNCHANGED <<decision, withdrawn, expired, receipt>>

\* Stop / abort ends the parked tool task before a decision reaches Pi.
AbortTask ==
  /\ task = "parked"
  /\ task' = "aborted"
  /\ UNCHANGED <<decision, delivered, withdrawn, expired, receipt, execCount>>

\* Agent reports a closed task for an undecided approval; Control marks it withdrawn.
WithdrawOpen ==
  /\ task = "aborted" /\ decision = "none" /\ ~withdrawn /\ ~expired
  /\ withdrawn' = TRUE
  /\ UNCHANGED <<decision, delivered, expired, task, receipt, execCount>>

\* Worker gets "closed" from Agent without a KV receipt; Control withdraws only if not already delivered.
CloseUndelivered ==
  /\ decision # "none" /\ ~withdrawn /\ task # "parked" /\ ~receipt
  /\ withdrawn' = ~delivered
  /\ UNCHANGED <<decision, delivered, expired, task, receipt, execCount>>

\* Deadline expires: a still-parked task wakes with expired and blocks; an already settled task stays settled.
Expire ==
  /\ ~expired
  /\ expired' = TRUE
  /\ task' = IF task = "parked" THEN "expired" ELSE task
  /\ UNCHANGED <<decision, delivered, withdrawn, receipt, execCount>>

Next ==
  \/ \E allow \in BOOLEAN : Decide(allow)
  \/ Overtake
  \/ \E ack \in BOOLEAN : DeliverSignal(ack)
  \/ \E ack \in BOOLEAN : ConfirmReceipt(ack)
  \/ ReopenRecover
  \/ AbortTask
  \/ WithdrawOpen
  \/ CloseUndelivered
  \/ Expire

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(ConfirmReceipt(TRUE))
  /\ WF_vars(DeliverSignal(TRUE))
  /\ WF_vars(CloseUndelivered)
  /\ WF_vars(WithdrawOpen)

ExecutionSafety ==
  /\ execCount <= 1
  /\ (execCount > 0 => decision = "allow" /\ ~withdrawn /\ task = "ran")
  /\ (task = "ran" <=> execCount = 1)
  /\ (decision \in {"none", "refuse", "overtaken"} => execCount = 0)

ControlConsistency ==
  /\ ~(delivered /\ withdrawn)
  /\ (delivered => decision # "none")
  /\ (receipt => task \in {"ran", "blocked"} /\ decision # "none" /\ ~withdrawn)
  /\ (task \in {"ran", "blocked"} => delivered \/ receipt)
  /\ (task \in {"aborted", "expired"} => ~delivered /\ ~receipt /\ execCount = 0)

ReceiptsConfirm == receipt ~> (delivered /\ ~receipt)
DecidedSettles == (decision # "none") ~> (delivered \/ withdrawn \/ expired)
AbortedSettles == (task = "aborted") ~> (withdrawn \/ expired)
====
