---- MODULE MicLease ----
\* Models generation-tagged MicLeaseState (idle | owned { token }) with re-entrant
\* acquisition inside onLost(), voluntary release, and global ownerSignal abort.
\* Guarantees at most one active observer set and no leaked listeners on re-entrancy.
EXTENDS Naturals

CONSTANTS MaxTokens
VARIABLES phase, ownerToken, nextToken, activeListeners, inOnLost, pendingOuterToken
vars == <<phase, ownerToken, nextToken, activeListeners, inOnLost, pendingOuterToken>>

Init ==
  /\ phase = "idle"
  /\ ownerToken = 0
  /\ nextToken = 0
  /\ activeListeners = 0
  /\ inOnLost = FALSE
  /\ pendingOuterToken = 0

\* Fast-path acquire when idle and not inside a re-entrant callback.
AcquireFromIdle ==
  /\ phase = "idle"
  /\ ~inOnLost
  /\ pendingOuterToken = 0
  /\ nextToken < MaxTokens
  /\ nextToken' = nextToken + 1
  /\ phase' = "owned"
  /\ ownerToken' = nextToken + 1
  /\ activeListeners' = 1
  /\ UNCHANGED <<inOnLost, pendingOuterToken>>

\* Outer acquire begins while owned: allocates token, releases previous owner, enters onLost.
BeginReplaceAcquire ==
  /\ phase = "owned"
  /\ ~inOnLost
  /\ pendingOuterToken = 0
  /\ nextToken < MaxTokens
  /\ nextToken' = nextToken + 1
  /\ pendingOuterToken' = nextToken + 1
  /\ phase' = "idle"
  /\ ownerToken' = 0
  /\ activeListeners' = 0
  /\ inOnLost' = TRUE

\* Re-entrant acquire inside onLost wins cleanly with a newer token.
ReentrantAcquireInOnLost ==
  /\ inOnLost
  /\ phase = "idle"
  /\ nextToken < MaxTokens
  /\ nextToken' = nextToken + 1
  /\ phase' = "owned"
  /\ ownerToken' = nextToken + 1
  /\ activeListeners' = 1
  /\ inOnLost' = FALSE
  /\ UNCHANGED <<pendingOuterToken>>

\* onLost returns without re-acquiring.
FinishOnLostNoAcquire ==
  /\ inOnLost
  /\ inOnLost' = FALSE
  /\ UNCHANGED <<phase, ownerToken, nextToken, activeListeners, pendingOuterToken>>

\* Outer acquire resumes after onLost: only commits if its token is still newest and lease is idle.
CompleteOuterAcquire ==
  /\ ~inOnLost
  /\ pendingOuterToken > 0
  /\ IF pendingOuterToken = nextToken /\ phase = "idle"
     THEN /\ phase' = "owned"
          /\ ownerToken' = pendingOuterToken
          /\ activeListeners' = 1
     ELSE /\ UNCHANGED <<phase, ownerToken, activeListeners>>
  /\ pendingOuterToken' = 0
  /\ UNCHANGED <<nextToken, inOnLost>>

\* Voluntary release or abort by current owner.
Release ==
  /\ phase = "owned"
  /\ ~inOnLost
  /\ pendingOuterToken = 0
  /\ phase' = "idle"
  /\ ownerToken' = 0
  /\ activeListeners' = 0
  /\ UNCHANGED <<nextToken, inOnLost, pendingOuterToken>>

Next ==
  \/ AcquireFromIdle
  \/ BeginReplaceAcquire
  \/ ReentrantAcquireInOnLost
  \/ FinishOnLostNoAcquire
  \/ CompleteOuterAcquire
  \/ Release

Spec ==
  /\ Init
  /\ [][Next]_vars

AtMostOneActiveListener ==
  activeListeners <= 1

IdleHasNoListeners ==
  phase = "idle" => activeListeners = 0 /\ ownerToken = 0

OwnedHasSingleListener ==
  phase = "owned" => activeListeners = 1 /\ ownerToken > 0 /\ ownerToken <= nextToken
====
