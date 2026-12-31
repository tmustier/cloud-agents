---- MODULE RunnerSession ----
EXTENDS Naturals

\* Models Runner DO hibernated WebSocket sessions & epoch fencing:
\* daemon (connecting | ready | closing) and agent (connecting | ready | closing),
\* tokenHash preservation across hibernation, and pre-ready binary frame gating.
VARIABLES epoch, controlHash,
          daemonEpoch, daemonPhase, daemonHash,
          agentEpoch, agentPhase,
          forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent,
          openSentCount, closeSentCount

vars == <<epoch, controlHash,
          daemonEpoch, daemonPhase, daemonHash,
          agentEpoch, agentPhase,
          forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent,
          openSentCount, closeSentCount>>

MaxEpoch == 2

Init ==
  /\ epoch = 0
  /\ controlHash = 1
  /\ daemonEpoch = 0
  /\ daemonPhase = "none"
  /\ daemonHash = 0
  /\ agentEpoch = 0
  /\ agentPhase = "none"
  /\ forwardedBeforeReady = FALSE
  /\ forwardedStaleEpoch = FALSE
  /\ duplicateCloseSent = FALSE
  /\ openSentCount = 0
  /\ closeSentCount = 0

DaemonConnect ==
  /\ epoch < MaxEpoch
  /\ epoch' = epoch + 1
  /\ daemonEpoch' = epoch + 1
  /\ daemonPhase' = "connecting"
  /\ daemonHash' = controlHash
  /\ agentPhase' = IF agentPhase = "none" THEN "none" ELSE "closing"
  /\ openSentCount' = 0
  /\ closeSentCount' = 0
  /\ UNCHANGED <<controlHash, agentEpoch, forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent>>

DaemonHello ==
  /\ daemonPhase = "connecting"
  /\ daemonEpoch = epoch
  /\ daemonHash = controlHash
  /\ daemonPhase' = "ready"
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonHash,
                 agentEpoch, agentPhase, forwardedBeforeReady, forwardedStaleEpoch,
                 duplicateCloseSent, openSentCount, closeSentCount>>

RotateToken ==
  /\ controlHash = 1
  /\ controlHash' = 2
  /\ UNCHANGED <<epoch, daemonEpoch, daemonPhase, daemonHash,
                 agentEpoch, agentPhase, forwardedBeforeReady, forwardedStaleEpoch,
                 duplicateCloseSent, openSentCount, closeSentCount>>

DaemonHelloUnauthorized ==
  /\ daemonPhase = "connecting"
  /\ daemonEpoch = epoch
  /\ daemonHash # controlHash
  /\ epoch < MaxEpoch
  /\ epoch' = epoch + 1
  /\ daemonPhase' = "closing"
  /\ agentPhase' = IF agentPhase = "none" THEN "none" ELSE "closing"
  /\ UNCHANGED <<controlHash, daemonEpoch, daemonHash, agentEpoch,
                 forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent,
                 openSentCount, closeSentCount>>

AgentConnect ==
  /\ daemonPhase \in {"connecting", "ready"}
  /\ daemonEpoch = epoch
  /\ daemonHash = controlHash
  /\ agentPhase \in {"none", "closing"}
  /\ agentEpoch' = epoch
  /\ agentPhase' = "connecting"
  /\ openSentCount' = 0
  /\ closeSentCount' = 0
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonPhase, daemonHash,
                 forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent>>

AgentReady ==
  /\ agentPhase = "connecting"
  /\ agentEpoch = epoch
  /\ daemonPhase \in {"connecting", "ready"}
  /\ daemonEpoch = epoch
  /\ agentPhase' = "ready"
  /\ openSentCount' = openSentCount + 1
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonPhase, daemonHash,
                 agentEpoch, forwardedBeforeReady, forwardedStaleEpoch,
                 duplicateCloseSent, closeSentCount>>

AgentBinaryFrame ==
  /\ agentPhase \in {"connecting", "ready", "closing"}
  /\ LET canForward == agentEpoch = epoch /\ agentPhase = "ready" /\ daemonEpoch = epoch /\ daemonPhase \in {"connecting", "ready"}
     IN /\ forwardedBeforeReady' = (forwardedBeforeReady \/ (canForward /\ agentPhase # "ready"))
        /\ forwardedStaleEpoch' = (forwardedStaleEpoch \/ (canForward /\ agentEpoch # epoch))
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonPhase, daemonHash,
                 agentEpoch, agentPhase, duplicateCloseSent, openSentCount, closeSentCount>>

AgentEnd ==
  /\ agentPhase \in {"connecting", "ready", "closing"}
  /\ LET wasClosing == agentPhase = "closing"
         wasReady == agentPhase = "ready" /\ agentEpoch = epoch
         daemonAlive == daemonEpoch = epoch /\ daemonPhase \in {"connecting", "ready"}
         sendsClose == ~wasClosing /\ wasReady /\ daemonAlive
     IN /\ agentPhase' = "closing"
        /\ closeSentCount' = IF sendsClose THEN closeSentCount + 1 ELSE closeSentCount
        /\ duplicateCloseSent' = (duplicateCloseSent \/ (sendsClose /\ closeSentCount >= 1))
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonPhase, daemonHash,
                 agentEpoch, forwardedBeforeReady, forwardedStaleEpoch, openSentCount>>

DaemonEnd ==
  /\ daemonPhase \in {"connecting", "ready"}
  /\ daemonEpoch = epoch
  /\ daemonPhase' = "closing"
  /\ agentPhase' = IF agentPhase = "none" THEN "none" ELSE "closing"
  /\ UNCHANGED <<epoch, controlHash, daemonEpoch, daemonHash, agentEpoch,
                 forwardedBeforeReady, forwardedStaleEpoch, duplicateCloseSent,
                 openSentCount, closeSentCount>>

Next ==
  \/ DaemonConnect
  \/ DaemonHello
  \/ RotateToken
  \/ DaemonHelloUnauthorized
  \/ AgentConnect
  \/ AgentReady
  \/ AgentBinaryFrame
  \/ AgentEnd
  \/ DaemonEnd

Spec == Init /\ [][Next]_vars

NoPreReadyForward == ~forwardedBeforeReady
NoStaleEpochForward == ~forwardedStaleEpoch
NoDuplicateOpenOrClose == openSentCount <= 1 /\ closeSentCount <= 1 /\ ~duplicateCloseSent
CloseOnlyAfterOpen == closeSentCount <= openSentCount
====
