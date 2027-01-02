import type { ImageContent } from "@earendil-works/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

export function takesAudio(provider: string, model: string): boolean {
  return provider === "openai-codex" && model === "gpt-6.3-astra";
}

const formats = new Map([
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["webm", "audio/webm"],
  ["ogg", "audio/ogg"],
]);

export function hasWavSignature(bytes: Buffer): boolean {
  return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WAVE";
}

function wavDuration(bytes: Buffer): number | undefined {
  if (!hasWavSignature(bytes)) {
    return undefined;
  }
  let rate = 0;
  for (let i = 12; i + 8 <= bytes.length;) {
    const chunk = bytes.toString("latin1", i, i + 4);
    const size = bytes.readUInt32LE(i + 4);
    i += 8;
    if (i + size > bytes.length) {
      return undefined;
    }
    if (chunk === "fmt " && size >= 16) {
      rate = bytes.readUInt32LE(i + 8);
    }
    if (chunk === "data" && rate > 0) {
      return size / rate;
    }
    i += size + (size % 2);
  }
  return undefined;
}

export const MOST_HEARD = 50 * 1024 * 1024;
export const TOO_LONG_TO_HEAR = "Audio exceeds 50 MiB. Read a shorter clip.";

// Pi has only text and image blocks. Keep the audio MIME on its binary block until Codex serializes it.
export function audioBlock(bytes: Uint8Array, mimeType: string): ImageContent | string {
  if (!bytes.length) {
    return "Audio file is empty.";
  }
  if (bytes.length > MOST_HEARD) {
    return TOO_LONG_TO_HEAR;
  }
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (mimeType === "audio/wav") {
    const duration = wavDuration(data);
    if (duration === undefined) {
      return "Invalid WAV. Convert to PCM WAV first.";
    }
    if (duration < 0.025 || duration > 1200) {
      return "Use a WAV between 25 ms and 20 minutes long.";
    }
  }
  return { type: "image", mimeType, data: data.toString("base64") };
}

const fail = (text: string) => ({ isError: true, output: [{ type: "text" as const, text }] });

export function readAudio(
  read: (
    path: string,
    context: Parameters<ToolRegistration["execute"]>[2],
  ) => Promise<{ bytes: Uint8Array } | { error: string }>,
): ToolRegistration {
  return {
    name: "read_audio",
    deferred: true,
    description:
      "Listen to a WAV, MP3, M4A, WebM or Ogg file on your machine using openai-codex/gpt-6.3-astra. For an uploaded fileId, save it with read_file_ref first.",
    parameters: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
    replay: "safe",
    execute: async (args, api, context) => {
      const model = (await api.agent(context)).model;
      if (!model || !takesAudio(model.provider, model.modelId)) {
        return fail("read_audio requires openai-codex/gpt-6.3-astra.");
      }
      const path =
        isJsonObject(args) && typeof args["path"] === "string"
          ? args["path"].trim().replace(/^@/, "")
          : "";
      const mimeType = formats.get(/\.([^.]+)$/.exec(path)?.[1]?.toLowerCase() ?? "");
      if (!mimeType) {
        return fail("Provide a path ending in .wav, .mp3, .m4a, .webm or .ogg.");
      }
      const file = await read(path, context);
      if ("error" in file) {
        return fail(file.error);
      }
      const block = audioBlock(file.bytes, mimeType);
      return typeof block === "string"
        ? fail(block)
        : { output: [{ type: "text", text: `Audio: ${path} (${mimeType})` }, block] };
    },
  };
}

// https://github.com/IgorWarzocha/howaboua-agent-stuff/blob/main/packages/pi-codex-provider/src/providers/openai-codex/audio-input.ts
export function codexAudio(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("input" in payload) ||
    !Array.isArray(payload.input)
  ) {
    return undefined;
  }
  const input: Array<unknown> = payload.input;
  return {
    ...payload,
    input: input.map((item) => {
      if (!isJsonObject(item)) {
        return item;
      }
      const key = item["role"] === "user" ? "content" : "output";
      const parts: unknown = item[key];
      if (!Array.isArray(parts)) {
        return item;
      }
      return {
        ...item,
        [key]: parts.map((part: unknown) => {
          if (!isJsonObject(part) || part["type"] !== "input_image") {
            return part;
          }
          const url = part["image_url"];
          return typeof url === "string" && url.startsWith("data:audio/")
            ? { type: "input_audio", audio_url: url }
            : part;
        }),
      };
    }),
  };
}
