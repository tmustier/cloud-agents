import url from "./mic-worklet.ts?worker&url";
import { RATE } from "./record.ts";

export type MicTapPhase = "opening" | "ready" | "connected" | "closed";

export async function microphone(signal: AbortSignal, feed: (samples: Float32Array) => void) {
  if (signal.aborted || typeof AudioWorkletNode === "undefined") {
    return undefined;
  }
  let phase: MicTapPhase = "opening";
  let context: AudioContext | undefined;
  let tap: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let running = true;

  const teardown = (): boolean => {
    if (phase === "closed") {
      return false;
    }
    const ok = running && context?.state === "running";
    phase = "closed";
    running = false;
    signal.removeEventListener("abort", onAbort);
    if (source) {
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      source = undefined;
    }
    if (tap) {
      tap.onprocessorerror = null;
      tap.port.onmessage = null;
      try {
        tap.port.close();
      } catch {
        // Ignore port close errors during teardown.
      }
      try {
        tap.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      tap = undefined;
    }
    if (context && context.state !== "closed") {
      void context.close().catch(() => {});
    }
    context = undefined;
    return ok;
  };

  const onAbort = () => {
    teardown();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const audio = new AudioContext({ sampleRate: RATE });
    context = audio;
    await Promise.all([audio.resume(), audio.audioWorklet.addModule(url)]);
    if (phase !== "opening" || signal.aborted || audio.sampleRate !== RATE) {
      teardown();
      return undefined;
    }
    const worklet = new AudioWorkletNode(audio, "microphone", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    });
    tap = worklet;
    worklet.onprocessorerror = () => {
      running = false;
    };
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (phase !== "closed") {
        feed(event.data);
      }
    };
    if (signal.aborted) {
      teardown();
      return undefined;
    }
    phase = "ready";
    return {
      connect(stream: MediaStream) {
        if (phase !== "ready" || !context || !tap) {
          return;
        }
        try {
          source = context.createMediaStreamSource(stream);
          source.connect(tap);
          phase = "connected";
        } catch {
          running = false;
        }
      },
      close() {
        return teardown();
      },
    };
  } catch {
    teardown();
    return undefined;
  }
}
