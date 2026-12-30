import { describe, expect, it, vi } from "vite-plus/test";
import {
  filterRoomCommand,
  parseSampleRequest,
  parseSilence,
  parseVoiceLanguage,
  voiceSectionText,
} from "../src/speech-protocol.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
}));
import { roomName } from "../src/speech.ts";
import { webRefusal } from "../src/web.ts";
import { Pcm16kResampler } from "../web/voice/barge-in.ts";
import { Interruption, isEcho, meaningful } from "../web/voice/interruption.ts";
import { bargeInPhase, echoCancellationFor } from "../web/voice/policy.ts";
import { AGENT_AUDIO, parseRoomFrame, sendMicrophone, speechParts } from "../web/voice/protocol.ts";
import { isStopCommand, speakable, SpeechChunker } from "../web/voice/speech-text.ts";

const origin = "https://agents.example";

describe("speech server helpers", () => {
  it("generates stable pi-speech room names per owner and agent", () => {
    const a = roomName("thomas", "agent-1");
    const b = roomName("thomas", "agent-2");
    expect(a).toMatch(/^p2-[A-Za-z0-9_-]{3,160}$/);
    expect(a).toBe(roomName("thomas", "agent-1"));
    expect(a).not.toBe(b);
  });

  it("validates room commands and drops unsupported or oversized frames", () => {
    expect(filterRoomCommand('{"type":"reset"}')).toBe('{"type":"reset"}');
    expect(filterRoomCommand('{"type":"vad","silence":0.8}')).toBe('{"type":"vad","silence":0.8}');
    expect(filterRoomCommand('{"type":"speak","id":"u1","text":"Hello."}')).toBe(
      '{"type":"speak","id":"u1","text":"Hello."}',
    );
    expect(filterRoomCommand('{"type":"speak","id":"bad id","text":"Hello."}')).toBeUndefined();
    expect(
      filterRoomCommand(JSON.stringify({ type: "speak", id: "u1", text: "a".repeat(2001) })),
    ).toBeUndefined();
    expect(filterRoomCommand('{"type":"admin_exec"}')).toBeUndefined();
    expect(filterRoomCommand("not json")).toBeUndefined();
  });

  it("validates sample requests, silence and language tags", () => {
    expect(parseSilence("0.8")).toBe(0.8);
    expect(parseSilence("0.1")).toBeUndefined();
    expect(parseSilence("5")).toBeUndefined();
    expect(parseVoiceLanguage("en")).toBe("en");
    expect(parseVoiceLanguage("de")).toBe("de");
    expect(parseVoiceLanguage("not a tag!")).toBeUndefined();
    expect(parseSampleRequest({ voice: "supertonic-F2", speed: 1.1, language: "de" })).toEqual({
      text: "Hello, I'm ready whenever you are.",
      voice: "supertonic-F2",
      speed: 1.1,
      language: "de",
    });
    expect(parseSampleRequest({ text: "x".repeat(301) })).toBeUndefined();
    expect(voiceSectionText("en")).not.toContain("German");
    expect(voiceSectionText("de")).toContain("German");
  });

  it("enforces same-origin rules on voice endpoints and room WebSockets", () => {
    const sampleUrl = new URL("/voice/sample", origin);
    expect(
      webRefusal(new Request(sampleUrl, { method: "POST", headers: { origin } }), sampleUrl),
    ).toBeUndefined();
    expect(webRefusal(new Request(sampleUrl, { method: "POST" }), sampleUrl)).toBeDefined();

    const modeUrl = new URL("/agents/a1/voice", origin);
    expect(
      webRefusal(new Request(modeUrl, { method: "POST", headers: { origin } }), modeUrl),
    ).toBeUndefined();

    const roomUrl = new URL("/agents/a1/voice/room", origin);
    expect(
      webRefusal(
        new Request(roomUrl, { method: "GET", headers: { upgrade: "websocket", origin } }),
        roomUrl,
      ),
    ).toBeUndefined();
    expect(
      webRefusal(
        new Request(roomUrl, { method: "GET", headers: { upgrade: "websocket" } }),
        roomUrl,
      ),
    ).toBeDefined();
  });
});

