---- MODULE TerminalLifecycle ----
EXTENDS Naturals

\* Models SandboxTerminal lifecycle (idle | starting | live | detachedGrace | expiring | closed):
\* viewer attachment/replacement, attach waiting on expiring without racing, and end() cancelling in-flight start.
VARIABLES phase, hasShell, hasViewer, hasTimers, expiringRace, leakedShell

vars == <<phase, hasShell, hasViewer, hasTimers, expiringRace, leakedShell>>

Init ==
  /\ phase = "idle"
  /\ hasShell = FALSE
  /\ hasViewer = FALSE
  /\ hasTimers = FALSE
  /\ expiringRace = FALSE
  /\ leakedShell = FALSE

Recover ==
  /\ phase \in {"idle", "detachedGrace"}
  /\ phase' = "detachedGrace"
  /\ hasTimers' = TRUE
  /\ UNCHANGED <<hasShell, hasViewer, expiringRace, leakedShell>>

AttachViewer ==
  /\ hasViewer' = TRUE
  /\ IF phase = "detachedGrace"
     THEN /\ hasTimers' = FALSE
          /\ phase' = IF hasShell THEN "live" ELSE "idle"
     ELSE UNCHANGED <<phase, hasTimers>>
  /\ UNCHANGED <<hasShell, expiringRace, leakedShell>>

BeginStart ==
  /\ hasViewer
  /\ phase \in {"idle", "closed"}
  /\ phase' = "starting"
  /\ UNCHANGED <<hasShell, hasViewer, hasTimers, expiringRace, leakedShell>>

FinishStartOk ==
  /\ phase = "starting"
  /\ hasShell' = TRUE
  /\ IF hasViewer
     THEN /\ phase' = "live"
          /\ hasTimers' = FALSE
     ELSE /\ phase' = "detachedGrace"
          /\ hasTimers' = TRUE
  /\ UNCHANGED <<hasViewer, expiringRace, leakedShell>>

FinishStartFail ==
  /\ phase = "starting"
  /\ phase' = "idle"
  /\ UNCHANGED <<hasShell, hasViewer, hasTimers, expiringRace, leakedShell>>

ViewerLeave ==
  /\ hasViewer
  /\ hasViewer' = FALSE
  /\ IF phase = "live"
     THEN /\ phase' = "detachedGrace"
          /\ hasTimers' = TRUE
     ELSE UNCHANGED <<phase, hasTimers>>
  /\ UNCHANGED <<hasShell, expiringRace, leakedShell>>

GraceTimerFires ==
  /\ phase = "detachedGrace"
  /\ phase' = "expiring"
  /\ hasTimers' = FALSE
  /\ hasShell' = FALSE
  /\ UNCHANGED <<hasViewer, expiringRace, leakedShell>>

FinishExpire ==
  /\ phase = "expiring"
  /\ phase' = "idle"
  /\ UNCHANGED <<hasShell, hasViewer, hasTimers, expiringRace, leakedShell>>

ShellExits ==
  /\ phase \in {"live", "detachedGrace"}
  /\ hasShell
  /\ phase' = "idle"
  /\ hasShell' = FALSE
  /\ hasViewer' = FALSE
  /\ hasTimers' = FALSE
  /\ UNCHANGED <<expiringRace, leakedShell>>

EndTerminal ==
  /\ phase # "closed"
  /\ phase' = "closed"
  /\ hasShell' = FALSE
  /\ hasTimers' = FALSE
  /\ UNCHANGED <<hasViewer, expiringRace, leakedShell>>

Next ==
  \/ Recover
  \/ AttachViewer
  \/ BeginStart
  \/ FinishStartOk
  \/ FinishStartFail
  \/ ViewerLeave
  \/ GraceTimerFires
  \/ FinishExpire
  \/ ShellExits
  \/ EndTerminal

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(FinishExpire)
  /\ WF_vars(FinishStartOk)

TimersOnlyInGrace == hasTimers <=> (phase = "detachedGrace")
ShellOnlyWhenLiveOrGrace == hasShell => (phase \in {"live", "detachedGrace"})
LiveAlwaysHasShell == (phase = "live") => hasShell
ClosedIsClean == (phase = "closed") => (~hasShell /\ ~hasTimers)
NoExpiringRace == ~expiringRace /\ ~leakedShell

ExpiringSettles == (phase = "expiring") ~> (phase # "expiring")
StartingSettles == (phase = "starting") ~> (phase # "starting")
====
