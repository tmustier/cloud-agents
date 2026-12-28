import { Button } from "@earendil-works/elanor-react";
import { useRef, useState } from "react";
import { api } from "./api.ts";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Part } from "./settings-part.tsx";
import { LANGUAGES, loadVoicePrefs, saveVoicePrefs, VOICES } from "./voice/prefs.ts";
import type { VoicePrefs } from "./voice/prefs.ts";

/** Voice settings for direct pi-speech voice mode (tap phone in a chat; hold phone for Codex Live). */
export function VoiceSettings() {
  const [prefs, setPrefs] = useState<VoicePrefs>(loadVoicePrefs);
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const playback = useRef<{ context: AudioContext; source: AudioBufferSourceNode }>(undefined);

  const update = (patch: Partial<VoicePrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      saveVoicePrefs(next);
      return next;
    });
  };

  const stopSample = () => {
    const active = playback.current;
    playback.current = undefined;
    if (active) {
      try {
        active.source.stop();
      } catch {
        // Already ended.
      }
      void active.context.close().catch(() => {});
    }
  };

  const playSample = async () => {
    stopSample();
    setProblem(undefined);
    setTesting(true);
    try {
      const context = new AudioContext();
      void context.resume().catch(() => {});
      const wav = await api.voiceSample({
        voice: prefs.voice,
        language: prefs.language,
        speed: prefs.speed,
      });
      const buffer = await context.decodeAudioData(wav);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      playback.current = { context, source };
      source.onended = () => {
        if (playback.current?.source === source) {
          stopSample();
          setTesting(false);
        }
      };
      source.start();
    } catch (error) {
      stopSample();
      setProblem(problemOf(error));
      setTesting(false);
    }
  };

  return (
    <Part
      title="Voice"
      about="Tap the phone in a chat for live voice with any model; press and hold it to use Codex Live instead."
    >
      <Notice problem={problem} />
      <div className="voice-settings">
        <label className="voice-setting">
          <span>Voice</span>
          <div className="voice-setting-row">
            <select value={prefs.voice} onChange={(event) => update({ voice: event.target.value })}>
              {VOICES.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.label}
                </option>
              ))}
            </select>
            <Button
              density="compact"
              hierarchy="secondary"
              disabled={testing}
              onClick={() => void playSample()}
            >
              {testing ? "Playing…" : "Test"}
            </Button>
          </div>
        </label>
        <label className="voice-setting">
          <span>Language</span>
          <select
            value={prefs.language}
            onChange={(event) => update({ language: event.target.value })}
          >
            {LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </label>
        <label className="voice-setting">
          <span>Speed ({prefs.speed.toFixed(2)}×)</span>
          <input
            type="range"
            min="0.7"
            max="1.5"
            step="0.05"
            value={prefs.speed}
            onChange={(event) => update({ speed: Number(event.target.value) })}
          />
        </label>
        <label className="voice-setting">
          <span>Pause before sending ({prefs.pause.toFixed(1)} s)</span>
          <input
            type="range"
            min="0.4"
            max="1.6"
            step="0.1"
            value={prefs.pause}
            onChange={(event) => update({ pause: Number(event.target.value) })}
          />
        </label>
      </div>
    </Part>
  );
}
