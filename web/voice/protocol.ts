/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

/** Commands the browser sends over the pi-speech voice room WebSocket. */
export type RoomCommand =
  | { type: "reset" }
  | { type: "vad"; silence: number }
  | { type: "config"; voice?: string; speed?: number; language?: string }
  | { type: "speak"; id: string; text: string }
  | { type: "cancel"; id?: string };

const MAX_SPEAK_TEXT = 2000;
// pi-speech accepts at most 16,000 bytes of PCM16 per microphone frame.
const MAX_MIC_SAMPLES = 8000;

export function sendMicrophone(socket: Pick<WebSocket, "send">, pcm: Int16Array): void {
  for (let at = 0; at < pcm.length; at += MAX_MIC_SAMPLES) {
    socket.send(pcm.slice(at, at + MAX_MIC_SAMPLES));
  }
}

/** Parts of one speakable sentence, each within the Worker's UTF-16 limit. */
export function* speechParts(text: string): Generator<string> {
  for (let at = 0; at < text.length;) {
    let end = at + MAX_SPEAK_TEXT;
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > at) {
        end = space;
      } else if (text.charCodeAt(end) >= 0xdc_00 && text.charCodeAt(end) <= 0xdf_ff) {
        end--;
      }
    }
    yield text.slice(at, end).trim();
    at = end + (text[end] === " " ? 1 : 0);
  }
}

export type RoomMember = { id: string; name: string; role: "owner" | "guest"; connections: number };

export type RoomEvent =
  | {
      type: "welcome";
      room: string;
      you: RoomMember & { connectionId: string };
      members: Array<RoomMember>;
      tts: { voice: string; speed: number | null; language?: string };
      current: { id: string; voice: string; sampleRate: number } | null;
      micSampleRate: number;
    }
  | { type: "member_joined" | "member_updated" | "member_left"; member: RoomMember }
  | { type: "config"; voice: string; speed: number | null; language?: string }
  | { type: "speak_ack"; id: string; duplicate: boolean }
  | { type: "vad"; silence: number }
  | { type: "tts_start"; id: string; voice: string; sampleRate: number; language?: string }
  | { type: "tts_done"; id: string; cancelled: boolean }
  | { type: "tts_error"; id: string; code: string; message: string }
  | { type: "talking"; participant: string; on: boolean }
  | { type: "speech_start" }
  | { type: "speech_end" }
  | { type: "final"; text: string; ms: number }
  | { type: "interim"; text: string; ms: number }
  | { type: "error"; code: string; message: string; id?: string };

export const AGENT_AUDIO = 1;
export const HUMAN_AUDIO = 2;
export const HUMAN_RATE = 16_000;

/** Parses a pi-speech binary room frame: kind(1), len(1), ASCII id(len), optional pad byte, PCM16LE mono. */
export function parseRoomFrame(
  frame: Uint8Array,
): { kind: number; id: string; pcm: Uint8Array } | undefined {
  const kind = frame[0];
  const length = frame[1];
  if (kind === undefined || length === undefined) {
    return undefined;
  }
  const offset = 2 + length + ((2 + length) & 1);
  if (frame.byteLength < offset) {
    return undefined;
  }
  let id = "";
  for (let index = 2; index < 2 + length; index++) {
    id += String.fromCharCode(frame[index] ?? 0);
  }
  return { kind, id, pcm: frame.slice(offset) };
}
