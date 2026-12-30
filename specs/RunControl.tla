---- MODULE RunControl ----
EXTENDS Naturals

\* Coordinates serialized run-control operations (admission, stop/withdrawal, Retry Now)
\* across DO KV (`runControl`: stopped + admitting) and Pi durable docs (`cloud.stopping`, `cloud.retrying`),
\* including mid-flight failures without DO eviction (`needsPiRecovery`) and crash/reopen recovery.
VARIABLES op, stopped, admittingDoc, stoppingDoc, retryingDoc,
          needsPiRecovery, suppressReconcile, lentKeep,
          piRun, submitted, acceptedCount, retryOutcome
vars == <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
          needsPiRecovery, suppressReconcile, lentKeep,
          piRun, submitted, acceptedCount, retryOutcome>>

Init ==
  /\ op = "idle"
  /\ stopped = FALSE
  /\ admittingDoc = FALSE
  /\ stoppingDoc = FALSE
  /\ retryingDoc = FALSE
  /\ needsPiRecovery = FALSE
  /\ suppressReconcile = FALSE
  /\ lentKeep = FALSE
  /\ piRun = "idle"
  /\ submitted = FALSE
  /\ acceptedCount = 0
  /\ retryOutcome = "none"

CanStart == op = "idle" /\ ~needsPiRecovery /\ ~admittingDoc

\* --- Admission (`deliver` / `#submit`) ---

BeginAdmission ==
  /\ CanStart
  /\ op' = "admitting"
  /\ admittingDoc' = TRUE
  /\ submitted' = FALSE
  /\ acceptedCount' = 0
  /\ UNCHANGED <<stopped, stoppingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, retryOutcome>>

SubmitAccepted ==
  /\ op = "admitting" /\ admittingDoc /\ ~submitted
  /\ submitted' = TRUE
  /\ piRun' = "running"
  /\ UNCHANGED <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
                 needsPiRecovery, suppressReconcile, lentKeep, acceptedCount, retryOutcome>>

CommitAdmission ==
  /\ op = "admitting" /\ admittingDoc /\ submitted /\ acceptedCount < 2
  /\ op' = "idle"
  /\ admittingDoc' = FALSE
  /\ stopped' = FALSE
  /\ submitted' = FALSE
  /\ acceptedCount' = acceptedCount + 1
  /\ UNCHANGED <<stoppingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, retryOutcome>>

DiscardAdmission ==
  /\ op = "admitting" /\ admittingDoc /\ ~submitted
  /\ op' = "idle"
  /\ admittingDoc' = FALSE
  /\ UNCHANGED <<stopped, stoppingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

FailAdmission ==
  /\ op = "admitting" /\ admittingDoc
  /\ op' = "idle"
  /\ UNCHANGED <<stopped, admittingDoc, stoppingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

\* --- Stop (`stop` / `abort` / `#abortRun`) ---

MarkStopped ==
  /\ CanStart /\ ~stopped
  /\ stopped' = TRUE
  /\ UNCHANGED <<op, admittingDoc, stoppingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

BeginStop ==
  /\ CanStart /\ ~stoppingDoc /\ piRun = "running"
  /\ op' = "stopping"
  /\ stoppingDoc' = TRUE
  /\ UNCHANGED <<stopped, admittingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

AbortPiForStop ==
  /\ op = "stopping" /\ stoppingDoc /\ piRun = "running"
  /\ piRun' = "aborted"
  /\ UNCHANGED <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
                 needsPiRecovery, suppressReconcile, lentKeep, submitted, acceptedCount, retryOutcome>>

FinishStop ==
  /\ op = "stopping" /\ stoppingDoc
  /\ op' = "idle"
  /\ stoppingDoc' = FALSE
  /\ UNCHANGED <<stopped, admittingDoc, retryingDoc, needsPiRecovery,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

FailStop ==
  /\ op = "stopping" /\ stoppingDoc
  /\ op' = "idle"
  /\ needsPiRecovery' = TRUE
  /\ UNCHANGED <<stopped, admittingDoc, stoppingDoc, retryingDoc,
                 suppressReconcile, lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

\* --- Retry Now (`retry` / `#askAgain`) ---

BeginRetry ==
  /\ CanStart /\ ~retryingDoc /\ piRun \in {"running", "aborted"}
  /\ op' = "retrying"
  /\ retryingDoc' = TRUE
  /\ suppressReconcile' = TRUE
  /\ lentKeep' = (piRun = "running")
  /\ retryOutcome' = "pending"
  /\ UNCHANGED <<stopped, admittingDoc, stoppingDoc, needsPiRecovery,
                 piRun, submitted, acceptedCount>>

RetryAbortPi ==
  /\ op = "retrying" /\ retryingDoc /\ piRun = "running" /\ retryOutcome = "pending"
  /\ piRun' = "aborted"
  /\ retryOutcome' = "aborted"
  /\ UNCHANGED <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
                 needsPiRecovery, suppressReconcile, lentKeep, submitted, acceptedCount>>

RetryContinuePi ==
  /\ op = "retrying" /\ retryingDoc /\ piRun = "aborted" /\ retryOutcome \in {"pending", "aborted"}
  /\ piRun' = "running"
  /\ retryOutcome' = "continued"
  /\ UNCHANGED <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
                 needsPiRecovery, suppressReconcile, lentKeep, submitted, acceptedCount>>

