import { Button } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { useLayoutEffect, useRef, useState } from "react";
import type { ShownDetails } from "../src/details.ts";
import { ownNames } from "../src/dictation-names.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";

import { Notice } from "./notice.tsx";
import { ownerSignal } from "./owner.ts";
import type { Answered } from "./question.ts";
import { Group, Item, SaveForm } from "./settings-part.tsx";
import { LANGUAGES, loadVoicePrefs, saveVoicePrefs, VOICES } from "./voice/prefs.ts";
import type { VoicePrefs } from "./voice/prefs.ts";

export function VoiceSettings({ details }: { details?: Answered<ShownDetails> }) {
  const [prefs, setPrefs] = useState<VoicePrefs>(loadVoicePrefs);
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const stopSample = useRef<() => void>(undefined);
  useLayoutEffect(() => () => stopSample.current?.(), []);

  const update = (patch: Partial<VoicePrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      saveVoicePrefs(next);
      return next;
    });
  };

  const playSample = async () => {
    stopSample.current?.();
    setProblem(undefined);
    setTesting(true);
    const sample = new AbortController();
    const { signal } = sample;
    const stop = () => {
      sample.abort();
      stopSample.current = undefined;
      setTesting(false);
    };
    stopSample.current = stop;
    window.addEventListener("pagehide", stop, { signal });
    ownerSignal.addEventListener("abort", stop, { signal });
    try {
      const context = new AudioContext();
      signal.addEventListener("abort", () => void context.close(), { once: true });
      const [wav] = await Promise.all([
        api.voiceSample(
          { voice: prefs.voice, language: prefs.language, speed: prefs.speed },
          signal,
        ),
        context.resume(),
      ]);
      signal.throwIfAborted();
      const buffer = await context.decodeAudioData(wav);
      signal.throwIfAborted();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.addEventListener("ended", stop, { signal });
      source.start();
    } catch (error) {
      if (!signal.aborted) {
        setProblem(problemOf(error));
        stop();
      }
    }
  };

  return (
    <>
      <Notice problem={problem} />
      <Group
        label="Voice"
        note={
          <>
            Tap the phone in a thread to talk, or hold it for Codex Live. Built-in voice uses
            Supertonic 3 (AI-generated speech; Open RAIL-M terms apply — see{" "}
            <a href="/THIRD-PARTY-NOTICES.txt" target="_blank" rel="noreferrer">
              THIRD-PARTY-NOTICES.txt
            </a>
            ).
          </>
        }
      >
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
      <Notice problem={details?.problem} />
      {details?.value !== undefined && <Dictation names={details.value.names ?? ""} />}
    </>
  );
}

function Dictation({ names }: { names: string }) {
  const count = ownNames(names).length;
  return (
    <Group
      title="Dictation"
      note="Names from your projects and recent threads are included automatically."
    >
      <Item name="Names and terms" value={count === 0 ? "Add" : String(count)} isToDo={count === 0}>
        {(close) => <NamesForm names={names} onSaved={close} />}
      </Item>
    </Group>
  );
}

function NamesForm({ names, onSaved }: { names: string; onSaved: () => void }) {
  const [written, setWritten] = useState(names);
  return (
    <SaveForm
      isReady={ownNames(written).join(", ") !== names}
      save={async () => {
        const saved = await api.setDetails({ names: written });
        answers.details.change(() => saved);
      }}
      onSaved={onSaved}
    >
      <label>
        <span>Words dictation should spell your way, separated by commas</span>
        <textarea
          value={written}
          rows={3}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => setWritten(event.target.value)}
        />
      </label>
    </SaveForm>
  );
}

function Slider({
  name,
  shown,
  onChange,
  ...range
}: {
  name: string;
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
