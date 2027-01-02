import { Input } from "@earendil-works/elanor-react";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AgentAsk, AskedField, AskedFill } from "../clients/pi-roam/shared/agent-row.ts";
import { filledLine, isFilled, isHidden, onceName, suggestedIn } from "../src/fill-ask.ts";
import { api } from "./api.ts";
import { AskCard, useAnswered } from "./ask-card.tsx";
import type { AskCardOf } from "./ask-card.tsx";
import { Views } from "./decision.tsx";
import { go } from "./hooks.ts";
import { BoxIcon, TickedBoxIcon } from "./icons.tsx";
import { SaveForm } from "./settings-part.tsx";

type FillsAsk = AgentAsk & { fill: AskedFill };

export const asksToFill = (ask: AgentAsk): ask is FillsAsk => ask.fill !== undefined;

const PLAIN = {
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

// agent-default (not a user rule): 2027-01-02 — as many as are quicker to read beside each other than in a menu.
const MOST_IN_SIGHT = 6;

const isSame = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  one.length === other.length && one.every((text, index) => text === other[index]);

type Entered = ReadonlyArray<string>;

type FieldOf<Kind extends AskedField["kind"]> = {
  field: Extract<AskedField, { kind: Kind }>;
  name: ReactNode;
  entered: Entered;
  onChange: (entered: Entered) => void;
};

function Written({
  field: { kind },
  name,
  entered: [value = ""],
  onChange,
}: FieldOf<"password" | "code" | "text">) {
  return (
    <>
      {kind === "password" && (
        // iOS autofill puts the user name into the text field before a password field, which may be a different field of the card.
        <span className="sr-only" aria-hidden="true">
          <input autoComplete="username" tabIndex={-1} />
        </span>
      )}
      <label>
        <span>{name}</span>
        <Input
          {...PLAIN}
          type={kind === "password" ? "password" : "text"}
          autoComplete={
            kind === "password" ? "current-password" : kind === "code" ? "one-time-code" : "off"
          }
          value={value}
          onChange={(event) => onChange([event.target.value])}
        />
      </label>
    </>
  );
}

function Menu({ field: { options }, name, entered: [value = ""], onChange }: FieldOf<"select">) {
  return (
    <label>
      <span>{name}</span>
      <select value={value} onChange={(event) => onChange([event.target.value])}>
        <option value="" disabled>
          Choose…
        </option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

function Chosen({
  field: { kind, options },
  name,
  entered,
  onChange,
}: FieldOf<"select" | "multi_select">) {
  const group = useId();
  const isOne = kind === "select";
  return (
    <fieldset className="chosen-from">
      <legend>{name}</legend>
      <div>
        {options.map((option) => (
          <label key={option}>
            <input
              type={isOne ? "radio" : "checkbox"}
              name={group}
              checked={entered.includes(option)}
              onChange={({ target }) =>
                onChange(
                  isOne
                    ? [option]
                    : options.filter((one) =>
                        one === option ? target.checked : entered.includes(one),
                      ),
                )
              }
            />
            {!isOne && (entered.includes(option) ? <TickedBoxIcon /> : <BoxIcon />)}
            <span>{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Field({
  field,
  entered,
  onChange,
}: {
  field: AskedField;
  entered: Entered;
  onChange: (entered: Entered) => void;
}) {
  const suggested = suggestedIn(field);
  const name = (
    <>
      {field.label}
      {suggested.length > 0 ? (
        <span
          className="quiet"
          style={{ visibility: isSame(entered, suggested) ? "visible" : "hidden" }}
        >
          {" "}
          · from the agent, please check
        </span>
      ) : (
        field.kind === "multi_select" && <span className="quiet"> · choose all that apply</span>
      )}
    </>
  );
  const shared = { name, entered, onChange };
  switch (field.kind) {
    case "multi_select":
      return <Chosen {...shared} field={field} />;
    case "select":
      return field.options.length > MOST_IN_SIGHT ? (
        <Menu {...shared} field={field} />
      ) : (
        <Chosen {...shared} field={field} />
      );
    default:
      return <Written {...shared} field={field} />;
  }
}

export function FillCard(props: AskCardOf<FillsAsk>) {
  const { agent, ask } = props;
  const onSaved = useAnswered(props);
  const { site, fields } = ask.fill;
  const [entered, setEntered] = useState<ReadonlyArray<Entered>>(() => fields.map(suggestedIn));
  const given = useRef<string>(undefined);
  const [once] = useState(() => crypto.randomUUID());
  const hides = fields.some(isHidden);
  const save = async () => {
    const hidden = fields.flatMap((field, index) =>
      isHidden(field)
        ? [{ name: onceName(field.label), value: entered[index]?.join("") ?? "" }]
        : [],
    );
    const all = JSON.stringify(hidden);
    if (hidden.length > 0 && given.current !== all) {
      await api.give(agent.id, { site, values: hidden });
      given.current = all;
    }
    const text = fields.map((field, index) => filledLine(field, entered[index] ?? [])).join("\n");
    await api.answer(agent.id, [{ id: ask.id, text }], once);
    setEntered(fields.map(() => []));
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
            label="Fill in"
            isReady={fields.every((field, index) => isFilled(field, entered[index] ?? []))}
            save={save}
            onSaved={onSaved}
            beside={skip}
          >
            {fields.map((field, index) => (
              <Field
                key={field.label}
                field={field}
                entered={entered[index] ?? []}
                onChange={(next) =>
                  setEntered((before) => before.map((one, at) => (at === index ? next : one)))
                }
              />
            ))}
            <p className="quiet">
              For <b>{site}</b>.{" "}
              {hides &&
                `Hidden fields are typed in once and deleted after 15 minutes. The agent can’t see them. `}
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
