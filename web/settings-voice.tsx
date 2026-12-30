import { Button } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { useRef, useState } from "react";
import { api } from "./api.ts";

import { Notice } from "./notice.tsx";
import { Group } from "./settings-part.tsx";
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
    <>
      <Notice problem={problem} />
      <Group label="Voice" note="Tap the phone in a chat to talk, or hold it for Codex Live.">
        <label className="item-head">
          <span className="what">Voice</span>
          <select value={prefs.voice} onChange={(event) => update({ voice: event.target.value })}>
            {VOICES.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.label}
              </option>
            ))}
          </select>
        </label>
        <label className="item-head">
          <span className="what">Language</span>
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
        <Slider
          name="Speed"
          shown={`${prefs.speed.toFixed(2)}×`}
          value={prefs.speed}
          min={0.7}
          max={1.5}
          step={0.05}
          onChange={(speed) => update({ speed })}
        />
        <Slider
          name="Pause before sending"
          shown={`${prefs.pause.toFixed(1)} s`}
          value={prefs.pause}
          min={0.4}
          max={1.6}
          step={0.1}
          onChange={(pause) => update({ pause })}
        />
      </Group>
      <Button hierarchy="secondary" disabled={testing} onClick={() => void playSample()}>
        {testing ? "Playing…" : "Play a sample"}
      </Button>
    </>
  );
}

function Slider({
  name,
  shown,
  onChange,
  ...range
}: {
  name: string;
  /** The value with its unit. */
  shown: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="item-head slider">
      <span className="what">{name}</span>
      <span className="value quiet">{shown}</span>
      <input type="range" {...range} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}
