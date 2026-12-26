import { CallIcon } from "@earendil-works/elanor-icons-react/call";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, IconButton } from "@earendil-works/elanor-react";
import { useLayoutEffect, useRef, useState } from "react";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { record, voiceFile } from "./record.ts";
import { startCall, transcribe } from "./voice-api.ts";

type Voice = {
  model: string | undefined;
  pending: boolean;
  insert: (result: File | string) => void;
  task: ((text: string) => Promise<void>) | undefined;
  report: (problem: Problem | undefined) => void;
};

type Active = { calling: boolean; status: string; finish?: () => void };
const ASTRA = "openai-codex/gpt-6.3-astra";

export function useVoice(options: Voice) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const [active, setActive] = useState<Active>();
  const current = useRef<AbortController>(undefined);
  const cancel = () => {
    current.current?.abort();
    current.current = undefined;
    setActive(undefined);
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
    options.report(undefined);
    try {
      if (calling) {
        update("Connecting…");
        await startCall(
          signal,
          (text) => {
            if (!signal.aborted && text.trim()) {
              latest.current.task?.(text).catch((error: unknown) =>
                options.report({
                  ...problemOf(error),
                  text: `Couldn’t send “${text}”: ${problemOf(error).text}`,
                }),
              );
            }
          },
          update,
        );
        return;
      }
      update("Waiting for microphone…");
      const audio = await record(signal, (finish) =>
        setActive({ calling, status: "Recording", finish }),
      );
      signal.throwIfAborted();
      const attach = latest.current.model === ASTRA;
      update(attach ? "Preparing audio…" : "Transcribing…");
      const file = await voiceFile(audio);
      signal.throwIfAborted();
      const result = attach ? file : (await transcribe(file, signal)).trim();
      signal.throwIfAborted();
      if (!result) {
        throw new Error("No speech detected. Try again.");
      }
      latest.current.insert(result);
    } catch (error) {
      if (!signal.aborted) {
        options.report(problemOf(error));
      }
    } finally {
      if (current.current === controller) {
        cancel();
      }
    }
  };
  const label = options.model === ASTRA ? "Record voice message" : "Dictate message";
  return {
    recording: active !== undefined && !active.calling,
    buttons: active === undefined && (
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
            title="Start voice call"
            onClick={() => void start(true)}
          >
            <CallIcon />
          </IconButton>
        )}
      </>
    ),
    header: active && (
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
    ),
  };
}
