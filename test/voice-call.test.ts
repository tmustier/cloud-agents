import { afterEach, expect, it, vi } from "vite-plus/test";
import { startCall, withSpokenQuote } from "../web/voice-call.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function browser(subscribe?: Parameters<typeof startCall>[3]) {
  const input = { enabled: true, stop: vi.fn() };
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
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      addTrack = vi.fn();
      createDataChannel = () => channel;
      createOffer = async () => ({ sdp: "offer" });
      setLocalDescription = vi.fn();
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
      pause = vi.fn();
    },
  );
  const abort = new AbortController();
  const task = vi.fn();
  const done = startCall(abort.signal, task, vi.fn(), subscribe);
  return {
    input,
    allow: () => permission.resolve(stream),
    abort,
    done,
    ready: remote.promise,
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
  expect(call.task).toHaveBeenCalledWith(expect.stringContaining("Use &lt;A&gt; &amp; B\nSend it"));
  expect(call.channel.send).toHaveBeenCalledWith(
    expect.stringContaining('"delegation_item_id":"1"'),
  );
  expect(withSpokenQuote(String(call.task.mock.calls[0]?.[0]))).toBe(
    "Do this\n\n> Use <A> & B\n> Send it",
  );
  turn("user", "Send it");
  turn("user", "Again");
  delegate("3", "client", "b");
  expect(call.task).toHaveBeenLastCalledWith(expect.stringContaining("\nAgain\n"));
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

const frame = (text: string) =>
  JSON.stringify({
    type: "session.context.append",
    channel: "speakable",
    content: [{ type: "input_text", text }],
  });

it("forwards agent replies as speakable UTF-8 chunks only during the call", async () => {
  let publish: (text: string) => void = vi.fn();
  const unsubscribe = vi.fn();
  const call = browser((send) => {
    publish = send;
    return unsubscribe;
  });
  call.allow();
  await call.ready;
  call.channel.onopen();
  const first = "a".repeat(499);
  publish(`${first}🚀`);
  expect(call.channel.send).toHaveBeenNthCalledWith(1, frame(first));
  expect(call.channel.send).toHaveBeenNthCalledWith(2, frame("🚀"));
  call.abort.abort();
  await call.done;
  expect(unsubscribe).toHaveBeenCalledOnce();
  publish("After hangup");
  expect(call.channel.send).toHaveBeenCalledTimes(2);
});
