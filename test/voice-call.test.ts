import { afterEach, expect, it, vi } from "vite-plus/test";
import type { VoiceTask } from "../web/voice-replies.ts";
import { VoiceReplies } from "../web/voice-replies.ts";
import { startCall, withSpokenQuote } from "../web/voice-call.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function browser() {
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
    send: vi.fn(),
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
  const abort = new AbortController();
  const task = vi.fn<VoiceTask>().mockResolvedValue(undefined);
  const status = vi.fn();
  const captions = vi.fn();
  const playback = vi.fn<(retry?: () => void) => void>();
  const done = startCall(abort.signal, {
    task,
    status,
    captions,
    microphone: vi.fn(),
    playback,
  });
  return {
    input,
    status,
    captions,
    playback,
    play,
    track: () => track(),
    allow: () => permission.resolve(stream),
    abort,
    done,
    gathered: gathering.promise,
    get ready() {
      return gathering.promise.then((complete) => {
        complete();
        return remote.promise;
      });
    },
    task,
    channel,
    close,
    fetch,
    event: (message: unknown) => channel.onmessage({ data: JSON.stringify(message) }),
  };
}

it("routes only client handoffs, with the user's words once even when a handoff precedes turn.done", async () => {
  const call = browser();
  call.allow();
  await call.ready;
  expect(call.fetch).toHaveBeenCalledWith(
    "/api/voice/call",
    expect.objectContaining({ body: JSON.stringify({ sdp: "offer" }) }),
  );
  expect(call.input.enabled).toBe(false);
  call.channel.onopen();
  expect(call.input.enabled).toBe(true);
  const turn = (role: string, transcript: string) =>
    call.event({ type: "turn.done", turn: { role, transcript } });
  turn("user", "Use <A> & B");
  turn("assistant", "My response");
  call.event({ type: "input_transcript.added", item: { text: "Send it" } });
  const delegate = (id: string, target: string, turnId: string) =>
    call.event({
      type: "delegation.created",
      item: {
        type: "delegation",
        id,
        target,
        user_bidi_turn_id: turnId,
        content: [{ type: "input_text", text: "Do this" }],
      },
    });
  delegate("0", "server", "a");
  expect(call.task).not.toHaveBeenCalled();
  delegate("1", "client", "a");
  delegate("1", "client", "a");
  delegate("2", "client", "a");
  expect(call.task).toHaveBeenCalledTimes(1);
  expect(call.task.mock.calls[0]?.[0]).toContain("Use &lt;A&gt; &amp; B\nSend it");
  expect(withSpokenQuote(String(call.task.mock.calls[0]?.[0]))).toBe(
    "Do this\n\n> Use <A> & B\n> Send it",
  );
  turn("user", "Send it");
  turn("user", "Again");
  delegate("3", "client", "b");
  expect(call.task.mock.lastCall?.[0]).toContain("\nAgain\n");
  expect(call.task.mock.calls[1]?.[0]).not.toContain("Send it");
  call.abort.abort();
  await call.done;
  expect(call.input.stop).toHaveBeenCalledOnce();
  expect(call.close).toHaveBeenCalledOnce();
});

it("hangs up without waiting for permission and stops a late microphone", async () => {
  const call = browser();
  call.abort.abort();
  await call.done;
  call.allow();
  await Promise.resolve();
  expect(call.input.stop).toHaveBeenCalledOnce();
  expect(call.fetch).not.toHaveBeenCalled();
});

it("reports remote errors and releases the microphone", async () => {
  const call = browser();
  call.allow();
  await call.ready;
  call.event({ type: "error", error: { message: "Session expired" } });
  await expect(call.done).rejects.toThrow("Session expired");
  expect(call.input.stop).toHaveBeenCalledOnce();
});

const handoff = (id: string, text: string) => ({
  type: "delegation.created",
  item: { id, type: "delegation", target: "client", content: [{ type: "input_text", text }] },
});

it("waits for delivery, then routes progress and the UTF-8 answer to the live call", async () => {
  const call = browser();
  const sent = Promise.withResolvers<void>();
  call.task.mockReturnValueOnce(sent.promise);
  call.allow();
  await call.ready;
  call.channel.onopen();
  expect(call.channel.send).toHaveBeenCalledWith(expect.stringContaining("brief hello"));
  call.channel.send.mockClear();
  call.event({ type: "turn.done", turn: { role: "user", transcript: "Check Byron Bay" } });
  call.event(handoff("a", "Check Byron Bay"));
  const [text, publish, signal] = call.task.mock.calls[0] ?? [];
  expect(withSpokenQuote(String(text))).toBe("Check Byron Bay");
  expect(call.channel.send).not.toHaveBeenCalled();
  sent.resolve();
  await sent.promise;
  expect(call.channel.send).toHaveBeenCalledWith(expect.stringContaining("reached the agent"));
  publish?.("Checking", "progress");
  expect(call.channel.send).toHaveBeenLastCalledWith(
    expect.stringContaining("session.context.append"),
  );
  const first = "a".repeat(499);
  publish?.(`${first}🚀`, "answer");
  for (const [index, chunk] of [first, "🚀"].entries()) {
    expect(call.channel.send).toHaveBeenNthCalledWith(
      3 + index,
      JSON.stringify({
        type: "delegation.context.append",
        delegation_item_id: "a",
        channel: "speakable",
        content: [{ type: "input_text", text: chunk }],
      }),
    );
  }
  call.abort.abort();
  await call.done;
  expect(signal?.aborted).toBe(true);
  publish?.("After hangup", "answer");
  expect(call.channel.send).toHaveBeenCalledTimes(4);
});

