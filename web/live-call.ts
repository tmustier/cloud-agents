import { ownerSignal } from "./owner.ts";
import { useLayoutEffect, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { loadChat } from "./chat-screen.tsx";
import type { useMicrophoneOwner } from "./microphone-owner.ts";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { startCall } from "./voice-call.ts";
import type { Captions } from "./voice-call.ts";
import { VoiceReplies } from "./voice-replies.ts";

/** Delivers a spoken task. `hear` has the agent's answer to the message named `key` read to the call. */
export type SpokenTask = (text: string, hear: (key: string) => () => void) => Promise<void>;

/** The message box on the screen, which shows the call and takes its tasks. */
type Box = RefObject<{
  own: ReturnType<typeof useMicrophoneOwner>;
  task: SpokenTask;
  report: (problem: Problem | undefined) => void;
}>;

type CallView = {
  status: string;
  captions?: Captions;
  meter?: AnalyserNode | undefined;
  play?: (() => void) | undefined;
};

type Call = {
  ending: AbortController;
  replies: VoiceReplies;
  view: CallView;
  box: Box;
  release: () => void;
};

export type LiveCallState =
  | { readonly phase: "idle" }
  | { readonly phase: "active"; readonly call: Call }
  | { readonly phase: "handing_off"; readonly call: Call; readonly next: string };

function micAnalyser(signal: AbortSignal) {
  if (!window.AudioContext) {
    return undefined;
  }
  try {
    const audio = new AudioContext();
    signal.addEventListener("abort", () => void audio.close(), { once: true });
    const analyser = audio.createAnalyser();
    return (stream: MediaStream) => {
      audio.createMediaStreamSource(stream).connect(analyser);
      return analyser;
    };
  } catch (error) {
    if (!(error instanceof DOMException)) {
      throw error;
    }
    return undefined;
  }
}

/** The page's voice call. It outlives the message box it began in, so that it can go on in the chat it starts. */
class LiveCall {
  #state: LiveCallState = { phase: "idle" };
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): CallView | undefined =>
    this.#state.phase === "idle" ? undefined : this.#state.call.view;

  readonly hangUp = () => {
    if (this.#state.phase === "idle") {
      return;
    }
    const { call } = this.#state;
    this.#state = { phase: "idle" };
    call.release();
    call.ending.abort();
    this.#tell();
  };

  viewOf(box: Box): CallView | undefined {
    return this.#state.phase === "active" && this.#state.call.box === box
      ? this.#state.call.view
      : undefined;
  }

  /** Follows into the chat we are starting, unless another call has taken this one's place. */
  handoff() {
    const call = this.#state.phase === "idle" ? undefined : this.#state.call;
    return (agent: string) => {
      const current = this.#state.phase === "idle" ? undefined : this.#state.call;
      if (call !== current) {
        return false;
      }
      if (call) {
        this.#state = { phase: "handing_off", call, next: agent };
        call.release();
      }
      return true;
    };
  }

  take(box: Box, agent: string | undefined) {
    if (agent === undefined || this.#state.phase !== "handing_off" || this.#state.next !== agent) {
      return;
    }
    const { call } = this.#state;
    const release = box.current.own("handoff", this.hangUp);
    if (release === undefined) {
      this.hangUp();
      return;
    }
    call.release = release;
    call.box = box;
    this.#state = { phase: "active", call };
    this.#tell();
  }

  /** A missing or read-only destination has no controls to take the call. */
  arrived() {
    if (this.#state.phase === "handing_off") {
      this.hangUp();
    }
  }

  read(entries: Parameters<VoiceReplies["read"]>[0]) {
    if (this.#state.phase !== "idle") {
      this.#state.call.replies.read(entries);
    }
  }

  async start(box: Box) {
    if (this.#state.phase !== "idle") {
      return;
    }
    const release = box.current.own("call", this.hangUp);
    if (release === undefined) {
      return;
    }
    const ending = new AbortController();
    const { signal } = ending;
    const call: Call = {
      box,
      release,
      ending,
      replies: new VoiceReplies(),
      view: { status: "Connecting…" },
    };
    const show = (change: Partial<CallView>) => {
      if (!signal.aborted) {
        call.view = { ...call.view, ...change };
        this.#tell();
      }
    };
    this.#state = { phase: "active", call };
    this.#tell();
    box.current.report(undefined);
    try {
      const analyse = micAnalyser(signal);
      const destination = loadChat();
      const talking = startCall(signal, {
        task: async (text, reply, lifetime) => {
          try {
            await destination;
            if (!this.#isActiveCall(call) || signal.aborted) {
              throw new Error("Agent unavailable");
            }
            await call.box.current.task(text, (key) => call.replies.watch(key, reply, lifetime));
          } catch (error) {
            if (signal.aborted) {
              throw error;
            }
            call.box.current.report({
              ...problemOf(error),
              text: `Couldn’t confirm delivery of “${text}”: ${problemOf(error).text}`,
            });
            throw error;
          }
        },
        status: (status) => show({ status }),
        microphone: (stream) => show({ meter: analyse?.(stream) }),
        captions: (captions) => show({ captions }),
        playback: (play) => show({ play }),
      });
      await Promise.all([destination, talking]);
    } catch (error) {
      if (!signal.aborted) {
        call.box.current.report(problemOf(error));
      }
    } finally {
      if (this.#isCurrentCall(call)) {
        this.hangUp();
      }
    }
  }

  #isActiveCall(call: Call): boolean {
    return this.#state.phase === "active" && this.#state.call === call;
  }

  #isCurrentCall(call: Call): boolean {
    return this.#state.phase !== "idle" && this.#state.call === call;
  }

  #tell() {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

export const liveCall = new LiveCall();
ownerSignal.addEventListener("abort", liveCall.hangUp);

export function useLiveCall(box: Box, agent: string | undefined): CallView | undefined {
  useLayoutEffect(() => liveCall.take(box, agent), [box, agent]);
  return useSyncExternalStore(liveCall.subscribe, () => liveCall.viewOf(box));
}
