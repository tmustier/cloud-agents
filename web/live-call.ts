import { useSyncExternalStore } from "react";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { startCall } from "./voice-call.ts";
import type { Captions } from "./voice-call.ts";
import { VoiceReplies } from "./voice-replies.ts";

/** Delivers a spoken task. `hear` has the agent's answer to the message named `key` read to the call. */
export type SpokenTask = (text: string, hear: (key: string) => () => void) => Promise<void>;

/** The message box on the screen, which shows the call and takes its tasks. */
type Box = { task: SpokenTask; report: (problem: Problem | undefined) => void };

type CallView = {
  status: string;
  captions?: Captions;
  meter?: AnalyserNode | undefined;
  play?: (() => void) | undefined;
};

type Call = { ending: AbortController; replies: VoiceReplies; view: CallView };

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
  #call: Call | undefined;
  #box: Box | undefined;
  #unheard: Problem | undefined;
  #place: string | undefined;
  #next: string | undefined;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): CallView | undefined => this.#call?.view;

  readonly hangUp = () => {
    const call = this.#call;
    this.#call = undefined;
    this.#next = undefined;
    call?.ending.abort();
    this.#tell();
  };

  use(box: Box) {
    this.#box = box;
    const unheard = this.#unheard;
    if (unheard !== undefined) {
      this.#unheard = undefined;
      box.report(unheard);
    }
  }

  /** The page is about to show the chat `place`, where the call goes on. */
  follow(place: string) {
    this.#next = place;
  }

  /** The page shows `place`; a call from anywhere else ends. */
  arrive(place: string) {
    if (place !== this.#place && place !== this.#next) {
      this.hangUp();
    }
    this.#place = place;
    this.#next = undefined;
  }

  read(entries: Parameters<VoiceReplies["read"]>[0]) {
    this.#call?.replies.read(entries);
  }

  /** Starts a call from a screen without a message box, to go on in that of `place`, which is about to show. */
  startIn(place: string) {
    this.#box = undefined;
    this.follow(place);
    void this.start();
  }

  #report(problem: Problem) {
    if (this.#box === undefined) {
      this.#unheard = problem;
    } else {
      this.#box.report(problem);
    }
  }

  async start() {
    if (this.#call) {
      return;
    }
    const ending = new AbortController();
    const { signal } = ending;
    const call: Call = { ending, replies: new VoiceReplies(), view: { status: "Connecting…" } };
    const show = (change: Partial<CallView>) => {
      if (!signal.aborted) {
        call.view = { ...call.view, ...change };
        this.#tell();
      }
    };
    this.#call = call;
    this.#tell();
    this.#unheard = undefined;
    this.#box?.report(undefined);
    window.addEventListener("pagehide", this.hangUp, { signal });
    try {
      const analyse = micAnalyser(signal);
      await startCall(signal, {
        task: async (text, reply, lifetime) => {
          try {
            if (!this.#box) {
              throw new Error("Agent unavailable");
            }
            await this.#box.task(text, (key) => call.replies.watch(key, reply, lifetime));
          } catch (error) {
            this.#report({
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
    } catch (error) {
      if (!signal.aborted) {
        this.#report(problemOf(error));
      }
    } finally {
      if (this.#call === call) {
        this.hangUp();
      }
    }
  }

  #tell() {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

export const liveCall = new LiveCall();

export const useLiveCall = (): CallView | undefined =>
  useSyncExternalStore(liveCall.subscribe, liveCall.view);
