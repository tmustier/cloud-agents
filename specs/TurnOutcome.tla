---- MODULE TurnOutcome ----
EXTENDS Naturals

\* Single durable turn record (`turn` KV) and its in-flight judging generation.
\* Bounded to 3 run generations to cover settle -> wake -> supersede/retry chains while keeping the state space finite.
VARIABLES phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
          selfArchive, selfArchivePending, alert, directAlerted
vars == <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
          selfArchive, selfArchivePending, alert, directAlerted>>

Init ==
  /\ phase = "idle"
  /\ runGen = 0
  /\ judgeGen = 0
  /\ hasCarry = FALSE
  /\ hasRetryRun = FALSE
  /\ openQuestion = FALSE
  /\ selfArchive = FALSE
  /\ selfArchivePending = FALSE
  /\ alert = "none"
  /\ directAlerted = FALSE

\* A new message or wake starts a run. Owner messages clear openQuestion and carryover; non-owner wakes carry prior state.
RunStarted(byOwner) ==
  /\ runGen < 3
  /\ phase' = "running"
  /\ runGen' = runGen + 1
  /\ judgeGen' = 0
  /\ hasCarry' = (~byOwner /\ (phase \in {"judging", "settled", "failed"} \/ (phase = "running" /\ hasCarry)))
  /\ hasRetryRun' = FALSE
  /\ openQuestion' = IF byOwner THEN FALSE ELSE openQuestion
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = FALSE
  /\ alert' = "none"
  /\ directAlerted' = FALSE

\* Retry Now resumes an active or failed run; never resurrects a failed run once idle or settled.
RetryResumed ==
  /\ phase \in {"running", "judging", "failed"} /\ runGen < 3
  /\ phase' = "running"
  /\ runGen' = runGen + 1
  /\ judgeGen' = 0
  /\ hasCarry' = IF phase = "failed" THEN FALSE ELSE hasCarry
  /\ hasRetryRun' = FALSE
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = FALSE
  /\ alert' = "none"
  /\ UNCHANGED <<openQuestion, directAlerted>>

\* Direct alert_owner during a run records receipt for the current generation.
DirectAlertSent ==
  /\ phase \in {"running", "judging"} /\ ~directAlerted
  /\ directAlerted' = TRUE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
                 selfArchive, selfArchivePending, alert>>

\* Explicit ask_owner replaces any inferred openQuestion.
AsksReplaced ==
  /\ openQuestion
  /\ openQuestion' = FALSE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun,
                 selfArchive, selfArchivePending, alert, directAlerted>>

\* Agent requests deferred self-archive while running or judging.
SelfArchiveRequested ==
  /\ phase \in {"running", "judging"} /\ ~selfArchive
  /\ selfArchive' = TRUE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
                 selfArchivePending, alert, directAlerted>>

\* Stop or a new Pi session message cancels any armed or pending self-archive.
SelfArchiveCancelled ==
  /\ (phase \in {"running", "judging"} /\ selfArchive) \/ (phase = "settled" /\ selfArchivePending)
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = FALSE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion, alert, directAlerted>>

\* Reconcile completes deferred archiveAtRest once settled and quiet.
SelfArchiveCompleted ==
  /\ phase = "settled" /\ selfArchivePending
  /\ selfArchivePending' = FALSE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
                 selfArchive, alert, directAlerted>>

\* Run finishes normally and enters judging (idempotent if already judging the same run).
RunEndedAnswered ==
  /\ phase \in {"running", "judging"}
  /\ phase' = "judging"
  /\ judgeGen' = runGen
  /\ UNCHANGED <<runGen, hasCarry, hasRetryRun, openQuestion,
                 selfArchive, selfArchivePending, alert, directAlerted>>

\* Run fails: stashes retryRun only on `failed`, drops selfArchive, and optionally schedules a failure alert.
RunEndedFailed(shouldAlert) ==
  /\ phase \in {"running", "judging"}
  /\ phase' = "failed"
  /\ judgeGen' = 0
  /\ hasCarry' = FALSE
  /\ hasRetryRun' = TRUE
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = FALSE
  /\ alert' = IF shouldAlert THEN "scheduled" ELSE "none"
  /\ UNCHANGED <<runGen, openQuestion, directAlerted>>

