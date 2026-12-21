---- MODULE OAuthRefresh ----
EXTENDS Naturals

CONSTANTS Callers, MaxVersion

VARIABLES
  asAccess,
  asRefresh,
  revoked,
  vaultAccess,
  vaultRefresh,
  lockHolder,
  pc,
  callerToken,
  refreshCount

vars == <<asAccess, asRefresh, revoked, vaultAccess, vaultRefresh, lockHolder, pc, callerToken, refreshCount>>

Init ==
  /\ asAccess = 1
  /\ asRefresh = 1
  /\ revoked = FALSE
  /\ vaultAccess = 1
  /\ vaultRefresh = 1
  /\ lockHolder = "none"
  /\ pc = [c \in Callers |-> "idle"]
  /\ callerToken = [c \in Callers |-> 0]
  /\ refreshCount = 0

ExpireToken ==
  /\ asAccess < MaxVersion
  /\ asAccess = vaultAccess
  /\ asAccess' = asAccess + 1
  /\ UNCHANGED <<asRefresh, revoked, vaultAccess, vaultRefresh, lockHolder, pc, callerToken, refreshCount>>

FetchBearer(c) ==
  /\ pc[c] = "idle"
  /\ pc' = [pc EXCEPT ![c] = "fetched"]
  /\ callerToken' = [callerToken EXCEPT ![c] = vaultAccess]
  /\ UNCHANGED <<asAccess, asRefresh, revoked, vaultAccess, vaultRefresh, lockHolder, refreshCount>>

CallSucceeds(c) ==
  /\ pc[c] \in {"fetched", "retrying"}
  /\ callerToken[c] = asAccess
  /\ ~revoked
  /\ pc' = [pc EXCEPT ![c] = "done"]
  /\ UNCHANGED <<asAccess, asRefresh, revoked, vaultAccess, vaultRefresh, lockHolder, callerToken, refreshCount>>

CallGets401(c) ==
  /\ pc[c] = "fetched"
  /\ callerToken[c] # asAccess
  /\ pc' = [pc EXCEPT ![c] = "got401"]
  /\ UNCHANGED <<asAccess, asRefresh, revoked, vaultAccess, vaultRefresh, lockHolder, callerToken, refreshCount>>

\* Fixed: Control acquires per-connector lock; if vaultAccess already moved past callerToken[c],
\* return vaultAccess directly without calling the AS or rotating the refresh token again.
BeginRefresh(c) ==
  /\ pc[c] = "got401"
  /\ lockHolder = "none"
  /\ IF vaultAccess # callerToken[c]
     THEN /\ callerToken' = [callerToken EXCEPT ![c] = vaultAccess]
          /\ pc' = [pc EXCEPT ![c] = "retrying"]
          /\ UNCHANGED <<lockHolder>>
     ELSE /\ lockHolder' = c
          /\ pc' = [pc EXCEPT ![c] = "refreshing"]
          /\ UNCHANGED <<callerToken>>
  /\ UNCHANGED <<asAccess, asRefresh, revoked, vaultAccess, vaultRefresh, refreshCount>>

CompleteRefresh(c) ==
  /\ pc[c] = "refreshing"
  /\ lockHolder = c
  /\ IF vaultRefresh = asRefresh
     THEN /\ asRefresh' = asRefresh + 1
          /\ vaultRefresh' = asRefresh + 1
          /\ vaultAccess' = asAccess
          /\ callerToken' = [callerToken EXCEPT ![c] = asAccess]
          /\ revoked' = revoked
     ELSE /\ revoked' = TRUE
          /\ UNCHANGED <<asRefresh, vaultRefresh, vaultAccess, callerToken>>
  /\ refreshCount' = refreshCount + 1
  /\ lockHolder' = "none"
  /\ pc' = [pc EXCEPT ![c] = "retrying"]
  /\ UNCHANGED <<asAccess>>

Next ==
  \/ ExpireToken
  \/ \E c \in Callers : FetchBearer(c) \/ CallSucceeds(c) \/ CallGets401(c) \/ BeginRefresh(c) \/ CompleteRefresh(c)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ asAccess \in 1..MaxVersion
  /\ vaultAccess \in 1..MaxVersion
  /\ lockHolder \in Callers \cup {"none"}

AtMostOneRefreshPerExpiry == refreshCount <= (asAccess - 1)
NeverRevoked == ~revoked
====
