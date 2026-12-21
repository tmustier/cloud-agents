---- MODULE WorkspacePersistence ----
EXTENDS Naturals

CONSTANTS MaxVersion, MaxImage

VARIABLES
  currentImage,       \* Worker's current sandbox image digest (1..MaxImage)
  running,            \* container running flag
  liveImage,          \* image version of the running container (0 if stopped)
  liveVersion,        \* workspace version inside running container
  dirty,              \* TRUE if workspace modified since last save
  savedR2Version,     \* latest workspace version durably backed up to R2
  savedSnapVersion,   \* workspace version inside stored containerSnapshot (0 = none)
  savedSnapImage,     \* image digest of stored containerSnapshot (0 = none)
  snapCorrupt         \* TRUE if Cloudflare's containerSnapshot expired/fails to boot

vars == <<currentImage, running, liveImage, liveVersion, dirty, savedR2Version, savedSnapVersion, savedSnapImage, snapCorrupt>>

Init ==
  /\ currentImage = 1
  /\ running = FALSE
  /\ liveImage = 0
  /\ liveVersion = 0
  /\ dirty = FALSE
  /\ savedR2Version = 0
  /\ savedSnapVersion = 0
  /\ savedSnapImage = 0
  /\ snapCorrupt = FALSE

\* Container starts: fast path via containerSnapshot if image matches and snapshot works; else fresh image + R2 restore.
StartFromSnapshot ==
  /\ ~running
  /\ savedSnapVersion > 0
  /\ savedSnapImage = currentImage
  /\ ~snapCorrupt
  /\ running' = TRUE
  /\ liveImage' = currentImage
  /\ liveVersion' = savedSnapVersion
  /\ dirty' = FALSE
  /\ UNCHANGED <<currentImage, savedR2Version, savedSnapVersion, savedSnapImage, snapCorrupt>>

\* Snapshot restore fails (expired/corrupt): clear containerSnapshot handle and fall back to fresh image + R2 restore.
StartFallbackFromR2 ==
  /\ ~running
  /\ \/ savedSnapVersion = 0
     \/ savedSnapImage # currentImage
     \/ snapCorrupt
  /\ running' = TRUE
  /\ liveImage' = currentImage
  /\ liveVersion' = savedR2Version
  /\ dirty' = FALSE
  /\ savedSnapVersion' = IF snapCorrupt \/ savedSnapImage # currentImage THEN 0 ELSE savedSnapVersion
  /\ savedSnapImage' = IF snapCorrupt \/ savedSnapImage # currentImage THEN 0 ELSE savedSnapImage
  /\ snapCorrupt' = FALSE
  /\ UNCHANGED <<currentImage, savedR2Version>>

\* Agent edits files in /workspace
EditWorkspace ==
  /\ running
  /\ liveVersion < MaxVersion
  /\ liveVersion' = liveVersion + 1
  /\ dirty' = TRUE
  /\ UNCHANGED <<currentImage, running, liveImage, savedR2Version, savedSnapVersion, savedSnapImage, snapCorrupt>>

\* Save workspace: write R2 backup first, then best-effort containerSnapshot
SaveWorkspace(snapSucceeds) ==
  /\ running
  /\ dirty
  /\ savedR2Version' = liveVersion
  /\ dirty' = FALSE
  /\ IF snapSucceeds
     THEN /\ savedSnapVersion' = liveVersion
          /\ savedSnapImage' = liveImage
          /\ snapCorrupt' = FALSE
     ELSE /\ savedSnapVersion' = 0
          /\ savedSnapImage' = 0
          /\ snapCorrupt' = FALSE
  /\ UNCHANGED <<currentImage, running, liveImage, liveVersion>>

\* Container stops cleanly (after save) or after idle timeout (once already saved at idle)
StopContainer ==
  /\ running
  /\ ~dirty
  /\ running' = FALSE
  /\ liveImage' = 0
  /\ UNCHANGED <<currentImage, liveVersion, dirty, savedR2Version, savedSnapVersion, savedSnapImage, snapCorrupt>>

\* Worker deploys a new sandbox container image
UpgradeImage ==
  /\ ~running
  /\ currentImage < MaxImage
  /\ currentImage' = currentImage + 1
  /\ UNCHANGED <<running, liveImage, liveVersion, dirty, savedR2Version, savedSnapVersion, savedSnapImage, snapCorrupt>>

\* Cloudflare expires an old container snapshot in the background
ExpireSnapshot ==
  /\ ~running
  /\ savedSnapVersion > 0
  /\ ~snapCorrupt
  /\ snapCorrupt' = TRUE
  /\ UNCHANGED <<currentImage, running, liveImage, liveVersion, dirty, savedR2Version, savedSnapVersion, savedSnapImage>>

Next ==
  \/ StartFromSnapshot
  \/ StartFallbackFromR2
  \/ EditWorkspace
  \/ SaveWorkspace(TRUE)
  \/ SaveWorkspace(FALSE)
  \/ StopContainer
  \/ UpgradeImage
  \/ ExpireSnapshot

Spec == Init /\ [][Next]_vars

\* Every booted container matches the current image (never boots stale image snapshot)
ImageMatchesLive == running => (liveImage = currentImage)

\* Saved workspace edits are never lost across stop, snapshot failure, snapshot expiry, or image upgrade
NoDataLossAfterSave == running => (liveVersion >= savedR2Version)
====
