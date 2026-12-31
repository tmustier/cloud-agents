---- MODULE SpeechStartup ----
\* Models Speech DO container startup, health polling, KV token persistence, and restart recovery.
\* Guarantees that a KV token is persisted only after /health succeeds and never left behind on failure.
VARIABLES phase, containerRunning, healthy, kvToken
vars == <<phase, containerRunning, healthy, kvToken>>

Init ==
  /\ phase = "stopped"
  /\ containerRunning = FALSE
  /\ healthy = FALSE
  /\ kvToken = FALSE

BeginStart ==
  /\ phase \in {"stopped", "failed"}
  /\ phase' = "starting"
  /\ containerRunning' = FALSE
  /\ healthy' = FALSE
  /\ kvToken' = FALSE

ContainerStarted ==
  /\ phase = "starting"
  /\ phase' = "polling"
  /\ containerRunning' = TRUE
  /\ healthy' = FALSE
  /\ kvToken' = FALSE

HealthBecomesOk ==
  /\ phase = "polling" /\ containerRunning /\ ~healthy
  /\ healthy' = TRUE
  /\ UNCHANGED <<phase, containerRunning, kvToken>>

HealthPassed ==
  /\ phase = "polling" /\ containerRunning /\ healthy
  /\ phase' = "ready"
  /\ kvToken' = TRUE
  /\ UNCHANGED <<containerRunning, healthy>>

StartFailed ==
  /\ phase \in {"starting", "polling"}
  /\ phase' = "failed"
  /\ kvToken' = FALSE
  /\ containerRunning' = FALSE
  /\ healthy' = FALSE

StartFailedDestroyError ==
  /\ phase = "polling" /\ containerRunning
  /\ phase' = "failed"
  /\ kvToken' = FALSE
  /\ UNCHANGED <<containerRunning, healthy>>

ContainerDied ==
  /\ containerRunning
  /\ containerRunning' = FALSE
  /\ healthy' = FALSE
  /\ phase' = IF phase = "ready" THEN "stopped" ELSE phase
  /\ UNCHANGED <<kvToken>>

DoRestart ==
  /\ phase \in {"stopped", "ready", "failed"}
  /\ phase' = IF containerRunning /\ kvToken THEN "ready" ELSE "stopped"
  /\ UNCHANGED <<containerRunning, healthy, kvToken>>

Next ==
  \/ BeginStart
  \/ ContainerStarted
  \/ HealthBecomesOk
  \/ HealthPassed
  \/ StartFailed
  \/ StartFailedDestroyError
  \/ ContainerDied
  \/ DoRestart

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(ContainerStarted)
  /\ WF_vars(HealthPassed)
  /\ WF_vars(StartFailed)

ReadyImpliesHealthyAndToken ==
  phase = "ready" => containerRunning /\ healthy /\ kvToken

NoTokenWhileUnhealthy ==
  (containerRunning /\ ~healthy) => ~kvToken

StartSettles ==
  (phase \in {"starting", "polling"}) ~> (phase \in {"ready", "failed"})
====
