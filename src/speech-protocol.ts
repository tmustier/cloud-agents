import { isJsonObject, parseJsonObject } from "./parse";

const ROOM_COMMANDS = new Set(["reset", "vad", "config", "speak", "cancel"]);
const MAX_SPEAK_TEXT = 2000;
const MAX_SAMPLE_TEXT = 300;
const VOICE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const LANGUAGE_TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/;

export const DEFAULT_VOICE = "supertonic-F1";
export const DEFAULT_LANGUAGE = "en";
export const DEFAULT_SPEED = 1.05;
export const DEFAULT_PAUSE = 0.8;

const VOICE_PROMPT = [
  "The owner is talking to you by voice: their messages are transcribed speech (expect recognition errors and read them charitably),",
  "and your text replies are read aloud sentence by sentence.",
  "Short, plain spoken sentences work best because Markdown, headings, lists, tables, code blocks, URLs and long file paths are skipped or sound awkward when spoken.",
  "Before using tools, a brief sentence saying what you are about to do fills the silence while you work.",
  "When the owner talks over you, your run is stopped, so handing longer work (coding, commands, research, multi-step tasks) to a subagent without waiting keeps you responsive.",
].join(" ");

function languageName(language: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

/** Prompt section describing voice mode while the owner has a live voice connection open. */
export function voiceSectionText(language: string | undefined): string {
  if (language === undefined || language.toLowerCase().split("-")[0] === "en") {
    return VOICE_PROMPT;
  }
  const name = languageName(language);
  return `${VOICE_PROMPT} Their chosen voice speaks ${name}, so replies in ${name} will sound natural aloud.`;
}

export function parseSilence(value: string | null): number | undefined {
  if (value === null || value === "") {
    return undefined;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0.3 && seconds <= 2 ? seconds : undefined;
}

export function parseVoiceLanguage(value: unknown): string | undefined {
  return typeof value === "string" && LANGUAGE_TAG.test(value) ? value : undefined;
}

export type SampleRequest = {
  text: string;
  voice?: string;
  speed?: number;
  language?: string;
};

export function parseSampleRequest(body: unknown): SampleRequest | undefined {
  if (!isJsonObject(body)) {
    return undefined;
  }
  const rawText = typeof body["text"] === "string" ? body["text"].trim() : "";
  const text = rawText === "" ? "Hello, I'm ready whenever you are." : rawText;
  if (text.length > MAX_SAMPLE_TEXT) {
    return undefined;
  }
  const voice =
    typeof body["voice"] === "string" && VOICE_NAME.test(body["voice"]) ? body["voice"] : undefined;
  const language = parseVoiceLanguage(body["language"]);
  const rawSpeed = body["speed"];
  const speed =
    typeof rawSpeed === "number" && Number.isFinite(rawSpeed) && rawSpeed >= 0.5 && rawSpeed <= 2
      ? rawSpeed
      : undefined;
  return {
    text,
    ...(voice !== undefined && { voice }),
    ...(speed !== undefined && { speed }),
    ...(language !== undefined && { language }),
  };
}

/** Validates a client room text command, returning clean JSON or undefined to drop it. */
export function filterRoomCommand(raw: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = parseJsonObject(raw);
  } catch {
    return undefined;
  }
  if (!isJsonObject(parsed)) {
    return undefined;
  }
  const type = parsed["type"];
  if (typeof type !== "string" || !ROOM_COMMANDS.has(type)) {
    return undefined;
  }
  if (type === "speak") {
    if (
      typeof parsed["id"] !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(parsed["id"]) ||
      typeof parsed["text"] !== "string" ||
      parsed["text"].length === 0 ||
      parsed["text"].length > MAX_SPEAK_TEXT
    ) {
      return undefined;
    }
  }
  return JSON.stringify(parsed);
}
