---- MODULE AgentOrchestration ----
EXTENDS Naturals

VARIABLES waiting, children, inputs, outcome, pending, retry, retried, received, messages, signals, covered
vars == <<waiting, children, inputs, outcome, pending, retry, retried, received, messages, signals, covered>>

Init ==
  /\ waiting = FALSE
  /\ children = 0
  /\ inputs = 0
  /\ outcome = "absent"
  /\ pending = 0
  /\ retry = FALSE
  /\ retried = FALSE
  /\ received = {}
  /\ messages = 0
  /\ signals = 0
  /\ covered = 0

Start(wait) ==
  /\ children = 0
  /\ waiting' = wait
  /\ children' = 1
  /\ inputs' = 1
  /\ outcome' = "running"
  /\ pending' = 1
  /\ UNCHANGED <<retry, retried, received, messages, signals, covered>>

Replay == children > 0 /\ UNCHANGED vars

Steer ==
  /\ outcome = "running" /\ ~waiting /\ inputs = 1
  /\ inputs' = inputs + 1
  /\ pending' = pending + 1
  /\ UNCHANGED <<waiting, children, outcome, retry, retried, received, messages, signals, covered>>

Settle(result) ==
  /\ outcome = "running"
  /\ (result = "withdrawn" => inputs > 1)
  /\ outcome' = result
  /\ UNCHANGED <<waiting, children, inputs, pending, retry, retried, received, messages, signals, covered>>

\* Retry Now takes over an undelivered failure via a continuation before the parent is notified.
Continue ==
  /\ outcome \in {"aborted", "model_error"} /\ ~retried /\ received = {} /\ pending = inputs
  /\ outcome' = "running"
  /\ retried' = TRUE
  /\ retry' = TRUE
  /\ UNCHANGED <<waiting, children, inputs, pending, received, messages, signals, covered>>

Settled == {"done", "aborted", "model_error", "withdrawn"}
Ready == outcome \in Settled /\ pending > 0

RpcFailed ==
  /\ Ready
  /\ retry' = TRUE
  /\ UNCHANGED <<waiting, children, inputs, outcome, pending, retried, received, messages, signals, covered>>

\* A steer shares the answer id or the failed run id, unless Stop withdrew it before placement.
Shared == ~waiting /\ outcome \in {"done", "aborted", "model_error"}
Key == IF Shared THEN 0 ELSE pending
Batch == IF Shared THEN pending ELSE 1

Deliver(ack) ==
  /\ Ready
  /\ received' = received \cup {Key}
  /\ messages' = messages + (IF ~waiting /\ Key \notin received THEN 1 ELSE 0)
  /\ signals' = signals + (IF waiting /\ Key \notin received THEN 1 ELSE 0)
  /\ covered' = covered + (IF Key \notin received THEN Batch ELSE 0)
  /\ pending' = IF ack THEN pending - Batch ELSE pending
  /\ retry' = ~ack
  /\ UNCHANGED <<waiting, children, inputs, outcome, retried>>

Next ==
  \/ \E wait \in BOOLEAN : Start(wait)
  \/ Replay
  \/ Steer
  \/ \E result \in Settled : Settle(result)
  \/ Continue
  \/ RpcFailed
  \/ \E ack \in BOOLEAN : Deliver(ack)

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(\E result \in {"done", "aborted", "model_error"} : Settle(result))
  /\ WF_vars(Deliver(TRUE))

Expected == IF Shared THEN 1 ELSE inputs

OneReceiptPerAnswer ==
  /\ covered <= inputs
  /\ (IF waiting THEN messages = 0 ELSE signals = 0)
  /\ messages + signals <= Expected
  /\ pending = 0 => (covered = inputs /\ messages + signals = Expected)

EventuallyNotified == Ready ~> (pending = 0 /\ covered = inputs)
====
