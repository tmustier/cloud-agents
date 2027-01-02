import { isJsonObject } from "../src/parse.ts";
import type { VoiceTask } from "./voice-replies.ts";
import { api } from "./api.ts";
import { openMicrophone } from "./open-microphone.ts";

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
  const task = text.slice(0, at);
  const quote = words.endsWith(`\n${task}`) ? words.slice(0, -task.length - 1) : words;
  return words === task ? task : `${task}\n\n> ${quote.replaceAll("\n", "\n> ")}`;
}

export type Captions = { user: string; assistant: string };

export type VoiceCallPhase =
  | "requesting_mic"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "ended"
  | "failed";

type Call = {
  task: VoiceTask;
  status: (text: string, expectingReply?: boolean) => void;
  captions: (text: Captions) => void;
  microphone: (stream: MediaStream) => void;
  playback: (retry?: () => void) => void;
};

function conversation(call: Call, delegate: (id: string, task: string) => void, end: () => void) {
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
    call.status("Codex is listening");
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
      delegate(item.id, taskWithTranscript(task, words.join("\n").trim()));
      words.length = 0;
    } else {
      delegate(item.id, "");
    }
  };
}

function speakReply(channel: RTCDataChannel, reply: string, delegation?: string) {
  const send = (text: string) =>
    channel.send(
      JSON.stringify({
        ...(delegation === undefined
          ? { type: "session.context.append" }
          : { type: "delegation.context.append", delegation_item_id: delegation }),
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
  let phase: VoiceCallPhase = "requesting_mic";
  const end = () => {
    if (phase === "ended" || phase === "failed") {
      return;
    }
    phase = "ended";
    ended.resolve();
  };
  const fail = (error: unknown) => {
    if (phase === "ended" || phase === "failed") {
      return;
    }
    phase = "failed";
    ended.reject(error);
  };
  signal.addEventListener("abort", end, { once: true });
  let mic: MediaStream | undefined;
  let connecting: ReturnType<typeof setTimeout> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  // agent-default (not a user rule): 2026-12-27
  const waitForConnection = () =>
    setTimeout(
      () => fail(new Error("Voice didn’t connect. Try a different network or start a new call.")),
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
          fail(error);
        }
      },
    );
  };
  async function connect() {
    phase = "requesting_mic";
    call.status("Requesting microphone");
    const stream = await openMicrophone({ echoCancellation: true, noiseSuppression: true });
    if (lifetime.signal.aborted) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }
    mic = stream;
    const [input] = stream.getAudioTracks();
    if (!input || input.readyState === "ended") {
      throw new Error("No microphone available");
    }
    input.enabled = false;
    input.onended = () => fail(new Error("Microphone disconnected. Start a new call."));
    peer.addTrack(input, stream);
    peer.ontrack = ({ track }) => {
      track.onended = end;
      audio.srcObject = new MediaStream([track]);
      play();
    };
    const channel = peer.createDataChannel("oai-events");
    let status = "Connecting";
    const showStatus = () => {
      call.status(phase === "reconnecting" ? "Reconnecting…" : input.muted ? "Mic muted" : status);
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
    const check = () => {
      if (input.readyState === "ended") {
        fail(new Error("Microphone disconnected. Start a new call."));
      } else if (peer.connectionState === "failed") {
        fail(new Error("Voice connection failed"));
      } else if (
        peer.connectionState === "closed" ||
        channel.readyState === "closed" ||
        channel.readyState === "closing"
      ) {
        end();
      } else {
        if (peer.connectionState === "disconnected") {
          phase = "reconnecting";
        } else if (phase === "reconnecting" && channel.readyState === "open") {
          phase = "connected";
        }
        showStatus();
      }
    };
    peer.onconnectionstatechange = check;
    if (typeof document !== "undefined") {
      const resume = () => {
        if (!document.hidden) {
          check();
          if (audio.srcObject && audio.paused && channel.readyState === "open") {
            play();
          }
        }
      };
      document.addEventListener("visibilitychange", resume, { signal: lifetime.signal });
      window.addEventListener("pageshow", resume, { signal: lifetime.signal });
    }
    const connected = () =>
      !lifetime.signal.aborted && !signal.aborted && channel.readyState === "open";
    const speak = (text: string, delegation?: string) => {
      if (!connected()) {
        return;
      }
      try {
        speakReply(channel, text, delegation);
      } catch (error) {
        fail(error);
      }
    };
    const delegate = (id: string, text: string) => {
      if (!text) {
        speak("The request was empty. Ask the user to repeat it.", id);
        return;
      }
      update("Sending to agent");
      let replied = false;
      const sent = call.task(
        text,
        (answer, kind) => {
          if (!connected()) {
            return;
          }
          replied = true;
          update("Waiting for Codex", true);
          speak(answer, kind === "answer" ? id : undefined);
        },
        lifetime.signal,
      );
      sent.then(
        () => {
          if (!replied && connected()) {
            update("Waiting for agent");
            speak("The request reached the agent. Its reply will come back into this call.");
          }
        },
        () => {
          if (!replied && connected()) {
            update("Delivery unconfirmed");
            speak("Delivery to the agent could not be confirmed. Check the chat.", id);
          }
        },
      );
    };
    const receive = conversation({ ...call, status: update }, delegate, end);
    channel.onopen = () => {
      if (lifetime.signal.aborted || signal.aborted) {
        return;
      }
      try {
        clearTimeout(connecting);
        phase = "connected";
        input.enabled = true;
        call.microphone(stream);
        update("Mic on", true);
        speak(
          "The call just connected. The caller is waiting for a brief hello to check the sound.",
        );
      } catch (error) {
        fail(error);
      }
    };
    channel.onclose = end;
    channel.onerror = () => fail(new Error("Voice channel failed"));
    channel.binaryType = "arraybuffer";
    channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (lifetime.signal.aborted || signal.aborted) {
        return;
      }
      try {
        const text = typeof data === "string" ? data : new TextDecoder().decode(data);
        receive(JSON.parse(text));
      } catch (error) {
        fail(error);
      }
    };
    phase = "connecting";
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
    connect().catch(fail);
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
  }
}