\* Run is aborted: returns to idle, clears openQuestion and selfArchive.
RunEndedAborted ==
  /\ phase \in {"running", "judging"}
  /\ phase' = "idle"
  /\ judgeGen' = 0
  /\ hasCarry' = FALSE
  /\ hasRetryRun' = FALSE
  /\ openQuestion' = FALSE
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = FALSE
  /\ alert' = "none"
  /\ directAlerted' = FALSE
  /\ UNCHANGED <<runGen>>

\* Judge finishes for the current generation. Alert is decided before overlaying prior openQuestion.
\* A direct alert (`directAlerted`) suppresses post-run alerting only when it actually covered the current question(s).
VerdictApplied(verdict) ==
  /\ phase = "judging" /\ judgeGen = runGen
  /\ (verdict \in {"open_question_covered", "explicit_ask_covered"} => directAlerted)
  /\ LET asksOwner == verdict \in {"open_question", "open_question_alert", "open_question_covered", "explicit_ask", "explicit_ask_alert", "explicit_ask_covered"}
         setsOpen == verdict \in {"open_question", "open_question_alert", "open_question_covered"}
         closesOpen == verdict \in {"done_closes_open", "explicit_ask", "explicit_ask_alert", "explicit_ask_covered"}
         wantsAlert == verdict \in {"open_question_alert", "explicit_ask_alert"}
         covered == verdict \in {"open_question_covered", "explicit_ask_covered"}
         effectiveAsks == asksOwner \/ (openQuestion /\ ~closesOpen)
         nextAlert == IF covered THEN "sent" ELSE IF wantsAlert THEN "scheduled" ELSE "none"
     IN /\ phase' = "settled"
        /\ judgeGen' = 0
        /\ hasCarry' = FALSE
        /\ hasRetryRun' = FALSE
        /\ openQuestion' = IF setsOpen THEN TRUE ELSE IF closesOpen THEN FALSE ELSE openQuestion
        /\ alert' = nextAlert
        /\ selfArchive' = FALSE
        /\ selfArchivePending' = (selfArchive /\ ~effectiveAsks /\ nextAlert # "scheduled")
        /\ directAlerted' = FALSE
        /\ UNCHANGED <<runGen>>

\* Quiet wake carries prior outcome and alert state forward without clearing openQuestion.
QuietSettled(carried) ==
  /\ phase = "judging" /\ judgeGen = runGen
  /\ (~hasCarry => carried = "none")
  /\ LET carriedAlert == IF carried = "scheduled" THEN "scheduled" ELSE IF carried \in {"sent", "sent_asks"} THEN "sent" ELSE "none"
         carriedAsks == carried \in {"asks", "scheduled", "sent_asks"}
     IN /\ phase' = "settled"
        /\ judgeGen' = 0
        /\ hasCarry' = FALSE
        /\ hasRetryRun' = FALSE
        /\ alert' = carriedAlert
        /\ selfArchive' = FALSE
        /\ selfArchivePending' = (selfArchive /\ ~carriedAsks /\ carriedAlert # "scheduled")
        /\ directAlerted' = FALSE
        /\ UNCHANGED <<runGen, openQuestion>>

\* A note on the way is as quiet, but can show that the inferred question no longer matters, which ends it and its alert.
NoteClosesQuestion ==
  /\ phase = "judging" /\ judgeGen = runGen
  /\ phase' = "settled"
  /\ judgeGen' = 0
  /\ hasCarry' = FALSE
  /\ hasRetryRun' = FALSE
  /\ openQuestion' = FALSE
  /\ alert' = "none"
  /\ selfArchive' = FALSE
  /\ selfArchivePending' = selfArchive
  /\ directAlerted' = FALSE
  /\ UNCHANGED <<runGen>>

