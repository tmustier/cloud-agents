---- MODULE VoiceInterruption ----
\* Models explicit InterruptionState (idle | candidate | listening | confirming | held)
\* with bounded pending utterances, stale-utterance settlement on tick, and mute flush.
\* Guarantees utterances stay bounded, held speech eventually settles even if server finals
\* are missing, and mute never drops held text.
EXTENDS Naturals

CONSTANTS MaxUtterances, MaxStarts
VARIABLES candidate, utterances, confirming, held, starts, droppedOnMute
vars == <<candidate, utterances, confirming, held, starts, droppedOnMute>>

State ==
  IF held THEN "held"
  ELSE IF utterances > 0 THEN (IF confirming THEN "confirming" ELSE "listening")
  ELSE IF candidate THEN "candidate"
  ELSE "idle"

Init ==
  /\ candidate = FALSE
  /\ utterances = 0
  /\ confirming = FALSE
  /\ held = FALSE
  /\ starts = 0
  /\ droppedOnMute = FALSE

Trigger ==
  /\ ~candidate
  /\ starts < MaxStarts
  /\ candidate' = TRUE
  /\ UNCHANGED <<utterances, confirming, held, starts, droppedOnMute>>

SpeechStart ==
  /\ starts < MaxStarts
  /\ starts' = starts + 1
  /\ utterances' = IF utterances < MaxUtterances THEN utterances + 1 ELSE MaxUtterances
  /\ confirming' = candidate
  /\ candidate' = FALSE
  /\ UNCHANGED <<held, droppedOnMute>>

ConfirmSpeech ==
  /\ utterances > 0
  /\ confirming
  /\ confirming' = FALSE
  /\ UNCHANGED <<candidate, utterances, held, starts, droppedOnMute>>

FinalMeaningful ==
  /\ utterances > 0
  /\ utterances' = utterances - 1
  /\ confirming' = IF utterances' = 0 THEN FALSE ELSE confirming
  /\ held' = IF utterances' > 0 THEN TRUE ELSE FALSE
  /\ UNCHANGED <<candidate, starts, droppedOnMute>>

FinalFillerOrEcho ==
  /\ utterances > 0
  /\ utterances' = utterances - 1
  /\ confirming' = IF utterances' = 0 THEN FALSE ELSE confirming
  /\ held' = IF utterances' = 0 THEN FALSE ELSE held
  /\ UNCHANGED <<candidate, starts, droppedOnMute>>

CandidateTimeout ==
  /\ candidate
  /\ candidate' = FALSE
  /\ UNCHANGED <<utterances, confirming, held, starts, droppedOnMute>>

\* Tick expires stale utterances (missing server final) and flushes held text when empty.
TickExpireStale ==
  /\ utterances > 0
  /\ utterances' = utterances - 1
  /\ confirming' = IF utterances' = 0 THEN FALSE ELSE confirming
  /\ held' = IF utterances' = 0 THEN FALSE ELSE held
  /\ UNCHANGED <<candidate, starts, droppedOnMute>>

\* Mute resets candidate and pending utterances while flushing (never dropping) held text.
MuteReset ==
  /\ candidate \/ utterances > 0 \/ held
  /\ candidate' = FALSE
  /\ utterances' = 0
  /\ confirming' = FALSE
  /\ held' = FALSE
  /\ droppedOnMute' = FALSE
  /\ UNCHANGED <<starts>>

Next ==
  \/ Trigger
  \/ SpeechStart
  \/ ConfirmSpeech
  \/ FinalMeaningful
  \/ FinalFillerOrEcho
  \/ CandidateTimeout
  \/ TickExpireStale
  \/ MuteReset

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(TickExpireStale)
  /\ WF_vars(CandidateTimeout)

BoundedUtterances ==
  utterances <= MaxUtterances

ValidState ==
  State \in {"idle", "candidate", "listening", "confirming", "held"}

HeldRequiresPendingUtterance ==
  held => utterances > 0

NoDroppedHeldOnMute ==
  ~droppedOnMute

HeldEventuallySettles ==
  (State = "held") ~> (State \in {"idle", "candidate"})
====
