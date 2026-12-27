import url from "./mic-worklet.ts?worker&url";
import { RATE } from "./record.ts";

export async function microphone(signal: AbortSignal, feed: (samples: Float32Array) => void) {
  if (typeof AudioWorkletNode === "undefined") {
    return undefined;
  }
  let context: AudioContext | undefined;
  try {
    const audio = new AudioContext({ sampleRate: RATE });
    context = audio;
    const stop = () => {
      void audio.close();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      await Promise.all([audio.resume(), audio.audioWorklet.addModule(url)]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (signal.aborted || audio.sampleRate !== RATE) {
      if (audio.state !== "closed") {
        await audio.close();
      }
      return undefined;
    }
    const tap = new AudioWorkletNode(audio, "microphone", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    });
    let running = true;
    tap.onprocessorerror = () => {
      running = false;
    };
    tap.port.onmessage = (event: MessageEvent<Float32Array>) => feed(event.data);
    return {
      connect(stream: MediaStream) {
        try {
          audio.createMediaStreamSource(stream).connect(tap);
        } catch {
          running = false;
        }
      },
      close() {
        tap.port.close();
        const ok = running && audio.state === "running";
        void audio.close();
        return ok;
      },
    };
  } catch {
    if (context && context.state !== "closed") {
      await context.close();
    }
    return undefined;
  }
}
