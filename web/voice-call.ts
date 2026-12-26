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

function conversation(
  onTask: (text: string) => void,
  onStatus: (text: string) => void,
  channel: RTCDataChannel,
  end: () => void,
) {
  const seen = new Set<string>();
  const words: Array<string> = [];
  let partial = "";
  let consumed = "";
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
    if (type === "input_transcript.added" && isJsonObject(item) && typeof item.text === "string") {
      partial += item.text;
      onStatus("Listening");
    }
    if (type === "output_transcript.added") {
      onStatus("Speaking");
    }
    if (type === "turn.done" && isJsonObject(turn)) {
      if (turn.role === "assistant") {
        onStatus("Listening");
      }
      if (turn.role === "user") {
        const final =
          typeof turn.transcript === "string" && turn.transcript.trim() ? turn.transcript : partial;
        words.push(final.startsWith(consumed) ? final.slice(consumed.length) : final);
        partial = "";
        consumed = "";
        onStatus("Thinking");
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
      onTask(taskWithTranscript(task, words.join("\n").trim()));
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

export async function startCall(
  signal: AbortSignal,
  onTask: (text: string) => void,
  onStatus: (text: string) => void,
  subscribe?: (publish: (reply: string) => void) => () => void,
): Promise<void> {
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
  let unsubscribe: (() => void) | undefined;
  async function connect() {
    onStatus("Requesting microphone");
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
    input.onended = end;
    peer.addTrack(input, stream);
    peer.ontrack = ({ track }) => {
      track.onended = end;
      audio.srcObject = new MediaStream([track]);
      audio.play().catch(ended.reject);
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        ended.reject(new Error("Voice connection failed"));
      }
      if (peer.connectionState === "closed") {
        end();
      }
    };
    const channel = peer.createDataChannel("oai-events");
    const receive = conversation(onTask, onStatus, channel, end);
    channel.onopen = () => {
      if (lifetime.signal.aborted || signal.aborted) {
        return;
      }
      try {
        unsubscribe = subscribe?.((reply) => {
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
        onStatus("Listening");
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
    onStatus("Connecting");
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    if (!offer.sdp) {
      throw new Error("No voice offer");
    }
    const sdp = await api.voiceAnswer(offer.sdp, lifetime.signal);
    await peer.setRemoteDescription({ type: "answer", sdp });
  }
  try {
    connect().catch(ended.reject);
    await ended.promise;
  } finally {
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
