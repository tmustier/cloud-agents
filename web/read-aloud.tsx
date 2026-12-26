import { VolumeUpIcon } from "@earendil-works/elanor-icons-react/volume-up";
import { StopIcon } from "@earendil-works/elanor-icons-react/stop";
import { IconButton } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";

let stopReading: (() => void) | undefined;

export function ReadAloud({ text }: { text: string }) {
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (reading) {
      const stop = stopReading;
      return () => {
        if (stop === stopReading) {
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
    stopReading?.();
    if (reading) {
      return;
    }
    setFailed(false);
    setReading(true);
    const stop = () => {
      stopReading = undefined;
      speechSynthesis.cancel();
      setReading(false);
    };
    stopReading = stop;
    const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
    const sentences = segmenter.segment(text)[Symbol.iterator]();
    function next() {
      if (stopReading !== stop) {
        return;
      }
      const part = sentences.next();
      if (part.done) {
        stop();
        return;
      }
      const speech = new SpeechSynthesisUtterance(part.value.segment);
      speech.onend = next;
      speech.onerror = () => {
        if (stopReading === stop) {
          stop();
          setFailed(true);
        }
      };
      speechSynthesis.speak(speech);
    }
    next();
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