FinishRetry ==
  /\ op = "retrying" /\ retryingDoc
  /\ LET submitInFinish == retryOutcome = "aborted" /\ piRun = "aborted"
         admitted == retryOutcome = "continued" \/ submitInFinish
     IN /\ op' = "idle"
        /\ retryingDoc' = FALSE
        /\ suppressReconcile' = FALSE
        /\ lentKeep' = FALSE
        /\ retryOutcome' = "none"
        /\ piRun' = IF submitInFinish THEN "running" ELSE piRun
        /\ stopped' = IF admitted THEN FALSE ELSE stopped
        /\ UNCHANGED <<admittingDoc, stoppingDoc, needsPiRecovery, submitted, acceptedCount>>

FailRetry ==
  /\ op = "retrying" /\ retryingDoc
  /\ op' = "idle"
  /\ suppressReconcile' = FALSE
  /\ needsPiRecovery' = TRUE
  /\ UNCHANGED <<stopped, admittingDoc, stoppingDoc, retryingDoc,
                 lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

\* --- Background Pi run settlement ---

PiRunEnds(nextRun) ==
  /\ CanStart /\ piRun = "running"
  /\ piRun' = nextRun
  /\ UNCHANGED <<op, stopped, admittingDoc, stoppingDoc, retryingDoc,
                 needsPiRecovery, suppressReconcile, lentKeep, submitted, acceptedCount, retryOutcome>>

\* --- Crash/eviction and ordered recovery (`recordStop -> finishRetry -> recoverAdmission`) ---

Crash ==
  /\ op # "idle"
  /\ op' = "idle"
  /\ suppressReconcile' = FALSE
  /\ needsPiRecovery' = (stoppingDoc \/ retryingDoc)
  /\ UNCHANGED <<stopped, admittingDoc, stoppingDoc, retryingDoc,
                 lentKeep, piRun, submitted, acceptedCount, retryOutcome>>

Recover ==
  /\ op = "idle" /\ (needsPiRecovery \/ admittingDoc)
  /\ LET submitInFinish == retryingDoc /\ retryOutcome = "aborted" /\ piRun = "aborted"
         retryAdmitted == retryingDoc /\ (retryOutcome = "continued" \/ submitInFinish)
         admCommitted == admittingDoc /\ submitted
     IN /\ stoppingDoc' = FALSE
        /\ retryingDoc' = FALSE
        /\ lentKeep' = FALSE
        /\ retryOutcome' = "none"
        /\ piRun' = IF submitInFinish THEN "running" ELSE piRun
        /\ admittingDoc' = FALSE
        /\ submitted' = FALSE
        /\ acceptedCount' = IF admCommitted /\ acceptedCount < 2 THEN acceptedCount + 1 ELSE acceptedCount
        /\ stopped' = IF retryAdmitted \/ admCommitted THEN FALSE ELSE stopped
        /\ needsPiRecovery' = FALSE
        /\ UNCHANGED <<op, suppressReconcile>>

Next ==
  \/ BeginAdmission
  \/ SubmitAccepted
  \/ CommitAdmission
  \/ DiscardAdmission
  \/ FailAdmission
  \/ MarkStopped
  \/ BeginStop
  \/ AbortPiForStop
  \/ FinishStop
  \/ FailStop
  \/ BeginRetry
  \/ RetryAbortPi
  \/ RetryContinuePi
  \/ FinishRetry
  \/ FailRetry
  \/ \E nextRun \in {"idle", "aborted"} : PiRunEnds(nextRun)
  \/ Crash
  \/ Recover

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(CommitAdmission)
  /\ WF_vars(DiscardAdmission)
  /\ WF_vars(FinishStop)
  /\ WF_vars(FinishRetry)
  /\ WF_vars(Recover)

MutualExclusion ==
  /\ (op = "admitting" => ~stoppingDoc /\ ~retryingDoc /\ ~lentKeep /\ ~suppressReconcile)
  /\ (op = "stopping" => ~admittingDoc /\ ~retryingDoc /\ ~lentKeep /\ ~suppressReconcile)
  /\ (op = "retrying" => ~admittingDoc /\ ~stoppingDoc /\ suppressReconcile)
  /\ (op = "idle" => ~suppressReconcile)
  /\ ~(admittingDoc /\ stoppingDoc)
  /\ ~(admittingDoc /\ retryingDoc)
  /\ ~(stoppingDoc /\ retryingDoc)

CleanIdleNoLeftovers ==
  /\ ((op = "idle" /\ ~needsPiRecovery) => (~stoppingDoc /\ ~retryingDoc /\ ~lentKeep))
  /\ (lentKeep => retryingDoc)
  /\ (retryingDoc <=> retryOutcome # "none")

AdmissionExactlyOnce ==
  /\ acceptedCount <= 1
  /\ (admittingDoc => acceptedCount = 0)
  /\ (submitted => admittingDoc)

AdmittingSettles == (op = "admitting") ~> (op = "idle" /\ ~admittingDoc)
StoppingSettles == (op = "stopping") ~> (op = "idle" /\ ~stoppingDoc)
RetryingSettles == (op = "retrying") ~> (op = "idle" /\ ~retryingDoc /\ ~lentKeep)
RecoverySettles == (needsPiRecovery \/ admittingDoc) ~> (~needsPiRecovery /\ ~admittingDoc /\ ~stoppingDoc /\ ~retryingDoc /\ ~lentKeep)
====
