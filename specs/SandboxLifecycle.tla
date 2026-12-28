---- MODULE SandboxLifecycle ----
EXTENDS Naturals

\* Minutes to the ordinary and background-program deadlines, and the delay returned by rest().
VARIABLES running, remaining, background, delay, saving, interrupted, quiet
vars == <<running, remaining, background, delay, saving, interrupted, quiet>>

Init ==
  /\ running = FALSE /\ remaining = 0 /\ background = 0 /\ delay = 0
  /\ saving = FALSE /\ interrupted = FALSE /\ quiet = FALSE

Start ==
  /\ ~running /\ running' = TRUE /\ remaining' = 1 /\ background' = 5
  /\ quiet' = FALSE /\ UNCHANGED <<delay, saving, interrupted>>

Activity(owner) ==
  /\ running /\ ~quiet
  /\ remaining' = IF owner THEN 20 ELSE IF remaining > 0 THEN remaining ELSE 1
  /\ background' = 5 /\ interrupted' = saving
  /\ UNCHANGED <<running, delay, saving, quiet>>

Less(n, minutes) == IF minutes > n THEN 0 ELSE n - minutes
Advance(minutes) ==
  /\ running /\ remaining' = Less(remaining, minutes) /\ background' = Less(background, minutes)
  /\ UNCHANGED <<running, delay, saving, interrupted, quiet>>

Reconstruct == running /\ ~saving /\ UNCHANGED vars

Alarm(probe) ==
  /\ running /\ ~saving /\ (~quiet \/ probe # "working")
  /\ LET busy == remaining = 0 /\ probe = "working"
         wait == IF remaining > 0 THEN remaining ELSE
                   IF busy THEN 1 ELSE IF probe = "programs" THEN background ELSE 0
     IN /\ delay' = wait /\ running' = (wait > 0)
        /\ remaining' = IF busy THEN 1 ELSE remaining
        /\ background' = IF busy THEN 5 ELSE background
  /\ UNCHANGED <<saving, interrupted, quiet>>

\* Split an idle stop at the asynchronous backup so a tool or owner can return during it.
BeginSave ==
  /\ running /\ remaining = 0 /\ ~saving /\ saving' = TRUE
  /\ UNCHANGED <<running, remaining, background, delay, interrupted, quiet>>

FinishSave ==
  /\ saving /\ saving' = FALSE /\ interrupted' = FALSE
  /\ running' = interrupted
  /\ delay' = IF interrupted /\ remaining = 0 THEN 1 ELSE remaining
  /\ UNCHANGED <<remaining, background, quiet>>

Quiet ==
  /\ running /\ ~quiet /\ quiet' = TRUE
  /\ UNCHANGED <<running, remaining, background, delay, saving, interrupted>>

Next ==
  \/ Start \/ Reconstruct \/ BeginSave \/ FinishSave \/ Quiet
  \/ \E owner \in BOOLEAN : Activity(owner)
  \/ \E minutes \in {1, 4, 5, 19, 20} : Advance(minutes)
  \/ \E probe \in {"idle", "programs", "working"} : Alarm(probe)

Spec == Init /\ [][Next]_vars /\ WF_vars(Advance(1)) /\ WF_vars(Alarm("idle")) /\ WF_vars(FinishSave)

RespectsGrace == ~running => remaining = 0 /\ delay = 0
StopsWhenQuiet == quiet ~> ~running
====
