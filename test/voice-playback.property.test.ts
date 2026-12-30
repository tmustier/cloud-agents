import { expect, it, vi } from "vite-plus/test";
import { SpeechPlayback } from "../web/voice/playback.ts";
import { AGENT_AUDIO, parseRoomFrame } from "../web/voice/protocol.ts";
import { fc } from "./property.ts";

const node = () => ({
  connect() {},
  disconnect() {},
  gain: {},
  frequency: {},
  Q: {},
  threshold: {},
  knee: {},
  ratio: {},
  attack: {},
  release: {},
});

class Source {
  stopped = false;
  disconnected = false;
  at = 0;
  onended?: () => void;
  buffer?: { getChannelData: () => Float32Array; duration: number };
  connect() {}
  disconnect() {
    this.disconnected = true;
  }
  start(time: number) {
    this.at = time;
  }
  stop() {
    this.stopped = true;
  }
}

function audio() {
  const sources: Array<Source> = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      createGain = node;
      createScriptProcessor = node;
      createBiquadFilter = node;
      createDynamicsCompressor = node;
      createAnalyser = node;
      async resume() {}
      async close() {}
      createBuffer(_channels: number, length: number, rate: number) {
        const pcm = new Float32Array(length);
        return { getChannelData: () => pcm, duration: length / rate };
      }
      createBufferSource() {
        const source = new Source();
        sources.push(source);
        return source;
      }
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return sources;
}

const sentence = fc.constantFrom("one", "two2", "three");
const frame = fc.record({
  id: sentence,
  samples: fc.int16Array({ minLength: 1, maxLength: 32 }),
  rate: fc.constantFrom(16_000, 24_000, 44_100),
});

it("plays PCM in order, drops only the failed sentences and stops when the last surviving source ends", async () => {
  await fc.assert(
    fc.property(
      fc.array(frame, { minLength: 1 }),
      fc.array(sentence),
      fc.boolean(),
      (frames, dropped, interrupt) => {
        const sources = audio();
        const changes: Array<boolean> = [];
        let blocked = 0;
        const playback = new SpeechPlayback({
          onSpeakingChange: (speaking) => changes.push(speaking),
          setMicInputBlockedUntil: (time) => {
            blocked = time;
          },
          onLevel() {},
          onPlaybackAudio() {},
          onStalled() {},
          onContextState() {},
        });
        try {
          let end = 0;
          for (const { id, samples, rate } of frames) {
            const header = Buffer.from([AGENT_AUDIO, id.length, ...Buffer.from(id)]);
            const frame = parseRoomFrame(
              Buffer.concat([
                header,
                Buffer.alloc(header.length % 2),
                Buffer.copyBytesFrom(samples),
              ]),
            );
            if (!frame) {
              throw new Error("Frame lost");
            }
            playback.startPcmStream();
            playback.pushPcmAudio(frame.id, frame.pcm, rate);
            const source = sources.at(-1);
            if (!source?.buffer) {
              throw new Error("Missing playback source");
            }
            expect([...source.buffer.getChannelData()]).toEqual(
              Array.from(samples, (sample) => sample / 32_768),
            );
            expect(source.at).toBeGreaterThanOrEqual(end);
            end = source.at + samples.length / rate;
          }
          playback.finishPcmStream();
          for (const id of dropped) {
            playback.dropSentence(id);
          }
          expect(sources.map((source) => source.stopped)).toEqual(
            frames.map(({ id }) => dropped.includes(id)),
          );
          const survivors = sources.filter((source) => !source.stopped);
          expect(playback.speaking).toBe(survivors.length > 0);
          if (interrupt && survivors.length > 0) {
            playback.cancelSpeechForBargeIn();
            expect(survivors.every((source) => source.stopped)).toBe(true);
            expect(blocked).toBe(0);
          } else {
            for (const source of survivors) {
              expect(playback.speaking).toBe(true);
              source.onended?.();
            }
            expect(blocked).toBeGreaterThan(0);
          }
          expect(playback.speaking).toBe(false);
          expect(sources.every((source) => source.disconnected)).toBe(true);
          expect(changes).toEqual([true, false]);
        } finally {
          playback.close();
          vi.unstubAllGlobals();
        }
      },
    ),
  );
});
