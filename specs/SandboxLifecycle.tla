---- MODULE SandboxLifecycle ----
EXTENDS Naturals, FiniteSets

CONSTANTS Calls, MaxEpoch

VARIABLES
  containerRunning,
  starting,          \* TRUE while a single serialised #start() is running
  startEpoch,        \* epoch captured when #start() began
  epoch,             \* incremented by stop(); cancels any in-flight start
  connGen,           \* generation of #current connection (0 = none)
  activeCount,       \* in-flight calls on current connGen only
  stoppedByOwner,    \* TRUE after stop() finishes until a newer call starts
  callState,         \* "idle" | "waiting_start" | "running" | "done" | "aborted"
  callGen            \* connGen the call belongs to

vars == <<containerRunning, starting, startEpoch, epoch, connGen, activeCount, stoppedByOwner, callState, callGen>>

Init ==
  /\ containerRunning = FALSE
  /\ starting = FALSE
  /\ startEpoch = 0
  /\ epoch = 1
  /\ connGen = 0
  /\ activeCount = 0
  /\ stoppedByOwner = FALSE
  /\ callState = [c \in Calls |-> "idle"]
  /\ callGen = [c \in Calls |-> 0]

\* Call obtains TrackedConnection for current epoch and requests #start() if needed
BeginCall(c) ==
  /\ callState[c] = "idle"
  /\ LET nextGen == IF connGen = 0 THEN epoch ELSE connGen
     IN /\ connGen' = nextGen
        /\ callGen' = [callGen EXCEPT ![c] = nextGen]
        /\ activeCount' = activeCount + 1
        /\ stoppedByOwner' = FALSE
        /\ IF containerRunning
           THEN /\ callState' = [callState EXCEPT ![c] = "running"]
                /\ UNCHANGED <<starting, startEpoch>>
           ELSE IF starting
                THEN /\ callState' = [callState EXCEPT ![c] = "waiting_start"]
                     /\ UNCHANGED <<starting, startEpoch>>
                ELSE /\ callState' = [callState EXCEPT ![c] = "waiting_start"]
                     /\ starting' = TRUE
                     /\ startEpoch' = epoch
        /\ UNCHANGED <<containerRunning, epoch>>

\* Serialised #start() finishes intercept setup: only starts container if epoch still matches
FinishStart ==
  /\ starting
  /\ starting' = FALSE
  /\ IF startEpoch = epoch
     THEN /\ containerRunning' = TRUE
          /\ callState' = [c \in Calls |-> IF callState[c] = "waiting_start" /\ callGen[c] = epoch THEN "running" ELSE callState[c]]
     ELSE /\ containerRunning' = containerRunning
          /\ callState' = [c \in Calls |-> IF callState[c] = "waiting_start" /\ callGen[c] = startEpoch THEN "aborted" ELSE callState[c]]
  /\ UNCHANGED <<startEpoch, epoch, connGen, activeCount, stoppedByOwner, callGen>>

\* Call finishes; only decrements activeCount if its generation is still #current
FinishCall(c) ==
  /\ callState[c] \in {"running", "aborted"}
  /\ callState' = [callState EXCEPT ![c] = "done"]
  /\ activeCount' = IF callGen[c] = connGen /\ activeCount > 0 THEN activeCount - 1 ELSE activeCount
  /\ UNCHANGED <<containerRunning, starting, startEpoch, epoch, connGen, stoppedByOwner, callGen>>

\* Idle timer disconnects #current only when activeCount = 0
IdleDisconnect ==
  /\ connGen # 0
  /\ activeCount = 0
  /\ connGen' = 0
  /\ UNCHANGED <<containerRunning, starting, startEpoch, epoch, activeCount, stoppedByOwner, callState, callGen>>

\* Owner stop() increments epoch, disconnects #current, resets activeCount, awaits any in-flight start, destroys container
OwnerStop ==
  /\ epoch < MaxEpoch
  /\ ~starting
  /\ epoch' = epoch + 1
  /\ connGen' = 0
  /\ activeCount' = 0
  /\ containerRunning' = FALSE
  /\ stoppedByOwner' = TRUE
  /\ UNCHANGED <<starting, startEpoch, callState, callGen>>

\* Owner stop() initiated while #start() is in flight: bumps epoch first so FinishStart aborts instead of launching container
OwnerStopDuringStart ==
  /\ epoch < MaxEpoch
  /\ starting
  /\ startEpoch = epoch
  /\ epoch' = epoch + 1
  /\ connGen' = 0
  /\ activeCount' = 0
  /\ stoppedByOwner' = TRUE
  /\ UNCHANGED <<containerRunning, starting, startEpoch, callState, callGen>>

Next ==
  \/ FinishStart
  \/ IdleDisconnect
  \/ OwnerStop
  \/ OwnerStopDuringStart
  \/ \E c \in Calls : BeginCall(c) \/ FinishCall(c)

Spec == Init /\ [][Next]_vars

ActiveCountNonNegative == activeCount >= 0
ActiveMatchesCurrent ==
  activeCount = Cardinality({c \in Calls : callState[c] \in {"waiting_start", "running", "aborted"} /\ callGen[c] = connGen})
NoLeakedContainerAfterStop == stoppedByOwner => ~containerRunning
====
