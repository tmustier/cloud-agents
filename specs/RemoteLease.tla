---- MODULE RemoteLease ----
\* Models RemoteMachine VM lease lifecycle (starting, running, paused, dead)
\* and renewal outcomes (ok, 404 dead, 409 paused, transient 5xx).
VARIABLES phase, installed, expired
vars == <<phase, installed, expired>>

Init ==
  /\ phase = "none"
  /\ installed = FALSE
  /\ expired = FALSE

Create ==
  /\ phase \in {"none", "dead"}
  /\ phase' = "starting"
  /\ installed' = FALSE
  /\ expired' = FALSE

InstallSucceeds ==
  /\ phase = "starting"
  /\ phase' = "running"
  /\ installed' = TRUE
  /\ expired' = FALSE

InstallFails ==
  /\ phase = "starting"
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE

CrashWhileStarting ==
  /\ phase = "starting"
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE

RenewOk ==
  /\ phase = "running" /\ ~expired
  /\ expired' = FALSE
  /\ UNCHANGED <<phase, installed>>

RenewTransientFail ==
  /\ phase = "running" /\ ~expired
  /\ UNCHANGED vars

RenewPaused409 ==
  /\ phase = "running"
  /\ phase' = "paused"
  /\ expired' = FALSE
  /\ UNCHANGED <<installed>>

RenewDead404 ==
  /\ phase = "running"
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE

LeaseExpires ==
  /\ phase = "running" /\ ~expired
  /\ expired' = TRUE
  /\ UNCHANGED <<phase, installed>>

Pause ==
  /\ phase = "running"
  /\ phase' = "paused"
  /\ expired' = FALSE
  /\ UNCHANGED <<installed>>

Resume ==
  /\ phase = "paused" \/ (phase = "running" /\ expired)
  /\ phase' = "running"
  /\ installed' = TRUE
  /\ expired' = FALSE

Destroy ==
  /\ phase \in {"starting", "running", "paused"}
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE

Next ==
  \/ Create
  \/ InstallSucceeds
  \/ InstallFails
  \/ CrashWhileStarting
  \/ RenewOk
  \/ RenewTransientFail
  \/ RenewPaused409
  \/ RenewDead404
  \/ LeaseExpires
  \/ Pause
  \/ Resume
  \/ Destroy

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(InstallSucceeds)

RunningImpliesInstalled ==
  phase = "running" => installed

StartingNeverInstalled ==
  phase = "starting" => ~installed

DeadNeverExpired ==
  phase = "dead" => ~expired /\ ~installed
====
