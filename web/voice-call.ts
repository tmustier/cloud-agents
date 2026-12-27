import { isJsonObject } from "../src/parse.ts";
import { api } from "./api.ts";

const TRANSCRIPT = `\n\n<user_voice_transcript>
These are the user's transcribed words since the previous voice handoff. Use them for details the request above left out; do not redo work already done.
`;
const END_TRANSCRIPT = "\n</user_voice_transcript>";

function taskWithTranscript(task: string, words: string) {
  if (!words) {
    return task;
  }
  const escaped = words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return task + TRANSCRIPT + escaped + END_TRANSCRIPT;
}

export function withSpokenQuote(text: string): string {
  const at = text.lastIndexOf(TRANSCRIPT);
  if (at < 0 || !text.endsWith(END_TRANSCRIPT)) {
    return text;
  }
  const words = text
    .slice(at + TRANSCRIPT.length, -END_TRANSCRIPT.length)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return `${text.slice(0, at)}\n\n> ${words.replaceAll("\n", "\n> ")}`;
}

export type Captions = { user: string; assistant: string };

type Call = {
  task: (text: string) => void;
  status: (text: string, expectingReply?: boolean) => void;
  captions: (text: Captions) => void;
  microphone: (stream: MediaStream) => void;
  playback: (retry?: () => void) => void;
  subscribe: (publish: (reply: string) => void) => () => void;
};

function conversation(call: Call, channel: RTCDataChannel, end: () => void) {
  const seen = new Set<string>();
  const words: Array<string> = [];
  let partial = "";
  let consumed = "";
  let user = "";
  let assistant = "";
  let output = "";
  const hearing = () => {
    assistant = "";
    output = "";
    user = partial;
    call.captions({ user, assistant });
    call.status("Codex hears you");
  };
  return (message: unknown) => {
    if (!isJsonObject(message)) {
      return;
    }
    const { type, item, turn } = message;
    if (type === "error") {
      const error = isJsonObject(message.error) ? message.error : message;
      throw new Error(typeof error.message === "string" ? error.message : "Voice call failed");
    }
    if (type === "session.closed") {
      end();
    }
    if (type === "turn.created" && isJsonObject(turn) && turn.role === "user") {
      hearing();
    }
    if (type === "input_transcript.added" && isJsonObject(item) && typeof item.text === "string") {
      partial += item.text;
      hearing();
    }
    if (type === "output_transcript.added") {
      if (isJsonObject(item) && typeof item.text === "string") {
        output += item.text;
        assistant = output;
        call.captions({ user, assistant });
      }
      call.status("Codex speaking");
    }
    if (type === "turn.done" && isJsonObject(turn)) {
      const final =
        typeof turn.transcript === "string" && turn.transcript.trim() ? turn.transcript : "";
      if (turn.role === "assistant") {
        assistant = final || output;
        output = "";
        call.captions({ user, assistant });
        call.status("Mic on");
      }
      if (turn.role === "user") {
        user = final || partial;
        words.push(user.startsWith(consumed) ? user.slice(consumed.length) : user);
        partial = "";
        consumed = "";
        call.captions({ user, assistant });
        call.status("Waiting for Codex", true);
      }
    }
    if (
      type !== "delegation.created" ||
      !isJsonObject(item) ||
      item.type !== "delegation" ||
      item.target !== "client" ||
      typeof item.id !== "string" ||
      !item.id ||
      seen.has(item.id) ||
      !Array.isArray(item.content)
    ) {
      return;
    }
    const task = item.content
      .map((part: unknown) =>
        isJsonObject(part) && part.type === "input_text" && typeof part.text === "string"
          ? part.text
          : "",
      )
      .join("")
      .trim();
    seen.add(item.id);
    const turnKey = JSON.stringify([item.user_bidi_turn_id, task]);
    if (typeof item.user_bidi_turn_id === "string" && item.user_bidi_turn_id) {
      if (seen.has(turnKey)) {
        return;
      }
      seen.add(turnKey);
    }
    if (task) {
      // Codex Live can delegate a partial transcript before sending the final turn.done.
      words.push(partial.slice(consumed.length));
      consumed = partial;
      call.task(taskWithTranscript(task, words.join("\n").trim()));
      words.length = 0;
    }
    channel.send(
      JSON.stringify({
        type: "delegation.context.append",
        delegation_item_id: item.id,
        channel: "speakable",
        content: [
          {
            type: "input_text",
            text: task
              ? "The task was passed to the agent. Results will appear in chat."
              : "The request was empty. Ask the user to repeat it.",
          },
        ],
      }),
    );
  };
}

function speakReply(channel: RTCDataChannel, reply: string) {
  const send = (text: string) =>
    channel.send(
      JSON.stringify({
        type: "session.context.append",
        channel: "speakable",
        content: [{ type: "input_text", text }],
      }),
    );
  // pi-live-voice splits Codex Live context appends at 500 UTF-8 bytes.
  const encoder = new TextEncoder();
  let chunk = "";
  let size = 0;
  for (const character of reply.trim()) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 500) {
      send(chunk);
      chunk = "";
      size = 0;
    }
    chunk += character;
    size += bytes;
  }
  if (chunk) {
    send(chunk);
  }
}

