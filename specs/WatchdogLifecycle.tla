---- MODULE WatchdogLifecycle ----
EXTENDS Naturals

\* Models the Watchdog runner lifecycle (`dormant`, `watching`, `checking`) and durable
\* per-anchor budgets (`nudges <= 2`, `interrupted`, nudge cooldown, hung-tool priority,
\* failed-check backoff preserving call counts, and stale-anchor / abort isolation).
VARIABLES runner, anchor, nudges, interrupted, cooling,
          runMature, callsReady, intervalDue, hungBlocking,
          checkAnchor, checkMayNudge, checkObservedHung
vars == <<runner, anchor, nudges, interrupted, cooling,
          runMature, callsReady, intervalDue, hungBlocking,
          checkAnchor, checkMayNudge, checkObservedHung>>

Init ==
  /\ runner = "dormant"
  /\ anchor = 1
  /\ nudges = 0
  /\ interrupted = FALSE
  /\ cooling = FALSE
  /\ runMature = FALSE
  /\ callsReady = FALSE
  /\ intervalDue = FALSE
  /\ hungBlocking = FALSE
  /\ checkAnchor = 0
  /\ checkMayNudge = FALSE
  /\ checkObservedHung = FALSE

StartWatching ==
  /\ runner = "dormant"
  /\ runner' = "watching"
  /\ UNCHANGED <<anchor, nudges, interrupted, cooling,
                 runMature, callsReady, intervalDue, hungBlocking,
                 checkAnchor, checkMayNudge, checkObservedHung>>

\* Stopping the watchdog aborts any in-flight check without mutating durable anchor counters.
StopWatching ==
  /\ runner \in {"watching", "checking"}
  /\ runner' = "dormant"
  /\ checkAnchor' = 0
  /\ checkMayNudge' = FALSE
  /\ checkObservedHung' = FALSE
  /\ UNCHANGED <<anchor, nudges, interrupted, cooling,
                 runMature, callsReady, intervalDue, hungBlocking>>

\* A new user or agent message starts a fresh anchor and resets budgets; any in-flight check becomes stale.
NewMessage ==
  /\ anchor < 2
  /\ anchor' = anchor + 1
  /\ nudges' = 0
  /\ interrupted' = FALSE
  /\ cooling' = FALSE
  /\ runMature' = FALSE
  /\ callsReady' = FALSE
  /\ intervalDue' = FALSE
  /\ UNCHANGED <<runner, hungBlocking, checkAnchor, checkMayNudge, checkObservedHung>>

TickProgress(event) ==
  /\ \/ (event = "mature" /\ ~runMature /\ runMature' = TRUE
         /\ UNCHANGED <<callsReady, intervalDue, cooling, hungBlocking>>)
     \/ (event = "calls" /\ ~callsReady /\ callsReady' = TRUE
         /\ UNCHANGED <<runMature, intervalDue, cooling, hungBlocking>>)
     \/ (event = "interval" /\ ~intervalDue /\ intervalDue' = TRUE
         /\ UNCHANGED <<runMature, callsReady, cooling, hungBlocking>>)
     \/ (event = "cooldownExpired" /\ cooling /\ cooling' = FALSE
         /\ UNCHANGED <<runMature, callsReady, intervalDue, hungBlocking>>)
     \/ (event = "hungAppears" /\ ~hungBlocking /\ hungBlocking' = TRUE
         /\ UNCHANGED <<runMature, callsReady, intervalDue, cooling>>)
     \/ (event = "hungClears" /\ hungBlocking /\ hungBlocking' = FALSE
         /\ UNCHANGED <<runMature, callsReady, intervalDue, cooling>>)
  /\ UNCHANGED <<runner, anchor, nudges, interrupted,
                 checkAnchor, checkMayNudge, checkObservedHung>>

\* Eligible check starts: `mayNudge` enforces cooldown before asking the observer; `mayStop` stays exempt.
StartCheck ==
  /\ runner = "watching" /\ intervalDue
  /\ LET mayNudge == ~cooling /\ runMature /\ callsReady /\ nudges < 2
         mayStop == ~interrupted /\ hungBlocking
     IN /\ (mayNudge \/ mayStop)
        /\ runner' = "checking"
        /\ checkAnchor' = anchor
        /\ checkMayNudge' = mayNudge
        /\ checkObservedHung' = hungBlocking
        /\ UNCHANGED <<anchor, nudges, interrupted, cooling,
                       runMature, callsReady, intervalDue, hungBlocking>>

\* Observer error backs off `intervalDue` without zeroing `callsReady` (and leaves a newer anchor untouched).
CheckFailed ==
  /\ runner = "checking"
  /\ runner' = "watching"
  /\ intervalDue' = IF checkAnchor = anchor THEN FALSE ELSE intervalDue
  /\ checkAnchor' = 0
  /\ checkMayNudge' = FALSE
  /\ checkObservedHung' = FALSE
  /\ UNCHANGED <<anchor, nudges, interrupted, cooling,
                 runMature, callsReady, hungBlocking>>

\* Observer returns OK, STUCK, or HUNG; stale anchor or cleared hung tool is ignored.
CheckCompleted(verdict) ==
  /\ runner = "checking"
  /\ LET sameAnchor == checkAnchor = anchor
         doInterrupt == sameAnchor /\ verdict = "hung" /\ checkObservedHung /\ hungBlocking /\ ~interrupted
         doNudge == sameAnchor /\ verdict = "stuck" /\ ~cooling /\ checkMayNudge /\ nudges < 2
     IN /\ runner' = "watching"
        /\ intervalDue' = IF sameAnchor THEN FALSE ELSE intervalDue
        /\ callsReady' = IF sameAnchor THEN FALSE ELSE callsReady
        /\ interrupted' = IF doInterrupt THEN TRUE ELSE interrupted
        /\ nudges' = IF doNudge THEN nudges + 1 ELSE nudges
        /\ cooling' = IF doInterrupt \/ doNudge THEN TRUE ELSE cooling
        /\ hungBlocking' = IF doInterrupt THEN FALSE ELSE hungBlocking
        /\ checkAnchor' = 0
        /\ checkMayNudge' = FALSE
        /\ checkObservedHung' = FALSE
        /\ UNCHANGED <<anchor, runMature>>

Next ==
  \/ StartWatching
  \/ StopWatching
  \/ NewMessage
  \/ \E event \in {"mature", "calls", "interval", "cooldownExpired", "hungAppears", "hungClears"} :
       TickProgress(event)
  \/ StartCheck
  \/ CheckFailed
  \/ \E verdict \in {"ok", "stuck", "hung"} : CheckCompleted(verdict)

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(\E v \in {"ok", "stuck", "hung"} : CheckCompleted(v))

RunnerConsistency ==
  /\ (runner = "checking" <=> checkAnchor > 0)
  /\ (runner # "checking" => ~checkMayNudge /\ ~checkObservedHung)

BudgetBound ==
  /\ nudges <= 2

CooldownSafety ==
  /\ (runner = "checking" /\ checkAnchor = anchor /\ checkMayNudge) => (~cooling /\ nudges < 2)

HungPriorityInvariant ==
  /\ (runner = "checking" /\ checkAnchor = anchor /\ ~checkMayNudge) => (checkObservedHung /\ ~interrupted)

CheckingSettles == (runner = "checking") ~> (runner # "checking")
====
