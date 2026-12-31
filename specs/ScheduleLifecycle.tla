---- MODULE ScheduleLifecycle ----
EXTENDS Naturals

\* Durable schedule state in SQLite, its lifecycle job, sandbox script process, and wake delivery.
VARIABLES repeating, exists, paused, phase, requested, lost, isFailing,
          jobScheduled, scriptRunning, pendingNews, wakeDelivered
vars == <<repeating, exists, paused, phase, requested, lost, isFailing,
          jobScheduled, scriptRunning, pendingNews, wakeDelivered>>

InProgress == requested \/ phase # "idle" \/ lost > 0

Init ==
  /\ repeating \in BOOLEAN
  /\ exists = TRUE
  /\ paused = FALSE
  /\ phase = "idle"
  /\ requested = FALSE
  /\ lost = 0
  /\ isFailing = FALSE
  /\ jobScheduled = TRUE
  /\ scriptRunning = FALSE
  /\ pendingNews = "none"
  /\ wakeDelivered = FALSE

\* Repeating schedules may be paused or resumed; an in-progress run finishes before the job stops.
Pause(on) ==
  /\ exists /\ repeating
  /\ paused' = on
  /\ jobScheduled' = IF InProgress THEN jobScheduled ELSE ~on
  /\ UNCHANGED <<repeating, exists, phase, requested, lost, isFailing, scriptRunning, pendingNews, wakeDelivered>>

\* Manual run works while idle (even if paused), and is refused while a run is already in progress.
ManualRun ==
  /\ exists /\ ~InProgress
  /\ requested' = TRUE
  /\ jobScheduled' = TRUE
  /\ UNCHANGED <<repeating, exists, paused, phase, lost, isFailing, scriptRunning, pendingNews, wakeDelivered>>

\* Restarting a stuck run kills its script, clears retry state, and queues a fresh run immediately.
Restart ==
  /\ exists /\ phase \in {"running", "retry_lost"}
  /\ phase' = "idle"
  /\ requested' = TRUE
  /\ lost' = 0
  /\ scriptRunning' = FALSE
  /\ jobScheduled' = TRUE
  /\ UNCHANGED <<repeating, exists, paused, isFailing, pendingNews, wakeDelivered>>

\* Exhausted isolate-ending job attempts (e.g. exceededWallTime) fail the run once instead of looping forever.
JobExhausted ==
  /\ exists /\ jobScheduled /\ phase \in {"running", "retry_lost"}
  /\ scriptRunning' = FALSE
  /\ IF ~isFailing
       THEN /\ phase' = "delivering"
            /\ lost' = 0
            /\ pendingNews' = "failed"
            /\ jobScheduled' = TRUE
            /\ UNCHANGED <<repeating, exists, paused, requested, isFailing, wakeDelivered>>
       ELSE /\ exists' = repeating
            /\ phase' = "idle"
            /\ requested' = FALSE
            /\ lost' = 0
            /\ jobScheduled' = (repeating /\ ~paused)
            /\ UNCHANGED <<repeating, paused, isFailing, pendingNews, wakeDelivered>>

\* Unanswered wake from a previous occurrence skips this due run without touching isFailing.
BeginSkip ==
  /\ exists /\ jobScheduled /\ phase = "idle" /\ (~paused \/ requested)
  /\ exists' = repeating
  /\ requested' = FALSE
  /\ jobScheduled' = (repeating /\ ~paused)
  /\ UNCHANGED <<repeating, paused, phase, lost, isFailing, scriptRunning, pendingNews, wakeDelivered>>

\* A schedule without a script persists delivery and wakes the agent directly.
BeginWake ==
  /\ exists /\ jobScheduled /\ phase = "idle" /\ (~paused \/ requested)
  /\ phase' = "delivering"
  /\ pendingNews' = "woke"
  /\ jobScheduled' = TRUE
  /\ UNCHANGED <<repeating, exists, paused, requested, lost, isFailing, scriptRunning, wakeDelivered>>

\* Job writes startedAt + fresh scriptId and begins launching the script in the sandbox.
BeginStart ==
  /\ exists /\ jobScheduled /\ phase \in {"idle", "retry_lost"} /\ (~paused \/ InProgress)
  /\ phase' = "starting"
  /\ UNCHANGED <<repeating, exists, paused, requested, lost, isFailing, jobScheduled, scriptRunning, pendingNews, wakeDelivered>>

\* Sandbox start resolves; if the schedule was removed mid-start, the launched script is killed immediately.
StartSucceeded ==
  /\ phase = "starting"
  /\ IF exists
       THEN /\ phase' = "running"
            /\ scriptRunning' = TRUE
            /\ jobScheduled' = TRUE
       ELSE /\ phase' = "idle"
            /\ scriptRunning' = FALSE
            /\ jobScheduled' = FALSE
  /\ UNCHANGED <<repeating, exists, paused, requested, lost, isFailing, pendingNews, wakeDelivered>>

\* Shared lost-machine transition: retry up to 3 times, then report failure once (unless already isFailing).
LoseRun ==
  IF lost + 1 < 3
    THEN /\ phase' = "retry_lost"
         /\ lost' = lost + 1
         /\ jobScheduled' = TRUE
         /\ UNCHANGED <<repeating, exists, paused, requested, isFailing, pendingNews, wakeDelivered>>
    ELSE IF ~isFailing
           THEN /\ phase' = "delivering"
                /\ lost' = 0
                /\ pendingNews' = "failed"
                /\ jobScheduled' = TRUE
                /\ UNCHANGED <<repeating, exists, paused, requested, isFailing, wakeDelivered>>
           ELSE /\ exists' = repeating
                /\ phase' = "idle"
                /\ requested' = FALSE
                /\ lost' = 0
                /\ jobScheduled' = (repeating /\ ~paused)
                /\ UNCHANGED <<repeating, paused, isFailing, pendingNews, wakeDelivered>>

