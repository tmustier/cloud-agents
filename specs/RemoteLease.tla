---- MODULE RemoteLease ----
\* Models RemoteMachine VM lease lifecycle (starting, running, paused, dead)
\* and renewal outcomes (ok, 404 dead, 409 paused, transient 5xx).
VARIABLES phase, installed, expired, capped
vars == <<phase, installed, expired, capped>>

Init ==
  /\ phase = "none"
  /\ installed = FALSE
  /\ expired = FALSE
  /\ capped = FALSE

Create ==
  /\ phase \in {"none", "dead"}
  /\ phase' = "starting"
  /\ installed' = FALSE
  /\ expired' = FALSE
  /\ capped' = FALSE

InstallSucceeds ==
  /\ phase = "starting"
  /\ phase' = "running"
  /\ installed' = TRUE
  /\ expired' = FALSE
  /\ capped' = FALSE

InstallFails ==
  /\ phase = "starting"
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE
  /\ capped' = FALSE

CrashWhileStarting ==
  /\ phase = "starting"
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE
  /\ capped' = FALSE

Renewable == phase = "running" /\ ~expired /\ ~capped

RenewCapped ==
  /\ Renewable
  /\ capped' = TRUE
  /\ UNCHANGED <<phase, installed, expired>>

RenewOk ==
  /\ Renewable
  /\ expired' = FALSE
  /\ capped' = FALSE
  /\ UNCHANGED <<phase, installed>>

RenewTransientFail ==
  /\ Renewable
  /\ UNCHANGED vars

RenewPaused409 ==
  /\ Renewable
  /\ phase' = "paused"
  /\ expired' = FALSE
  /\ capped' = FALSE
  /\ UNCHANGED <<installed>>

RenewDead404 ==
  /\ Renewable
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE
  /\ capped' = FALSE

LeaseExpires ==
  /\ phase = "running" /\ ~expired
  /\ expired' = TRUE
  /\ UNCHANGED <<phase, installed, capped>>

Pause ==
  /\ phase = "running"
  /\ phase' = "paused"
  /\ expired' = FALSE
  /\ capped' = FALSE
  /\ UNCHANGED <<installed>>

Resume ==
  /\ phase = "paused" \/ (phase = "running" /\ expired)
  /\ phase' = "running"
  /\ installed' = TRUE
  /\ expired' = FALSE
  /\ capped' = FALSE

Destroy ==
  /\ phase \in {"starting", "running", "paused"}
  /\ phase' = "dead"
  /\ installed' = FALSE
  /\ expired' = FALSE
  /\ capped' = FALSE

Next ==
  \/ Create
  \/ InstallSucceeds
  \/ InstallFails
  \/ CrashWhileStarting
  \/ RenewCapped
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
  /\ WF_vars(LeaseExpires)

CapEndsRun == capped ~> (expired \/ phase # "running")

CapDisablesRenewal == capped => (phase = "running" /\ ~Renewable)

RunningImpliesInstalled ==
  phase = "running" => installed

StartingNeverInstalled ==
  phase = "starting" => ~installed

DeadNeverExpired ==
  phase = "dead" => ~expired /\ ~installed
====