\* Skipping the last explicit ask clears openQuestion and cancels a pending alert.
AsksSkippedAll ==
  /\ phase = "settled" /\ (alert = "scheduled" \/ openQuestion)
  /\ alert' = IF alert = "scheduled" THEN "none" ELSE alert
  /\ openQuestion' = FALSE
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun,
                 selfArchive, selfArchivePending, directAlerted>>

\* Scheduled alert attempt: delivered transitions to sent; transient failure stays scheduled for retry.
AlertAttempted(delivered) ==
  /\ phase \in {"settled", "failed"} /\ alert = "scheduled"
  /\ alert' = IF delivered THEN "sent" ELSE "scheduled"
  /\ UNCHANGED <<phase, runGen, judgeGen, hasCarry, hasRetryRun, openQuestion,
                 selfArchive, selfArchivePending, directAlerted>>

\* Late verdict or quiet result from a superseded generation is a strict no-op.
StaleVerdict ==
  /\ phase # "judging" \/ judgeGen # runGen
  /\ UNCHANGED vars

Next ==
  \/ \E byOwner \in BOOLEAN : RunStarted(byOwner)
  \/ RetryResumed
  \/ DirectAlertSent
  \/ AsksReplaced
  \/ SelfArchiveRequested
  \/ SelfArchiveCancelled
  \/ SelfArchiveCompleted
  \/ RunEndedAnswered
  \/ \E shouldAlert \in BOOLEAN : RunEndedFailed(shouldAlert)
  \/ RunEndedAborted
  \/ \E verdict \in {"done", "done_closes_open", "open_question", "open_question_alert", "open_question_covered", "explicit_ask", "explicit_ask_alert", "explicit_ask_covered"} :
       VerdictApplied(verdict)
  \/ \E carried \in {"none", "asks", "scheduled", "sent", "sent_asks"} :
       QuietSettled(carried)
  \/ NoteClosesQuestion
  \/ AsksSkippedAll
  \/ \E delivered \in BOOLEAN : AlertAttempted(delivered)
  \/ StaleVerdict

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(\E v \in {"done", "done_closes_open", "open_question", "open_question_alert", "open_question_covered", "explicit_ask", "explicit_ask_alert", "explicit_ask_covered"} : VerdictApplied(v))
  /\ WF_vars(AlertAttempted(TRUE))
  /\ WF_vars(SelfArchiveCompleted)

PhaseConsistency ==
  /\ (phase = "idle" => ~hasCarry /\ ~hasRetryRun /\ ~selfArchive /\ ~selfArchivePending /\ alert = "none" /\ judgeGen = 0 /\ ~directAlerted)
  /\ (phase = "running" => runGen > 0 /\ ~hasRetryRun /\ ~selfArchivePending /\ alert = "none" /\ judgeGen = 0)
  /\ (phase = "judging" => runGen > 0 /\ judgeGen = runGen /\ ~hasRetryRun /\ ~selfArchivePending /\ alert = "none")
  /\ (phase = "settled" => runGen > 0 /\ ~hasCarry /\ ~hasRetryRun /\ ~selfArchive /\ judgeGen = 0 /\ ~directAlerted)
  /\ (phase = "failed" => runGen > 0 /\ ~hasCarry /\ hasRetryRun /\ ~selfArchive /\ ~selfArchivePending /\ judgeGen = 0)

RetryRunDiscipline == hasRetryRun <=> phase = "failed"

AlertScope == alert # "none" => phase \in {"settled", "failed"}

ArchiveDiscipline ==
  /\ (selfArchive => phase \in {"running", "judging"})
  /\ (selfArchivePending => phase = "settled")
  /\ ~(selfArchive /\ selfArchivePending)
  /\ (selfArchivePending => alert # "scheduled")

JudgingSettles == (phase = "judging") ~> (phase # "judging")
AlertEventuallySettles == (alert = "scheduled") ~> (alert # "scheduled")
SelfArchiveSettles == selfArchivePending ~> ~selfArchivePending
====