// The calls endpoint takes a single SDP offer, not trickled ICE candidates.
async function gatheredOffer(peer: RTCPeerConnection, signal: AbortSignal) {
  await peer.setLocalDescription(await peer.createOffer());
  signal.throwIfAborted();
  if (peer.iceGatheringState !== "complete") {
    await new Promise<void>((resolve, reject) => {
      const gathered = () => {
        if (peer.iceGatheringState === "complete") {
          peer.removeEventListener("icegatheringstatechange", gathered);
          resolve();
        }
      };
      peer.addEventListener("icegatheringstatechange", gathered, { signal });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }
  const sdp = peer.localDescription?.sdp;
  if (!sdp) {
    throw new Error("No voice offer");
  }
  return sdp;
}

export async function startCall(signal: AbortSignal, call: Call): Promise<void> {
  if (signal.aborted) {
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
    throw new Error("Voice calls need a browser with microphone and WebRTC support.");
  }
  const audio = new Audio();
  const peer = new RTCPeerConnection();
  const ended = Promise.withResolvers<void>();
  const lifetime = new AbortController();
  const end = () => ended.resolve();
  signal.addEventListener("abort", end, { once: true });
  let mic: MediaStream | undefined;
  let connecting: ReturnType<typeof setTimeout> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  // agent-default (not a user rule): 2026-12-27
  const waitForConnection = () =>
    setTimeout(
      () =>
        ended.reject(
          new Error("Voice didn’t connect. Try a different network or start a new call."),
        ),
      15_000,
    );
  const play = () => {
    audio.play().then(
      () => {
        if (!lifetime.signal.aborted) {
          call.playback();
        }
      },
      (error: unknown) => {
        if (lifetime.signal.aborted) {
          return;
        }
        if (error instanceof DOMException && error.name === "NotAllowedError") {
          call.playback(play);
        } else {
          ended.reject(error);
        }
      },
    );
  };
  let unsubscribe: (() => void) | undefined;
  async function connect() {
    call.status("Requesting microphone");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (lifetime.signal.aborted) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }
    mic = stream;
    const [input] = stream.getAudioTracks();
    if (!input) {
      throw new Error("No microphone available");
    }
    input.enabled = false;
    input.onended = () => ended.reject(new Error("Microphone disconnected. Start a new call."));
    peer.addTrack(input, stream);
    peer.ontrack = ({ track }) => {
      track.onended = end;
      audio.srcObject = new MediaStream([track]);
      play();
    };
    const channel = peer.createDataChannel("oai-events");
    let status = "Connecting";
    const showStatus = () => {
      call.status(
        peer.connectionState === "disconnected"
          ? "Reconnecting…"
          : input.muted
            ? "Mic muted"
            : status,
      );
    };
    const update = (next: string, expectingReply = false) => {
      status = next;
      showStatus();
      clearTimeout(waiting);
      if (expectingReply) {
        // agent-default (not a user rule): 2026-12-27
        waiting = setTimeout(() => update("No reply from Codex yet"), 8000);
      }
    };
    input.onmute = input.onunmute = showStatus;
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        ended.reject(new Error("Voice connection failed"));
      } else if (peer.connectionState === "closed") {
        end();
      } else {
        showStatus();
      }
    };
    const receive = conversation({ ...call, status: update }, channel, end);
    channel.onopen = () => {
      if (lifetime.signal.aborted || signal.aborted) {
        return;
      }
      try {
        clearTimeout(connecting);
        unsubscribe = call.subscribe((reply) => {
          if (lifetime.signal.aborted || signal.aborted || channel.readyState !== "open") {
            return;
          }
          try {
            speakReply(channel, reply);
          } catch (error) {
            ended.reject(error);
          }
        });
        input.enabled = true;
        call.microphone(stream);
        update("Mic on", true);
        speakReply(
          channel,
          "The call just connected. The caller is waiting for a brief hello to check the sound.",
        );
      } catch (error) {
        ended.reject(error);
      }
    };
    channel.onclose = end;
    channel.onerror = () => ended.reject(new Error("Voice channel failed"));
    channel.binaryType = "arraybuffer";
    channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (lifetime.signal.aborted || signal.aborted) {
        return;
      }
      try {
        const text = typeof data === "string" ? data : new TextDecoder().decode(data);
        receive(JSON.parse(text));
      } catch (error) {
        ended.reject(error);
      }
    };
    call.status("Connecting");
    connecting = waitForConnection();
    const offer = await gatheredOffer(peer, lifetime.signal);
    clearTimeout(connecting);
    const sdp = await api.voiceAnswer(offer, lifetime.signal);
    lifetime.signal.throwIfAborted();
    connecting = waitForConnection();
    await peer.setRemoteDescription({ type: "answer", sdp });
  }
  try {
    connect().catch(ended.reject);
    await ended.promise;
  } finally {
    clearTimeout(connecting);
    clearTimeout(waiting);
    lifetime.abort();
    signal.removeEventListener("abort", end);
    for (const track of mic?.getTracks() ?? []) {
      track.stop();
    }
    peer.close();
    audio.pause();
    audio.srcObject = null;
    unsubscribe?.();
  }
}