describe("voice client pipeline", () => {
  it("streams Markdown sentences while skipping code blocks and tables", () => {
    const chunker = new SpeechChunker();
    expect(chunker.push("Hello **world**. Here is a ")).toEqual(["Hello world."]);
    expect(
      chunker.push(
        "Hello **world**. Here is a [link](https://example.com).\n```ts\nconst x = 1;\n```\n| a | b |\nDone!",
        true,
      ),
    ).toEqual(["Here is a link.", "Done!"]);
    expect(speakable("https://example.com")).toBe("a link");
    expect(isStopCommand("Okay, stop!")).toBe(true);
    expect(isStopCommand("Stop the server")).toBe(false);
  });

  it("filters fillers and agent echoes while interrupting on real user words", () => {
    expect(meaningful("uhm")).toBe(false);
    expect(meaningful("wait")).toBe(true);
    expect(
      isEcho("The build failed because the lock file is out of date", [
        "The build failed because the lock file is out of date.",
      ]),
    ).toBe(true);
    expect(
      isEcho("wait stop that", ["The build failed because the lock file is out of date."]),
    ).toBe(false);

    const cutSpeech = vi.fn();
    const stopRun = vi.fn();
    const dropStream = vi.fn();
    const interruption = new Interruption({
      state: () => ({
        busy: true,
        speaking: true,
        said: () => ["I am running the tests right now."],
      }),
      cutSpeech,
      stopRun,
      dropStream,
    });
    interruption.trigger();
    interruption.speechStart();
    interruption.interim("I am running the tests right now");
    expect(cutSpeech).not.toHaveBeenCalled();
    expect(interruption.final("I am running the tests right now").text).toBeUndefined();

    interruption.speechStart();
    interruption.interim("actually check the other file");
    expect(cutSpeech).toHaveBeenCalledOnce();
    expect(stopRun).toHaveBeenCalledOnce();
    expect(interruption.final("actually check the other file").text).toBe(
      "actually check the other file",
    );
  });

  it("sends the full second before an interruption in frames the room accepts", () => {
    const send = vi.fn<(frame: Int16Array) => void>();
    const audio = Int16Array.from({ length: 16_000 }, (_, index) => index - 8000);
    sendMicrophone({ send }, audio);
    const frames = send.mock.calls.map(([frame]) => frame);
    expect(frames.map((frame) => frame.byteLength)).toEqual([16_000, 16_000]);
    expect(frames.flatMap((frame) => [...frame])).toEqual([...audio]);
  });

  it("keeps all the words in long sentences without splitting a surrogate pair", () => {
    const long = "y".repeat(1999) + "🎧";
    const text = `Hello ${long} world`;
    const parts = [...speechParts(text)];
    expect(parts).toEqual(["Hello", "y".repeat(1999), "🎧 world"]);
    for (const part of parts) {
      const command = JSON.stringify({ type: "speak", id: "abc-1", text: part });
      expect(filterRoomCommand(command)).toBe(command);
    }
  });

  it("picks echo cancellation based on audio outputs and parses binary frames", () => {
    expect(
      echoCancellationFor([{ kind: "audiooutput", deviceId: "default", label: "AirPods Pro" }]),
    ).toBe(false);
    expect(
      echoCancellationFor([
        { kind: "audiooutput", deviceId: "default", label: "MacBook Speakers" },
      ]),
    ).toBe(true);
    expect(bargeInPhase({ hearing: false, playing: true })).toBe("speaking");
    expect(bargeInPhase({ hearing: true, playing: true })).toBe("hearing");

    // Odd id length (3) -> 2 + 3 + 1 pad = 6 byte header, followed by 4 bytes of PCM.
    const bytes = new Uint8Array([AGENT_AUDIO, 3, 97, 98, 99, 0, 1, 2, 3, 4]);
    const frame = parseRoomFrame(bytes);
    expect(frame?.kind).toBe(AGENT_AUDIO);
    expect(frame?.id).toBe("abc");
    expect([...(frame?.pcm ?? [])]).toEqual([1, 2, 3, 4]);

    const resampler = new Pcm16kResampler();
    const out = resampler.push(new Float32Array(480).fill(0.5), 48_000);
    expect(out.length).toBe(160);
    expect(out[0]).toBeGreaterThan(10_000);
  });
});
