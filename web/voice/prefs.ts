import { isJsonObject, parseJsonObject } from "../../src/parse.ts";
import {
  DEFAULT_LANGUAGE,
  DEFAULT_PAUSE,
  DEFAULT_SPEED,
  DEFAULT_VOICE,
} from "../../src/speech-protocol.ts";

export type VoicePrefs = {
  voice: string;
  language: string;
  speed: number;
  pause: number;
};

const STORAGE_KEY = "cloud-agents.voice-prefs";

export const VOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "supertonic-F1", label: "Female 1" },
  { id: "supertonic-F2", label: "Female 2" },
  { id: "supertonic-F3", label: "Female 3" },
  { id: "supertonic-F4", label: "Female 4" },
  { id: "supertonic-F5", label: "Female 5" },
  { id: "supertonic-M1", label: "Male 1" },
  { id: "supertonic-M2", label: "Male 2" },
  { id: "supertonic-M3", label: "Male 3" },
  { id: "supertonic-M4", label: "Male 4" },
  { id: "supertonic-M5", label: "Male 5" },
];

export const LANGUAGES: ReadonlyArray<{ code: string; label: string }> = [
  { code: "en", label: "English" },
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
  { code: "es", label: "Spanish" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
];

export function defaultVoicePrefs(): VoicePrefs {
  return {
    voice: DEFAULT_VOICE,
    language: DEFAULT_LANGUAGE,
    speed: DEFAULT_SPEED,
    pause: DEFAULT_PAUSE,
  };
}

export function loadVoicePrefs(): VoicePrefs {
  const defaults = defaultVoicePrefs();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed = parseJsonObject(raw);
    if (!isJsonObject(parsed)) {
      return defaults;
    }
    return {
      voice:
        typeof parsed["voice"] === "string" && VOICES.some((v) => v.id === parsed["voice"])
          ? parsed["voice"]
          : defaults.voice,
      language:
        typeof parsed["language"] === "string" &&
        LANGUAGES.some((l) => l.code === parsed["language"])
          ? parsed["language"]
          : defaults.language,
      speed:
        typeof parsed["speed"] === "number" &&
        Number.isFinite(parsed["speed"]) &&
        parsed["speed"] >= 0.6 &&
        parsed["speed"] <= 1.6
          ? parsed["speed"]
          : defaults.speed,
      pause:
        typeof parsed["pause"] === "number" &&
        Number.isFinite(parsed["pause"]) &&
        parsed["pause"] >= 0.3 &&
        parsed["pause"] <= 2
          ? parsed["pause"]
          : defaults.pause,
    };
  } catch {
    return defaults;
  }
}

export function saveVoicePrefs(prefs: VoicePrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage throws when it is full or in private mode.
  }
}
