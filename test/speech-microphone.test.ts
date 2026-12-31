import { afterEach, expect, it, vi } from "vite-plus/test";
import { SpeechSession } from "../web/voice/speech-session.ts";

afterEach(() => vi.unstubAllGlobals());

/** Starts a call with these outputs connected; every microphone it opens has ended at once, which ends the call too. */
async function start(outputs: ReadonlyArray<string>) {
  const asked: Array<boolean> = [];
  const opened: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: ({ audio }: { audio: { echoCancellation: boolean } }) => {
        asked.push(audio.echoCancellation);
        const track = { stop: vi.fn(), readyState: "ended" };
        opened.push(track);
        return Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
      },
      enumerateDevices: () =>
        Promise.resolve(
          outputs.map((label) => ({ kind: "audiooutput", deviceId: "default", label })),
        ),
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      destination = {};
      createBuffer() {}
      createBufferSource() {
        return { connect() {}, start() {} };
      }
      createGain() {
        return { connect() {}, gain: { value: 1 } };
      }
      createScriptProcessor() {
        return { connect() {} };
      }
      addEventListener() {}
      resume = async () => {};
      close = async () => {};
    },
  );
  vi.stubGlobal("document", { visibilityState: "visible" });
  const onState = vi.fn<(state: { phase: string; error?: string }) => void>();
  const session = new SpeechSession(
    { voice: "F1", language: "en", speed: 1, pause: 0.5 },
    {
      roomUrl: () => "ws://localhost",
      setVoiceMode: async () => {},
      send: async () => {},
      stopAgent: async () => {},
      onLevel: () => {},
      onState,
    },
    0,
  );
  const started = session.start();
  const askedInPress = [...asked];
  await started;
  return { asked, askedInPress, opened, onState };
}

it("asks for the microphone within the press, before it knows what one listens with", async () => {
  const { asked, askedInPress, onState } = await start(["Speaker"]);
  expect(askedInPress).toEqual([true]);
  expect(asked).toEqual([true]);
  expect(onState.mock.lastCall?.[0]).toMatchObject({ phase: "error" });
});

it("opens it anew without echo cancellation for headphones, and lets the first one go", async () => {
  const { asked, opened } = await start(["AirPods Pro"]);
  expect(asked).toEqual([true, false]);
  expect(opened[0]?.stop).toHaveBeenCalledOnce();
});
