import { openMicrophone } from "./open-microphone.ts";

export const RATE = 24_000;

export function wav(samples: Float32Array): File {
  if (!samples.length) {
    throw new Error("No audio recorded. Try again.");
  }
  const bytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + bytes);
  const header = new DataView(buffer);
  const mark = (offset: number, word: string) =>
    new Uint8Array(buffer, offset, word.length).set(new TextEncoder().encode(word));
  mark(0, "RIFF");
  header.setUint32(4, 36 + bytes, true);
  mark(8, "WAVEfmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, RATE, true);
  header.setUint32(28, RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  mark(36, "data");
  header.setUint32(40, bytes, true);
  samples.forEach((sample, index) =>
    header.setInt16(
      44 + 2 * index,
      Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_768))),
      true,
    ),
  );
  return new File([buffer], "voice.wav", { type: "audio/wav" });
}

export async function voiceSamples(audio: Blob): Promise<Float32Array> {
  if (audio.size === 0) {
    throw new Error("No audio recorded. Try again.");
  }
  const context = new OfflineAudioContext(1, 1, RATE);
  const decoded = await context.decodeAudioData(await audio.arrayBuffer());
  const mono = decoded.getChannelData(0);
  if (decoded.numberOfChannels > 1) {
    for (let channel = 1; channel < decoded.numberOfChannels; channel++) {
      const samples = decoded.getChannelData(channel);
      mono.forEach((value, i) => {
        mono[i] = value + (samples[i] ?? 0);
      });
    }
    mono.forEach((value, i) => {
      mono[i] = value / decoded.numberOfChannels;
    });
  }
  return mono;
}

// agent-default (not a user rule): 2026-12-26 — send less than 8 MB at once, cutting near a pause.
const TAKE = 120 * RATE;
// agent-default (not a user rule): 2026-12-26
const PAUSE = RATE / 10;
// agent-default (not a user rule): 2027-01-02 — bound waiting for MediaRecorder.onstart on a silent stream.
const START_WAIT_MS = 2000;

export function* dictation(samples: Float32Array) {
  let start = 0;
  while (samples.length - start > TAKE) {
    const end = start + TAKE;
    let cut = end;
    let lowest = Infinity;
    for (let i = end - PAUSE; i >= start + TAKE / 2; i -= PAUSE) {
      const energy = samples.subarray(i, i + PAUSE).reduce((sum, value) => sum + value * value, 0);
      if (energy < lowest) {
        lowest = energy;
        cut = i + PAUSE / 2;
      }
    }
    yield wav(samples.subarray(start, cut));
    start = cut;
  }
  yield wav(samples.subarray(start));
}

export async function record(
  signal: AbortSignal,
  ready: (finish: () => void) => void,
  listen?: (stream: MediaStream) => void,
  prepare?: () => Promise<void>,
): Promise<Blob> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error("This browser can’t record audio here.");
  }
  // Requested first: after an `await` the call no longer counts as part of the press.
  const asked = openMicrophone({ channelCount: 1 });
  const prepared = prepare?.();
  const stream = await asked;
  const ending = new AbortController();
  const release = () => {
    ending.abort();
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };
  try {
    await prepared;
    signal.throwIfAborted();
    const [track] = stream.getAudioTracks();
    if (!track || track.readyState === "ended") {
      throw new Error("Microphone disconnected. Try again.");
    }
    const recorder = new MediaRecorder(stream);
    let started = false;
    let stopWhenStarted = false;
    let startWait: ReturnType<typeof setTimeout> | undefined;
    const stopNow = () => {
      clearTimeout(startWait);
      startWait = undefined;
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    };
    const stop = () => {
      if (started || signal.aborted) {
        stopNow();
        return;
      }
      if (!stopWhenStarted) {
        stopWhenStarted = true;
        startWait = setTimeout(stopNow, START_WAIT_MS);
      }
    };
    track.addEventListener("ended", stopNow, { signal: ending.signal });
    // Stopping the tracks first can leave Safari with an empty final chunk.
    signal.addEventListener("abort", stopNow, { signal: ending.signal });
    signal.addEventListener("abort", release, { signal: ending.signal });
    return await new Promise<Blob>((resolve, reject) => {
      const pieces: Array<Blob> = [];
      // Chromium fires `start` only once the first encoded audio frame is ready;
      // stopping before then produces a header-only WebM that decodeAudioData rejects.
      recorder.onstart = () => {
        started = true;
        if (stopWhenStarted) {
          stopNow();
        }
      };
      recorder.ondataavailable = ({ data }) => pieces.push(data);
      recorder.onerror = () => {
        clearTimeout(startWait);
        reject(new Error("Recording failed. Try again."));
      };
      recorder.onstop = () => {
        clearTimeout(startWait);
        resolve(new Blob(pieces, { type: recorder.mimeType }));
      };
      recorder.start();
      listen?.(stream);
      ready(stop);
    });
  } finally {
    if (!ending.signal.aborted) {
      release();
    }
  }
}
