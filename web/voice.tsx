import { CallIcon } from "@earendil-works/elanor-icons-react/call";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, IconButton } from "@earendil-works/elanor-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent } from "react";
import type { TimelineEntry, TimelineLive } from "../src/timeline.ts";
import { ticks } from "./haptics.ts";
import { followPress, isNear } from "./press.ts";
import type { Press } from "./press.ts";
import { spendClick } from "./swipe.ts";

import { record, voiceSamples, wav } from "./record.ts";
import { forgetRecording, keepInterrupted, useLeftRecording, wordsIn } from "./spoken.ts";
import { useHeld } from "./held.tsx";
import { ownerSignal } from "./owner.ts";
import type { useMicrophoneOwner } from "./microphone-owner.ts";
import { liveDictation } from "./dictation.ts";
import { microphone } from "./microphone.ts";
import { liveCall, useLiveCall } from "./live-call.ts";
import type { SpokenTask } from "./live-call.ts";
import { AUDIO_MODEL } from "./draft.ts";
import { api } from "./api.ts";
import { MicOffIcon } from "./icons.tsx";
import { loadVoicePrefs } from "./voice/prefs.ts";
import { SpeechSession } from "./voice/speech-session.ts";
import type { SpeechPhase, SpeechState } from "./voice/speech-session.ts";

// agent-default (not a user rule): 2026-12-28 — press-and-hold threshold on the phone button to launch Codex Live.
export const CODEX_HOLD_MS = 450;
const HOLD_MOVE_SLOP_PX = 12;

export type SpeechChat = {
  agentId: string;
  entries: ReadonlyArray<TimelineEntry>;
  live: TimelineLive | undefined;
  send: (text: string, key: string) => Promise<void>;
  stop: () => Promise<void>;
};

type Voice = {
  own: ReturnType<typeof useMicrophoneOwner>;
  model: string | undefined;
  pending: boolean;
  /** The buttons here take the place of Send as the box empties, under a finger that taps it twice. */
  hasJustSent: () => boolean;
  insert: (result: File | string) => void;
  task: SpokenTask;
  speech: SpeechChat | undefined;
  report: (problem: Problem | undefined) => void;
  /** Whether it offers the recording that a pull of the + could not turn into words. */
  takesLeft: boolean;
};

type Active = { status: string; finish?: () => void };

function phaseLabel(phase: SpeechPhase): string {
  switch (phase) {
    case "connecting":
      return "Connecting voice…";
    case "paused":
      return "Voice paused";
    case "listening":
      return "Listening";
    case "hearing":
      return "You’re speaking";
    case "working":
      return "Working…";
    case "preparing":
      return "Preparing speech…";
    case "speaking":
      return "Speaking";
    case "error":
      return "Voice error";
  }
}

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

