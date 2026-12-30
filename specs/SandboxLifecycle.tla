---- MODULE SandboxLifecycle ----
EXTENDS Naturals

\* Minutes to the ordinary and background-program deadlines, and the delay returned by rest().
VARIABLES pausable, running, paused, remaining, background, delay, saving, interrupted, quiet
vars == <<pausable, running, paused, remaining, background, delay, saving, interrupted, quiet>>

Init ==
  /\ pausable \in BOOLEAN
  /\ running = FALSE /\ paused = FALSE /\ remaining = 0 /\ background = 0 /\ delay = 0
  /\ saving = FALSE /\ interrupted = FALSE /\ quiet = FALSE

BackgroundGrace == IF pausable THEN 0 ELSE 5

Start ==
  /\ ~running /\ running' = TRUE /\ paused' = FALSE
  /\ remaining' = 1 /\ background' = BackgroundGrace
  /\ quiet' = FALSE /\ UNCHANGED <<pausable, delay, saving, interrupted>>

Activity(owner) ==
  /\ running /\ ~quiet
  /\ remaining' = IF owner THEN 20 ELSE IF remaining > 0 THEN remaining ELSE 1
  /\ background' = BackgroundGrace /\ interrupted' = saving
  /\ UNCHANGED <<pausable, running, paused, delay, saving, quiet>>

Less(n, minutes) == IF minutes > n THEN 0 ELSE n - minutes
Advance(minutes) ==
  /\ running /\ remaining' = Less(remaining, minutes) /\ background' = Less(background, minutes)
  /\ UNCHANGED <<pausable, running, paused, delay, saving, interrupted, quiet>>

Reconstruct == (running \/ paused) /\ ~saving /\ UNCHANGED vars

Alarm(probe) ==
  /\ running /\ ~saving /\ (~quiet \/ probe # "working")
  /\ LET busy == remaining = 0 /\ probe = "working"
         wait == IF remaining > 0 THEN remaining ELSE
                   IF busy THEN 1 ELSE IF probe = "programs" THEN background ELSE 0
     IN /\ delay' = wait /\ running' = (wait > 0)
        /\ paused' = (wait = 0 /\ pausable)
        /\ remaining' = IF busy THEN 1 ELSE remaining
        /\ background' = IF busy THEN BackgroundGrace ELSE background
  /\ UNCHANGED <<pausable, saving, interrupted, quiet>>

\* Split an idle stop at the asynchronous backup so a tool or owner can return during it.
BeginSave ==
  /\ running /\ remaining = 0 /\ ~saving /\ saving' = TRUE
  /\ UNCHANGED <<pausable, running, paused, remaining, background, delay, interrupted, quiet>>

FinishSave ==
  /\ saving /\ saving' = FALSE /\ interrupted' = FALSE
  /\ running' = interrupted
  /\ paused' = (~interrupted /\ pausable)
  /\ delay' = IF interrupted /\ remaining = 0 THEN 1 ELSE remaining
  /\ UNCHANGED <<pausable, remaining, background, quiet>>

\* Explicit owner stop destroys a paused machine instead of leaving it paused.
DestroyPaused ==
  /\ paused /\ ~running /\ ~saving /\ paused' = FALSE
  /\ UNCHANGED <<pausable, running, remaining, background, delay, saving, interrupted, quiet>>

Quiet ==
  /\ running /\ ~quiet /\ quiet' = TRUE
  /\ UNCHANGED <<pausable, running, paused, remaining, background, delay, saving, interrupted>>

Next ==
  \/ Start \/ Reconstruct \/ BeginSave \/ FinishSave \/ DestroyPaused \/ Quiet
  \/ \E owner \in BOOLEAN : Activity(owner)
  \/ \E minutes \in {1, 4, 5, 19, 20} : Advance(minutes)
  \/ \E probe \in {"idle", "programs", "working"} : Alarm(probe)

Spec == Init /\ [][Next]_vars /\ WF_vars(Advance(1)) /\ WF_vars(Alarm("idle")) /\ WF_vars(FinishSave)

RespectsGrace == ~running => remaining = 0 /\ delay = 0
PauseSafety == (paused => pausable /\ ~running) /\ (running => ~paused)
StopsWhenQuiet == quiet ~> ~running
====
