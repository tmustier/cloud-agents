import { expect, vi } from "vite-plus/test";

export function voiceBrowser() {
  const input = { enabled: true, stop: vi.fn(), muted: false, onmute: vi.fn(), onunmute: vi.fn() };
  const stream = { getTracks: () => [input], getAudioTracks: () => [input] };
  const permission = Promise.withResolvers<typeof stream>();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => permission.promise } });
  const fetch = vi.fn(async () => new Response("answer"));
  vi.stubGlobal("fetch", fetch);
  const channel = {
    readyState: "open",
    onopen: vi.fn(),
    onmessage: vi.fn<(event: { data: string }) => void>(),
    send: vi.fn<(data: string) => void>(),
  };
  const remote = Promise.withResolvers<void>();
  const close = vi.fn();
  const gathering = Promise.withResolvers<() => void>();
  let track: () => void;
  const play = vi.fn(async () => {});
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends EventTarget {
      constructor() {
        super();
        track = () => this.ontrack({ track: {} });
      }
      ontrack = vi.fn<(event: { track: object }) => void>();
      localDescription = { sdp: "initial" };
      iceGatheringState = "gathering";
      addTrack = vi.fn();
      createDataChannel = () => channel;
      createOffer = async () => ({ sdp: "initial" });
      setLocalDescription() {
        gathering.resolve(() => {
          this.localDescription = { sdp: "offer" };
          this.iceGatheringState = "complete";
          this.dispatchEvent(new Event("icegatheringstatechange"));
        });
      }
      setRemoteDescription(answer: { sdp: string }) {
        expect(answer.sdp).toBe("answer");
        remote.resolve();
      }
      close = close;
    },
  );
  vi.stubGlobal(
    "Audio",
    class {
      play = play;
      pause = vi.fn();
    },
  );
  return {
    input,
    play,
    track: () => track(),
    allow: () => permission.resolve(stream),
    gathered: gathering.promise,
    ready() {
      return gathering.promise.then((complete) => {
        complete();
        return remote.promise;
      });
    },
    channel,
    close,
    fetch,
    event: (message: unknown) => channel.onmessage({ data: JSON.stringify(message) }),
  };
}
