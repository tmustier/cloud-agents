import { Input } from "@earendil-works/elanor-react";
import { useRef, useState } from "react";
import type { AgentAsk, AskedField, AskedFill } from "../clients/pi-roam/shared/agent-row.ts";
import { isHidden, onceName } from "../src/fill-ask.ts";
import { api } from "./api.ts";
import { AskCard, useAnswered } from "./ask-card.tsx";
import type { AskCardOf } from "./ask-card.tsx";
import { Views } from "./decision.tsx";
import { go } from "./hooks.ts";
import { SaveForm } from "./settings-part.tsx";

type FillsAsk = AgentAsk & { fill: AskedFill };

export const asksToFill = (ask: AgentAsk): ask is FillsAsk => ask.fill !== undefined;

const PLAIN = {
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

function Field({
  field: { label, kind, value: prefilled },
  value,
  onChange,
}: {
  field: AskedField;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      {kind === "password" && (
        // An iPhone puts the user name into the text field before a password, which may be another one of the card.
        <span className="sr-only" aria-hidden="true">
          <input autoComplete="username" tabIndex={-1} />
        </span>
      )}
      <label>
        <span>
          {label}
          {prefilled !== undefined && prefilled !== "" && value === prefilled && (
            <span className="quiet"> · from the agent, please check</span>
          )}
        </span>
        <Input
          {...PLAIN}
          type={kind === "password" ? "password" : "text"}
          autoComplete={
            kind === "password" ? "current-password" : kind === "code" ? "one-time-code" : "off"
          }
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    </>
  );
}

/**
 * What a page in the agent's Chrome wants. Passwords and codes go to the Worker's store by themselves, for one use on
 * that page's site: the agent's answer only names them.
 */
export function FillCard(props: AskCardOf<FillsAsk>) {
  const { agent, ask } = props;
  const onSaved = useAnswered(props);
  const { site, fields } = ask.fill;
  const [values, setValues] = useState<ReadonlyArray<string>>(() =>
    fields.map(({ value }) => value ?? ""),
  );
  /** What was handed over, for when only the answer that says so has to be sent once more. */
  const given = useRef<string>(undefined);
  const [once] = useState(() => crypto.randomUUID());
  const hides = fields.some(isHidden);
  const save = async () => {
    const entered = fields.map((field, index) => ({ field, value: values[index] ?? "" }));
    const hidden = entered.flatMap(({ field, value }) =>
      isHidden(field) ? [{ name: onceName(field.label), value }] : [],
    );
    const all = JSON.stringify(hidden);
    if (hidden.length > 0 && given.current !== all) {
      await api.give(agent.id, { site, values: hidden });
      given.current = all;
    }
    const text = entered
      .map(({ field, value }) =>
        isHidden(field)
          ? `${field.label}: given for one use as ${onceName(field.label)}`
          : `${field.label}: ${value.trim()}`,
      )
      .join("\n");
    await api.answer(agent.id, [{ id: ask.id, text }], once);
    setValues(fields.map(() => ""));
  };
  return (
    <AskCard {...props} label="Fill in">
      {(skip) => (
        <>
          {ask.shows !== undefined && (
            <Views
              options={[{ label: ask.question, shows: ask.shows }]}
              look={0}
              onLook={() => {}}
            />
          )}
          <SaveForm
            label="Fill it in"
            isReady={values.every((value) => value.trim() !== "")}
            save={save}
            onSaved={onSaved}
            beside={skip}
          >
            {fields.map((field, index) => (
              <Field
                key={field.label}
                field={field}
                value={values[index] ?? ""}
                onChange={(value) =>
                  setValues((before) => before.map((one, at) => (at === index ? value : one)))
                }
              />
            ))}
            <p className="quiet">
              For <b>{site}</b>.{" "}
              {hides &&
                `What is hidden is typed there once and deleted after 15 minutes. The agent isn’t shown it. `}
              <button type="button" className="inline" onClick={() => go(`/a/${agent.id}/desktop`)}>
                Use the desktop instead
              </button>
            </p>
          </SaveForm>
        </>
      )}
    </AskCard>
  );
}