it("reports failed delivery without claiming success or ending the call", async () => {
  const call = browser();
  call.allow();
  await call.ready;
  call.channel.onopen();
  call.channel.send.mockClear();
  call.task.mockRejectedValueOnce(new Error("offline"));
  call.event(handoff("a", "Go"));
  await Promise.resolve();
  expect(call.channel.send).toHaveBeenCalledOnce();
  expect(call.channel.send).toHaveBeenCalledWith(expect.stringContaining("could not be confirmed"));
  expect(call.close).not.toHaveBeenCalled();
  call.abort.abort();
  await call.done;
});

const question = (id: number, messageId: string) => ({
  id,
  messageId,
  role: "user" as const,
  parts: [{ type: "text" as const, text: "Check" }],
});
const answer = (id: number, text: string) => ({
  id,
  role: "assistant" as const,
  parts: [{ type: "text" as const, text }],
});

it("matches overlapping requests by ID across snapshots and speaks a joint answer once", () => {
  const replies = new VoiceReplies();
  const call = new AbortController();
  const first = vi.fn();
  const second = vi.fn();
  replies.watch("a", first, call.signal);
  replies.watch("b", second, call.signal);
  const entries = [
    question(1, "typed"),
    answer(2, "Other"),
    question(3, "a"),
    {
      id: 4,
      role: "assistant" as const,
      parts: [
        { type: "thinking" as const, text: "private" },
        { type: "text" as const, text: "Looking" },
        { type: "tool_call" as const, callId: "t", name: "read", arguments: {} },
      ],
    },
  ];
  replies.read(entries);
  expect(first).toHaveBeenCalledWith("Looking", "progress");
  replies.read([...entries, answer(5, "Yes"), question(6, "b"), answer(7, "No")]);
  expect(first).toHaveBeenCalledTimes(2);
  expect(first).toHaveBeenLastCalledWith("Yes", "answer");
  expect(second).toHaveBeenCalledExactlyOnceWith("No", "answer");
  replies.watch("c", first, call.signal);
  replies.watch("d", second, call.signal);
  replies.read([
    question(8, "c"),
    question(9, "d"),
    { ...question(10, "update"), source: "agent" },
    { ...question(11, "result"), source: "child_result" },
    answer(12, "Together"),
  ]);
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenLastCalledWith("Together", "answer");
  replies.watch("e", first, call.signal);
  replies.read([question(13, "e")]);
  call.abort();
  replies.read([answer(14, "Too late")]);
  expect(first).toHaveBeenCalledTimes(2);
});

it("sends the gathered offer and distinguishes a live mic from speech recognized by Codex", async () => {
  const call = browser();
  call.allow();
  await call.gathered;
  expect(call.fetch).not.toHaveBeenCalled();
  await call.ready;
  call.channel.onopen();
  expect(call.status).toHaveBeenLastCalledWith("Mic on");
  call.input.muted = true;
  call.input.onmute();
  expect(call.status).toHaveBeenLastCalledWith("Mic muted");
  call.input.muted = false;
  call.input.onunmute();
  call.event({ type: "turn.created", turn: { role: "user" } });
  expect(call.status).toHaveBeenLastCalledWith("Codex hears you");
  for (const text of ["What", " day"]) {
    call.event({ type: "input_transcript.added", item: { text } });
  }
  expect(call.captions).toHaveBeenLastCalledWith({ user: "What day", assistant: "" });
  call.event({ type: "turn.done", turn: { role: "user", transcript: "What day?" } });
  expect(call.status).toHaveBeenLastCalledWith("Waiting for Codex");
  call.event({ type: "output_transcript.added", item: { text: "Tuesday" } });
  expect(call.status).toHaveBeenLastCalledWith("Codex speaking");
  expect(call.captions).toHaveBeenLastCalledWith({ user: "What day?", assistant: "Tuesday" });
  call.event({ type: "turn.done", turn: { role: "assistant", transcript: "Tuesday." } });
  expect(call.captions).toHaveBeenLastCalledWith({ user: "What day?", assistant: "Tuesday." });
  call.event({ type: "input_transcript.added", item: { text: "Thanks" } });
  expect(call.captions).toHaveBeenLastCalledWith({ user: "Thanks", assistant: "" });
  expect(call.task).not.toHaveBeenCalled();
  call.abort.abort();
  await call.done;
});

it("offers to resume blocked playback without ending the call", async () => {
  const call = browser();
  call.allow();
  await call.ready;
  call.play.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
  call.track();
  await Promise.resolve();
  expect(call.close).not.toHaveBeenCalled();
  call.playback.mock.lastCall?.[0]?.();
  await Promise.resolve();
  expect(call.play).toHaveBeenCalledTimes(2);
  expect(call.playback).toHaveBeenLastCalledWith();
  call.abort.abort();
  await call.done;
});

it("releases the mic when the channel never opens after the answer", async () => {
  vi.useFakeTimers();
  const call = browser();
  call.allow();
  await call.ready;
  vi.runAllTimers();
  await expect(call.done).rejects.toThrow("Voice didn’t connect");
  expect(call.input.stop).toHaveBeenCalledOnce();
});

it("shows when the greeting never arrives but accepts a late reply", async () => {
  vi.useFakeTimers();
  const call = browser();
  call.allow();
  await call.ready;
  call.channel.onopen();
  vi.runAllTimers();
  expect(call.status).toHaveBeenLastCalledWith("No reply from Codex yet");
  call.event({ type: "output_transcript.added", item: { text: "Hello" } });
  expect(call.status).toHaveBeenLastCalledWith("Codex speaking");
  call.abort.abort();
  await call.done;
});
