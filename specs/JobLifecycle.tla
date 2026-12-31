---- MODULE JobLifecycle ----
EXTENDS Naturals

\* Models the scheduled Job Durable Object lifecycle: configuration, schedule mode
\* (`disabled`, `scheduled`, `deferred`), deletion cleanup, and explicit container run phases
\* (`idle`, `running`, `stopping`, `deferring`, `closing`).
VARIABLES kind, enabled, schedule, run, closeOutcome, containerRunning, alarmArmed
vars == <<kind, enabled, schedule, run, closeOutcome, containerRunning, alarmArmed>>

AlarmFor(k, s, r) ==
  IF k = "unconfigured" THEN FALSE
  ELSE IF k = "deleting" THEN TRUE
  ELSE IF r # "idle" THEN TRUE
  ELSE s \in {"scheduled", "deferred"}

Init ==
  /\ kind = "unconfigured"
  /\ enabled = FALSE
  /\ schedule = "none"
  /\ run = "idle"
  /\ closeOutcome = "none"
  /\ containerRunning = FALSE
  /\ alarmArmed = FALSE

Configure(nextEnabled) ==
  /\ kind \in {"unconfigured", "configured"}
  /\ kind' = "configured"
  /\ enabled' = nextEnabled
  /\ LET nextSchedule ==
           IF ~nextEnabled THEN "disabled"
           ELSE IF kind = "configured" /\ schedule = "deferred" THEN "deferred"
           ELSE "scheduled"
     IN /\ schedule' = nextSchedule
        /\ alarmArmed' = AlarmFor("configured", nextSchedule, run)
  /\ UNCHANGED <<run, closeOutcome, containerRunning>>

BeginRun ==
  /\ kind = "configured" /\ run = "idle"
  /\ run' = "running"
  /\ containerRunning' = TRUE
  /\ alarmArmed' = TRUE
  /\ UNCHANGED <<kind, enabled, schedule, closeOutcome>>

AdvanceAndBeginRun ==
  /\ kind = "configured" /\ enabled /\ schedule \in {"scheduled", "deferred"} /\ run = "idle"
  /\ schedule' = "scheduled"
  /\ run' = "running"
  /\ containerRunning' = TRUE
  /\ alarmArmed' = TRUE
  /\ UNCHANGED <<kind, enabled, closeOutcome>>

DeferRun ==
  /\ kind = "configured" /\ enabled /\ run = "running"
  /\ schedule' = "deferred"
  /\ run' = "deferring"
  /\ alarmArmed' = TRUE
  /\ UNCHANGED <<kind, enabled, closeOutcome, containerRunning>>

RequestStop ==
  /\ kind \in {"configured", "deleting"}
  /\ (run # "idle" \/ (kind = "configured" /\ schedule = "deferred"))
  /\ LET nextSchedule ==
           IF kind = "deleting" THEN "none"
           ELSE IF schedule = "deferred" THEN (IF enabled THEN "scheduled" ELSE "disabled")
           ELSE schedule
         nextRun ==
           IF run \in {"running", "deferring"} THEN "stopping"
           ELSE run
         nextOutcome ==
           IF run = "closing" THEN "stopped" ELSE closeOutcome
     IN /\ schedule' = nextSchedule
        /\ run' = nextRun
        /\ closeOutcome' = nextOutcome
        /\ alarmArmed' = AlarmFor(kind, nextSchedule, nextRun)
  /\ UNCHANGED <<kind, enabled, containerRunning>>

BeginClose(outcome) ==
  /\ kind \in {"configured", "deleting"}
  /\ run \in {"running", "stopping", "deferring"}
  /\ outcome \in {"done", "failed", "timed_out", "lost"}
  /\ LET effective ==
           IF run = "stopping" THEN "stopped"
           ELSE IF run = "deferring" THEN "deferred"
           ELSE outcome
     IN /\ run' = "closing"
        /\ closeOutcome' = effective
        /\ alarmArmed' = TRUE
  /\ UNCHANGED <<kind, enabled, schedule, containerRunning>>

DestroyContainer ==
  /\ run = "closing" /\ containerRunning
  /\ containerRunning' = FALSE
  /\ UNCHANGED <<kind, enabled, schedule, run, closeOutcome, alarmArmed>>

FinishRun(retryLost) ==
  /\ kind \in {"configured", "deleting"}
  /\ run = "closing" /\ ~containerRunning
  /\ LET nextSchedule ==
           IF kind = "deleting" THEN "none"
           ELSE IF retryLost /\ closeOutcome = "lost" /\ enabled THEN "scheduled"
           ELSE schedule
     IN /\ schedule' = nextSchedule
        /\ run' = "idle"
        /\ closeOutcome' = "none"
        /\ alarmArmed' = AlarmFor(kind, nextSchedule, "idle")
  /\ UNCHANGED <<kind, enabled, containerRunning>>

BeginDelete ==
  /\ kind = "configured"
  /\ kind' = "deleting"
  /\ enabled' = FALSE
  /\ schedule' = "none"
  /\ alarmArmed' = TRUE
  /\ UNCHANGED <<run, closeOutcome, containerRunning>>

CompleteDelete ==
  /\ kind = "deleting" /\ run = "idle" /\ ~containerRunning
  /\ kind' = "unconfigured"
  /\ enabled' = FALSE
  /\ schedule' = "none"
  /\ closeOutcome' = "none"
  /\ alarmArmed' = FALSE
  /\ UNCHANGED <<run, containerRunning>>

Next ==
  \/ \E nextEnabled \in BOOLEAN : Configure(nextEnabled)
  \/ BeginRun
  \/ AdvanceAndBeginRun
  \/ DeferRun
  \/ RequestStop
  \/ \E outcome \in {"done", "failed", "timed_out", "lost"} : BeginClose(outcome)
  \/ DestroyContainer
  \/ \E retryLost \in BOOLEAN : FinishRun(retryLost)
  \/ BeginDelete
  \/ CompleteDelete

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(\E outcome \in {"done", "failed", "timed_out", "lost"} : BeginClose(outcome))
  /\ WF_vars(DestroyContainer)
  /\ WF_vars(\E retryLost \in BOOLEAN : FinishRun(retryLost))
  /\ WF_vars(CompleteDelete)

UnconfiguredIsClean ==
  kind = "unconfigured" => (~enabled /\ schedule = "none" /\ run = "idle" /\ ~containerRunning /\ ~alarmArmed)

DeletingNeverScheduled ==
  kind = "deleting" => (~enabled /\ schedule = "none" /\ alarmArmed)

ScheduleMatchesKind ==
  /\ (kind = "configured" => (enabled <=> schedule \in {"scheduled", "deferred"}))
  /\ (kind # "configured" => schedule = "none")

CloseOutcomeConsistent ==
  (run = "closing") <=> (closeOutcome # "none")

NoOrphanContainer ==
  containerRunning => (kind # "unconfigured" /\ run # "idle")

ActiveRunSettles == (run # "idle") ~> (run = "idle")
DeletingCompletes == (kind = "deleting") ~> (kind = "unconfigured")
====