StartFailed ==
  /\ phase = "starting"
  /\ scriptRunning' = FALSE
  /\ IF ~exists
       THEN /\ phase' = "idle"
            /\ jobScheduled' = FALSE
            /\ UNCHANGED <<repeating, exists, paused, requested, lost, isFailing, pendingNews, wakeDelivered>>
       ELSE LoseRun

LookRunning ==
  /\ exists /\ jobScheduled /\ phase = "running" /\ scriptRunning
  /\ UNCHANGED vars

LookGone ==
  /\ exists /\ jobScheduled /\ phase = "running" /\ scriptRunning
  /\ scriptRunning' = FALSE
  /\ LoseRun

LookFinished(result) ==
  /\ exists /\ jobScheduled /\ phase = "running" /\ scriptRunning
  /\ scriptRunning' = FALSE
  /\ LET isNews == (result = "woke") \/ (result = "failed" /\ ~isFailing)
     IN IF isNews
          THEN /\ phase' = "delivering"
               /\ lost' = 0
               /\ pendingNews' = result
               /\ jobScheduled' = TRUE
               /\ UNCHANGED <<repeating, exists, paused, requested, isFailing, wakeDelivered>>
          ELSE /\ exists' = repeating
               /\ phase' = "idle"
               /\ requested' = FALSE
               /\ lost' = 0
               /\ isFailing' = (result = "failed")
               /\ jobScheduled' = (repeating /\ ~paused)
               /\ pendingNews' = "none"
               /\ wakeDelivered' = FALSE
               /\ UNCHANGED <<repeating, paused>>

\* Deliver persisted news to the agent; a failed wake retries without re-running the script.
DeliverWake(succeeded) ==
  /\ exists /\ jobScheduled /\ phase = "delivering"
  /\ IF succeeded
       THEN /\ exists' = repeating
            /\ phase' = "idle"
            /\ requested' = FALSE
            /\ lost' = 0
            /\ isFailing' = (pendingNews = "failed")
            /\ jobScheduled' = (repeating /\ ~paused)
            /\ pendingNews' = "none"
            /\ wakeDelivered' = FALSE
            /\ UNCHANGED <<repeating, paused, scriptRunning>>
       ELSE /\ wakeDelivered' \in {wakeDelivered, TRUE}
            /\ jobScheduled' = TRUE
            /\ UNCHANGED <<repeating, exists, paused, phase, requested, lost, isFailing, scriptRunning, pendingNews>>

\* Removing a schedule deletes its row, cancels its job, and kills any running script.
Remove ==
  /\ exists
  /\ exists' = FALSE
  /\ paused' = FALSE
  /\ phase' = IF phase = "starting" THEN "starting" ELSE "idle"
  /\ requested' = FALSE
  /\ lost' = 0
  /\ jobScheduled' = FALSE
  /\ scriptRunning' = FALSE
  /\ pendingNews' = "none"
  /\ wakeDelivered' = FALSE
  /\ UNCHANGED <<repeating, isFailing>>

\* Alarm job disappears across a DO restart; onStart re-arms active or in-progress schedules.
DropJob ==
  /\ jobScheduled /\ phase # "starting"
  /\ jobScheduled' = FALSE
  /\ UNCHANGED <<repeating, exists, paused, phase, requested, lost, isFailing, scriptRunning, pendingNews, wakeDelivered>>

OnStart ==
  /\ exists /\ phase # "starting" /\ ~jobScheduled /\ (~paused \/ InProgress)
  /\ jobScheduled' = TRUE
  /\ UNCHANGED <<repeating, exists, paused, phase, requested, lost, isFailing, scriptRunning, pendingNews, wakeDelivered>>

Next ==
  \/ \E on \in BOOLEAN : Pause(on)
  \/ ManualRun
  \/ Restart
  \/ JobExhausted
  \/ BeginSkip
  \/ BeginWake
  \/ BeginStart
  \/ StartSucceeded
  \/ StartFailed
  \/ LookRunning
  \/ LookGone
  \/ \E result \in {"quiet", "woke", "failed"} : LookFinished(result)
  \/ \E succeeded \in BOOLEAN : DeliverWake(succeeded)
  \/ Remove
  \/ DropJob
  \/ OnStart

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(OnStart)
  /\ WF_vars(StartSucceeded \/ StartFailed)
  /\ SF_vars(BeginStart)
  /\ SF_vars(StartSucceeded)
  /\ SF_vars(\E result \in {"quiet", "woke", "failed"} : LookFinished(result))
  /\ SF_vars(DeliverWake(TRUE))

NoOrphanScript ==
  /\ (~exists => ~scriptRunning /\ ~jobScheduled)
  /\ (scriptRunning => exists /\ phase = "running")

PausedDiscipline ==
  /\ (paused => repeating /\ exists)
  /\ (exists /\ paused /\ ~InProgress => ~jobScheduled)

DeliveryIntegrity ==
  /\ (phase = "delivering" <=> pendingNews # "none")
  /\ (phase = "delivering" => lost = 0)
  /\ (pendingNews = "failed" => ~isFailing)
  /\ (wakeDelivered => phase = "delivering")
  /\ (phase = "retry_lost" => lost \in 1..2 /\ ~scriptRunning)

InProgressSettles == InProgress ~> ~InProgress
NewsEventuallyDelivered == (phase = "delivering") ~> (phase = "idle")
ActiveRegainsJob == (exists /\ ~paused /\ ~jobScheduled) ~> (jobScheduled \/ paused \/ ~exists)
====
