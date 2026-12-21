---------------------------- MODULE RunnerBridge ----------------------------
\* Models the outbound Mac/Rex Runner Durable Object epoch fencing, daemon reconnects,
\* concurrent agent sessions, and revocation.
EXTENDS Naturals

CONSTANTS Sessions, MaxEpoch

VARIABLES
    epoch,          \* Current daemon epoch (0..MaxEpoch)
    daemonOnline,   \* TRUE iff an active daemon WebSocket exists for `epoch`
    revoked,        \* TRUE iff the runner token has been revoked
    sessionState,   \* [Sessions -> {"closed", "active"}]
    sessionEpoch    \* [Sessions -> 0..MaxEpoch]

vars == <<epoch, daemonOnline, revoked, sessionState, sessionEpoch>>

TypeOK ==
    /\ epoch \in 0..MaxEpoch
    /\ daemonOnline \in BOOLEAN
    /\ revoked \in BOOLEAN
    /\ sessionState \in [Sessions -> {"closed", "active"}]
    /\ sessionEpoch \in [Sessions -> 0..MaxEpoch]

Init ==
    /\ epoch = 0
    /\ daemonOnline = FALSE
    /\ revoked = FALSE
    /\ sessionState = [s \in Sessions |-> "closed"]
    /\ sessionEpoch = [s \in Sessions |-> 0]

\* Daemon connects or reconnects: bumps epoch and closes any prior-epoch agent sessions.
DaemonConnect ==
    /\ ~revoked
    /\ epoch < MaxEpoch
    /\ epoch' = epoch + 1
    /\ daemonOnline' = TRUE
    /\ sessionState' = [s \in Sessions |-> "closed"]
    /\ sessionEpoch' = [s \in Sessions |-> 0]
    /\ UNCHANGED revoked

\* Live daemon disconnects: marks offline and closes all active agent sessions.
DaemonDisconnect ==
    /\ daemonOnline
    /\ daemonOnline' = FALSE
    /\ sessionState' = [s \in Sessions |-> "closed"]
    /\ sessionEpoch' = [s \in Sessions |-> 0]
    /\ UNCHANGED <<epoch, revoked>>

\* Agent opens a pi-env session when daemon is online.
OpenSession(s) ==
    /\ daemonOnline
    /\ ~revoked
    /\ sessionState[s] = "closed"
    /\ sessionState' = [sessionState EXCEPT ![s] = "active"]
    /\ sessionEpoch' = [sessionEpoch EXCEPT ![s] = epoch]
    /\ UNCHANGED <<epoch, daemonOnline, revoked>>

\* Agent or daemon closes one session.
CloseSession(s) ==
    /\ sessionState[s] = "active"
    /\ sessionState' = [sessionState EXCEPT ![s] = "closed"]
    /\ sessionEpoch' = [sessionEpoch EXCEPT ![s] = 0]
    /\ UNCHANGED <<epoch, daemonOnline, revoked>>

\* Owner revokes runner: severs daemon and all active agent sessions permanently.
RevokeRunner ==
    /\ ~revoked
    /\ revoked' = TRUE
    /\ daemonOnline' = FALSE
    /\ sessionState' = [s \in Sessions |-> "closed"]
    /\ sessionEpoch' = [s \in Sessions |-> 0]
    /\ UNCHANGED epoch

\* Owner re-registers a revoked runner with a fresh token (stays offline until daemon connects).
ReRegisterRunner ==
    /\ revoked
    /\ revoked' = FALSE
    /\ UNCHANGED <<epoch, daemonOnline, sessionState, sessionEpoch>>

\* Bounded-epoch stuttering so TLC checks invariants across the entire finite state space without false deadlock.
Done ==
    /\ (revoked \/ (epoch = MaxEpoch /\ ~daemonOnline))
    /\ UNCHANGED vars

Next ==
    \/ DaemonConnect
    \/ DaemonDisconnect
    \/ \E s \in Sessions : OpenSession(s)
    \/ \E s \in Sessions : CloseSession(s)
    \/ RevokeRunner
    \/ ReRegisterRunner
    \/ Done

Spec == Init /\ [][Next]_vars

\* Safety 1: No active agent session survives daemon disconnect or revocation.
NoSessionSurvivesDisconnect ==
    (~daemonOnline \/ revoked) => \A s \in Sessions : sessionState[s] = "closed"

\* Safety 2: Every active session is fenced strictly to the current live daemon epoch.
SessionEpochMatchesDaemon ==
    \A s \in Sessions : sessionState[s] = "active" => (daemonOnline /\ sessionEpoch[s] = epoch)

\* Safety 3: A revoked runner can never be online.
RevokedRunnerCannotConnect ==
    revoked => ~daemonOnline

================================================================================
