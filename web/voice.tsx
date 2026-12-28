import { CallIcon } from "@earendil-works/elanor-icons-react/call";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, IconButton } from "@earendil-works/elanor-react";
import { useLayoutEffect, useRef, useState } from "react";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { dictation, record, voiceSamples, wav } from "./record.ts";
import { liveDictation } from "./dictation.ts";
import { microphone } from "./microphone.ts";
import { liveCall, useLiveCall } from "./live-call.ts";
import type { SpokenTask } from "./live-call.ts";
import { AUDIO_MODEL } from "./draft.ts";
import { api } from "./api.ts";

type Voice = {
  model: string | undefined;
  pending: boolean;
  insert: (result: File | string) => void;
  task: SpokenTask;
  report: (problem: Problem | undefined) => void;
};

type Active = { status: string; finish?: () => void };

function CallMeter({ analyser }: { analyser: AnalyserNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const [silent, setSilent] = useState(false);
  const [available, setAvailable] = useState(false);
  useLayoutEffect(() => {
    const audio = analyser.context;
    const samples = new Float32Array(analyser.fftSize);
    let frame: number;
    let detected = false;
    // agent-default (not a user rule): 2026-12-27
    const quiet = setTimeout(() => setSilent(true), 5000);
    const measure = () => {
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const value of samples) {
        power += value * value;
      }
      const rms = Math.sqrt(power / samples.length);
      if (!detected && rms > 0) {
        detected = true;
        clearTimeout(quiet);
        setSilent(false);
      }
      if (bar.current) {
        // agent-default (not a user rule): 2026-12-27
        bar.current.style.transform = `scaleX(${Math.min(1, Math.sqrt(rms * 5))})`;
      }
      frame = requestAnimationFrame(measure);
    };
    const changed = () => setAvailable(audio.state === "running");
    audio.addEventListener("statechange", changed);
    changed();
    measure();
    return () => {
      clearTimeout(quiet);
      cancelAnimationFrame(frame);
      audio.removeEventListener("statechange", changed);
    };
  }, [analyser]);
  if (!available) {
    return null;
  }
  return silent ? (
    <small>No mic sound</small>
  ) : (
    <div className="mic-level" aria-label="Microphone level" role="img">
      <div ref={bar} />
    </div>
  );
}

export function useVoice(options: Voice) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
    liveCall.use(options);
  });
  const call = useLiveCall();
  const [words, setWords] = useState("");
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = transcript.current;
    if (box) {
      box.scrollTop = box.scrollHeight;
    }
  }, [words, call?.captions]);
  const [saved, setSaved] = useState<File>();
  const [active, setActive] = useState<Active>();
  const current = useRef<AbortController>(undefined);
  const cancel = () => {
    current.current?.abort();
    current.current = undefined;
    setActive(undefined);
    setWords("");
  };
  useLayoutEffect(() => {
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      current.current?.abort();
    };
  }, []);
  const start = async () => {
    if (current.current) {
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    const update = (status: string) => {
      if (!signal.aborted) {
        setActive({ status });
      }
    };
    let samples: Float32Array | undefined;

    options.report(undefined);
    try {
      update("Waiting for microphone…");
      const attach = options.model === AUDIO_MODEL;
      const live = liveDictation(signal, api.transcribe, setWords);
      const tap = attach ? undefined : await microphone(signal, live.feed);
      let streaming = false;
      let audio: Blob;
      try {
        signal.throwIfAborted();
        audio = await record(
          signal,
          (finish) => setActive({ status: "Recording", finish }),
          (stream) => tap?.connect(stream),
        );
      } finally {
        streaming = tap?.close() ?? false;
      }
      signal.throwIfAborted();
      update(attach ? "Preparing audio…" : "Transcribing…");
      if (streaming) {
        const spoken = await live.finish();
        signal.throwIfAborted();
        if (spoken) {
          latest.current.insert(spoken);
          return;
        }
      }
      samples = await voiceSamples(audio);
      signal.throwIfAborted();
      if (attach) {
        const file = wav(samples);
        if (file.size > 25_000_000) {
          throw new Error(
            "Voice messages can be up to 8 min 40 sec (25 MB). Save this recording and attach a shorter clip.",
          );
        }
        latest.current.insert(file);
        return;
      }
      const parts = [];
      for (const take of dictation(samples)) {
        parts.push(await api.transcribe(take, signal));
      }
      const result = parts.join(" ").trim();
      signal.throwIfAborted();
      if (!result) {
        throw new Error("No speech detected. Try again.");
      }
      latest.current.insert(result);
    } catch (error) {
      if (!signal.aborted) {
        if (samples?.length) {
          setSaved(wav(samples));
        }
        options.report(problemOf(error));
      }
    } finally {
      if (current.current === controller) {
        cancel();
      }
    }
  };
  const label = options.model === AUDIO_MODEL ? "Record voice message" : "Dictate message";
  return {
    recover: (file: File) => setSaved(file),
    recording: active !== undefined,
    buttons: !saved && !active && !call && (
      <>
        <IconButton
          hierarchy="tertiary"
          aria-label={label}
          title={label}
          disabled={options.pending || !options.model}
          onClick={() => void start()}
        >
          <MicIcon />
        </IconButton>
        <IconButton
          hierarchy="tertiary"
          aria-label="Start voice call"
          title="Talk to Codex Live, which hands tasks to the agent"
          onClick={() => void liveCall.start()}
        >
          <CallIcon />
        </IconButton>
      </>
    ),
    header: saved ? (
      <div className="voice">
        <Button
          density="compact"
          onClick={() => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(saved);
            link.download = saved.name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 0);
          }}
        >
          Save recording
        </Button>
        <Button
          density="compact"
          hierarchy="tertiary"
          onClick={() => {
            setSaved(undefined);
            options.report(undefined);
          }}
        >
          Discard
        </Button>
      </div>
    ) : (
      <>
        {active && (
          <>
            {words && (
              <div className="dictation" ref={transcript} aria-live="polite">
                {words}
              </div>
            )}
            <div className="voice">
              <MicIcon />
              <span role="status">{active.status}</span>
              <Button density="compact" hierarchy="tertiary" onClick={cancel}>
                Cancel
              </Button>
              {active.finish && (
                <Button density="compact" onClick={active.finish}>
                  Finish
                </Button>
              )}
            </div>
          </>
        )}
        {call && (
          <>
            {call.captions && (call.captions.user || call.captions.assistant) && (
              <div className="dictation call-captions" ref={transcript} aria-live="polite">
                {call.captions.user && (
                  <div>
                    <strong>You</strong> {call.captions.user}
                  </div>
                )}
                {call.captions.assistant && (
                  <div>
                    <strong>Codex</strong> {call.captions.assistant}
                  </div>
                )}
              </div>
            )}
            {call.play && (
              <div className="voice">
                <span>Call audio is blocked.</span>
                <Button density="compact" onClick={call.play}>
                  Enable sound
                </Button>
              </div>
            )}
            <div className="voice">
              {call.meter ? <CallMeter analyser={call.meter} /> : <CallIcon />}
              <span role="status">{call.status}</span>
              <Button density="compact" hierarchy="tertiary" onClick={liveCall.hangUp}>
                Hang up
              </Button>
            </div>
          </>
        )}
      </>
    ),
  };
}