/** Tap triggers live pi-speech voice; press-and-hold (or Shift+click) triggers Codex Live. */
export function CallButton({
  onTap,
  onHold,
  disabled,
}: {
  onTap: () => void;
  onHold: () => void;
  disabled?: boolean;
}) {
  const activePress = useRef<{ pointerId: number; press: Press }>(undefined);
  const [pressing, setPressing] = useState<"holding" | "held">();

  useEffect(() => () => activePress.current?.press.end(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    const existing = activePress.current;
    if (existing?.press.isDown()) {
      if (!event.isPrimary) {
        return;
      }
      existing.press.end();
    }
    const { pointerId, clientX: fromX, clientY: fromY } = event;
    const box = event.currentTarget.getBoundingClientRect();
    const pressed = followPress(event.nativeEvent, {
      holdMs: CODEX_HOLD_MS,
      held: () => {
        if (activePress.current?.pointerId === pointerId) {
          setPressing("held");
          navigator.vibrate?.(15);
        }
      },
      moved: ({ x, y }) => {
        if (!pressed.isHeld() && Math.hypot(x - fromX, y - fromY) > HOLD_MOVE_SLOP_PX) {
          pressed.noHold();
          if (activePress.current?.pointerId === pointerId) {
            setPressing(undefined);
          }
        }
      },
      // A call can't be taken back, so it waits for the lift, which tells a hold from a tap.
      lifted: ({ x, y, isHeld }) => {
        if (activePress.current?.pointerId === pointerId) {
          activePress.current = undefined;
          setPressing(undefined);
        }
        if (isHeld) {
          spendClick();
          if (isNear(box, x, y)) {
            onHold();
          }
        }
      },
      dropped: () => {
        if (activePress.current?.pointerId === pointerId) {
          activePress.current = undefined;
          setPressing(undefined);
        }
      },
    });
    activePress.current = { pointerId, press: pressed };
    setPressing("holding");
  };

  const onClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    activePress.current?.press.takeClick();
    activePress.current = undefined;
    setPressing(undefined);
    if (event.shiftKey) {
      onHold();
    } else {
      onTap();
    }
  };

  return (
    <IconButton
      ref={ticks}
      hierarchy="tertiary"
      className="call call-hold"
      data-holding={pressing === undefined ? undefined : pressing}
      aria-label="Start voice mode (hold for Codex Live)"
      title="Tap for live voice · hold for Codex Live"
      disabled={disabled}
      onPointerDown={onPointerDown}
      onContextMenu={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <CallIcon />
    </IconButton>
  );
}

export function useVoice(options: Voice) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const call = useLiveCall(latest, options.speech?.agentId);
  const { report } = useHeld();
  const [words, setWords] = useState("");
  const transcript = useRef<HTMLDivElement>(null);
  const boxId = useId();
  const left = useLeftRecording(options.takesLeft, boxId);
  const [recovered, setSaved] = useState<File>();
  const [active, setActive] = useState<Active>();
  const [speechState, setSpeechState] = useState<SpeechState>();
  const saved = active || call || speechState ? undefined : (recovered ?? left);
  const orbRef = useRef<HTMLButtonElement>(null);
  const speechSession = useRef<SpeechSession>(undefined);
  const current = useRef<AbortController>(undefined);
  const releaseSpeech = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    const box = transcript.current;
    if (box) {
      box.scrollTop = box.scrollHeight;
    }
  }, [words, call?.captions, speechState?.captions]);

  const stopSpeech = () => {
    releaseSpeech.current?.();
    releaseSpeech.current = undefined;
    speechSession.current?.stop();
    speechSession.current = undefined;
    setSpeechState(undefined);
  };

  const cancel = () => {
    stopSpeech();
    current.current?.abort();
    current.current = undefined;
    setActive(undefined);
    setWords("");
  };

  const speechEntries = options.speech?.entries;
  const speechLive = options.speech?.live;
  useEffect(() => {
    if (speechSession.current && speechEntries !== undefined) {
      speechSession.current.updateTimeline(speechEntries, speechLive);
    }
  }, [speechEntries, speechLive]);

  const startSpeech = () => {
    const target = latest.current.speech;
    if (!target || speechSession.current || current.current || call) {
      return;
    }
    options.report(undefined);
    const release = options.own("call", stopSpeech);
    if (release === undefined) {
      return;
    }
    releaseSpeech.current = release;
    const prefs = loadVoicePrefs();
    const lastId = target.entries.at(-1)?.id ?? 0;
    const session = new SpeechSession(
      prefs,
      {
        roomUrl: (silence) => api.voiceRoomUrl(target.agentId, silence),
        setVoiceMode: (on, language) => api.setVoiceMode(target.agentId, on, language),
        send: (text, key) => {
          const currentTarget = latest.current.speech;
          if (!currentTarget) {
            return Promise.reject(new Error("Agent unavailable"));
          }
          return currentTarget.send(text, key);
        },
        stopAgent: () => {
          const currentTarget = latest.current.speech;
          return currentTarget ? currentTarget.stop() : Promise.resolve();
        },
        onLevel: (level) => {
          const orb = orbRef.current;
          if (orb && speechSession.current === session) {
            const value = level.toFixed(3);
            if (orb.style.getPropertyValue("--level") !== value) {
              orb.style.setProperty("--level", value);
            }
          }
        },
        onState: (next) => {
          if (speechSession.current === session) {
            if (next.phase === "error") {
              speechSession.current = undefined;
              releaseSpeech.current = undefined;
              release();
            }
            setSpeechState(next);
          }
        },
      },
      lastId,
    );
    speechSession.current = session;
    void session.start();
  };

  const start = async () => {
    if (current.current || speechSession.current) {
      return;
    }
    let interrupted = false;
    const release = options.own("recording", () => {
      interrupted = true;
      cancel();
    });
    if (release === undefined) {
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    signal.addEventListener("abort", release, { once: true });
    const update = (status: string) => {
      if (!signal.aborted) {
        setActive({ status });
      }
    };
    let samples: Float32Array | undefined;
    let audio: Blob | undefined;

    options.report(undefined);
    try {
      update("Waiting for microphone…");
      const attach = options.model === AUDIO_MODEL;
      const live = liveDictation(signal, api.transcribe, setWords);
      const recording = new AbortController();
      let tap: Awaited<ReturnType<typeof microphone>>;
      let streaming = false;
      try {
        audio = await record(
          signal,
          (finish) => setActive({ status: "Recording", finish }),
          (stream) => tap?.connect(stream),
          async () => {
            tap = attach
              ? undefined
              : await microphone(AbortSignal.any([signal, recording.signal]), live.feed);
          },
        );
      } finally {
        streaming = tap?.close() ?? false;
        recording.abort();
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
      const result = await wordsIn(samples, signal);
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
      if (interrupted && audio !== undefined) {
        keepInterrupted(ownerSignal, audio, report, boxId);
      }
    }
  };

  const unlessSent = (act: () => void) => {
    if (!options.hasJustSent()) {
      act();
    }
  };

  const label = options.model === AUDIO_MODEL ? "Record voice message" : "Dictate message";

  return {
    recover: (file: File) => setSaved(file),
    start: () => void start(),
    recording: active !== undefined,
    buttons: !saved && !active && !call && speechState === undefined && (
      <>
        <IconButton
          ref={ticks}
          hierarchy="tertiary"
          aria-label={label}
          title={label}
          disabled={options.pending || !options.model}
          onClick={() => unlessSent(() => void start())}
        >
          <MicIcon />
        </IconButton>
        {options.speech !== undefined ? (
          <CallButton
            onTap={() => unlessSent(startSpeech)}
            onHold={() => void liveCall.start(latest)}
          />
        ) : (
          <IconButton
            ref={ticks}
            hierarchy="tertiary"
            className="call"
            aria-label="Start voice call"
            title="Talk to Codex Live, which hands tasks to the agent"
            onClick={() => unlessSent(() => void liveCall.start(latest))}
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
            if (saved === left) {
              forgetRecording();
            }
            options.report(undefined);
          }}
        >
          Discard
        </Button>
      </div>
    ) : speechState !== undefined ? (
      <>
        {(speechState.captions.user || speechState.captions.assistant) && (
          <div className="dictation call-captions" ref={transcript} aria-live="polite">
            {speechState.captions.user && (
              <div>
                <strong>You</strong> {speechState.captions.user}
              </div>
            )}
            {speechState.captions.assistant && (
              <div>
                <strong>Agent</strong> {speechState.captions.assistant}
              </div>
            )}
          </div>
        )}
        {speechState.audioBlocked && (
          <div className="voice">
            <span>Voice audio is blocked.</span>
            <Button density="compact" onClick={() => speechSession.current?.unblock()}>
              Enable sound
            </Button>
          </div>
        )}
        <div className="voice" data-voice-phase={speechState.phase}>
          <button
            ref={orbRef}
            type="button"
            className="voice-orb"
            data-phase={speechState.phase}
            aria-label={
              speechState.phase === "speaking"
                ? "Stop speaking"
                : speechState.phase === "error"
                  ? "Try voice again"
                  : phaseLabel(speechState.phase)
            }
            disabled={
              !speechState.audioBlocked &&
              !["speaking", "preparing", "error"].includes(speechState.phase)
            }
            title={
              speechState.phase === "speaking"
                ? "Tap to stop speaking"
                : phaseLabel(speechState.phase)
            }
            onClick={() => {
              if (speechState.audioBlocked) {
                speechSession.current?.unblock();
              } else if (speechState.phase === "speaking" || speechState.phase === "preparing") {
                speechSession.current?.interruptSpeech();
              } else if (speechState.phase === "error") {
                stopSpeech();
                startSpeech();
              }
            }}
          />
          <span role="status">
            {speechState.error ?? (speechState.muted ? "Muted" : phaseLabel(speechState.phase))}
          </span>
          {speechState.phase !== "error" && (
            <IconButton
              ref={ticks}
              density="compact"
              hierarchy="tertiary"
              aria-label={speechState.muted ? "Unmute microphone" : "Mute microphone"}
              aria-pressed={speechState.muted}
              onClick={() => speechSession.current?.setMuted(!speechState.muted)}
            >
              {speechState.muted ? <MicOffIcon /> : <MicIcon />}
            </IconButton>
          )}
          <Button ref={ticks} density="compact" hierarchy="tertiary" onClick={stopSpeech}>
            End
          </Button>
        </div>
      </>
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
              <Button ref={ticks} density="compact" hierarchy="tertiary" onClick={cancel}>
                Cancel
              </Button>
              {active.finish && (
                <Button ref={ticks} density="compact" onClick={active.finish}>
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
              <Button
                ref={ticks}
                density="compact"
                hierarchy="tertiary"
                onClick={() => liveCall.hangUp()}
              >
                Hang up
              </Button>
            </div>
          </>
        )}
      </>
    ),
  };
}
