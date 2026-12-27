import { CallIcon } from "@earendil-works/elanor-icons-react/call";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, IconButton } from "@earendil-works/elanor-react";
import { useLayoutEffect, useRef, useState } from "react";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { dictation, record, voiceSamples, wav } from "./record.ts";
import { liveDictation } from "./dictation.ts";
import { microphone } from "./microphone.ts";
import { startCall } from "./voice-call.ts";
import { AUDIO_MODEL } from "./draft.ts";
import { api } from "./api.ts";

type Voice = {
  model: string | undefined;
  pending: boolean;
  insert: (result: File | string) => void;
  task: ((text: string, reply: (answer: string) => void) => Promise<void>) | undefined;
  report: (problem: Problem | undefined) => void;
};

type Active = { calling: boolean; status: string; finish?: () => void };

export function useVoice(options: Voice) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const [words, setWords] = useState("");
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = transcript.current;
    if (box) {
      box.scrollTop = box.scrollHeight;
    }
  }, [words]);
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
  const start = async (calling: boolean) => {
    if (current.current) {
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    const update = (status: string) => {
      if (!signal.aborted) {
        setActive({ calling, status });
      }
    };
    let samples: Float32Array | undefined;

    options.report(undefined);
    try {
      if (calling) {
        update("Connecting…");
        let speak: ((reply: string) => void) | undefined;
        await startCall(
          signal,
          (text) => {
            if (!signal.aborted && text.trim()) {
              latest.current
                .task?.(text, (answer) => speak?.(answer))
                .catch((error: unknown) => {
                  speak?.("Delivery failed. The task was not sent to the agent.");
                  options.report({
                    ...problemOf(error),
                    text: `Couldn’t send “${text}”: ${problemOf(error).text}`,
                  });
                });
            }
          },
          update,
          (publish) => {
            speak = publish;
            return () => {
              speak = undefined;
            };
          },
        );
        return;
      }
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
          (finish) => setActive({ calling, status: "Recording", finish }),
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
    recording: active !== undefined && !active.calling,
    buttons: !saved && active === undefined && (
      <>
        <IconButton
          hierarchy="tertiary"
          aria-label={label}
          title={label}
          disabled={options.pending || !options.model}
          onClick={() => void start(false)}
        >
          <MicIcon />
        </IconButton>
        {options.task && (
          <IconButton
            hierarchy="tertiary"
            aria-label="Start voice call"
            title="Talk to Codex Live and send tasks to this agent"
            onClick={() => void start(true)}
          >
            <CallIcon />
          </IconButton>
        )}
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
      active && (
        <>
          {words && (
            <div className="dictation" ref={transcript} aria-live="polite">
              {words}
            </div>
          )}
          <div className="voice">
            {active.calling ? <CallIcon /> : <MicIcon />}
            <span role="status">{active.status}</span>
            <Button density="compact" hierarchy="tertiary" onClick={cancel}>
              {active.calling ? "Hang up" : "Cancel"}
            </Button>
            {active.finish && (
              <Button density="compact" onClick={active.finish}>
                Finish
              </Button>
            )}
          </div>
        </>
      )
    ),
  };
}
