import { VolumeUpIcon } from "@earendil-works/elanor-icons-react/volume-up";
import { StopIcon } from "@earendil-works/elanor-icons-react/stop";
import { IconButton } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import {
  currentReadAloudStop,
  startReadAloudSession,
  stopReadAloud,
} from "./read-aloud-session.ts";
import type { ReadAloudPhase } from "./read-aloud-session.ts";

export function ReadAloud({ text }: { text: string }) {
  const [phase, setPhase] = useState<ReadAloudPhase>("idle");
  const reading = phase === "reading";
  const failed = phase === "failed";
  useEffect(() => {
    if (reading) {
      const stop = currentReadAloudStop();
      return () => {
        if (stop === currentReadAloudStop()) {
          stop?.();
        }
      };
    }
    return undefined;
  }, [reading]);
  if (!("speechSynthesis" in window)) {
    return null;
  }
  function toggle() {
    if (reading) {
      stopReadAloud();
      return;
    }
    startReadAloudSession(text, speechSynthesis, setPhase);
  }
  return (
    <>
      <IconButton
        density="compact"
        hierarchy="tertiary"
        aria-label={reading ? "Stop reading" : "Read answer aloud"}
        onClick={toggle}
      >
        {reading ? <StopIcon /> : <VolumeUpIcon />}
      </IconButton>
      {failed && <span role="status">Speech unavailable.</span>}
    </>
  );
}
