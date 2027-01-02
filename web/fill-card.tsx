import { Input } from "@earendil-works/elanor-react";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AgentAsk, AskedField, AskedFill } from "../clients/pi-roam/shared/agent-row.ts";
import { filledLine, isFilled, isHidden, onceName, suggestedIn } from "../src/fill-ask.ts";
import type { Entered } from "../src/fill-ask.ts";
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

// No option starts with a space, so none is taken for this one.
const OTHER = " other";

const NOTHING: Entered = { chosen: [] };

const isSame = (one: Entered, other: Entered) =>
  one.other === other.other &&
  one.chosen.length === other.chosen.length &&
  one.chosen.every((text, index) => text === other.chosen[index]);

type FieldOf<Kind extends AskedField["kind"]> = {
  field: Extract<AskedField, { kind: Kind }>;
  name: ReactNode;
  entered: Entered;
  onChange: (entered: Entered) => void;
};

function Written({
  field: { kind },
  name,
  entered: {
    chosen: [value = ""],
  },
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
          onChange={(event) => onChange({ chosen: [event.target.value] })}
        />
      </label>
    </>
  );
}

const focusOnce = (field: HTMLElement | null) => field?.focus();

function InOwnWords({
  label,
  entered,
  onChange,
}: {
  label: string;
  entered: Entered;
  onChange: (entered: Entered) => void;
}) {
  return entered.other === undefined ? null : (
    <Input
      ref={focusOnce}
      type="text"
      autoComplete="off"
      aria-label={`Other answer: ${label}`}
      placeholder="In your own words"
      value={entered.other}
      onChange={(event) => onChange({ ...entered, other: event.target.value })}
    />
  );
}

function Menu({ field: { label, options, other }, name, entered, onChange }: FieldOf<"select">) {
  return (
    <>
      <label>
        <span>{name}</span>
        <select
          value={entered.other === undefined ? (entered.chosen[0] ?? "") : OTHER}
          onChange={({ target }) =>
            onChange(
              target.value === OTHER ? { chosen: [], other: "" } : { chosen: [target.value] },
            )
          }
        >
          <option value="" disabled>
            Choose…
          </option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
          {other && <option value={OTHER}>Other…</option>}
        </select>
      </label>
      <InOwnWords label={label} entered={entered} onChange={onChange} />
    </>
  );
}

function Chosen({
  field: { kind, label, options, other },
  name,
  entered,
  onChange,
}: FieldOf<"select" | "multi_select">) {
  const group = useId();
  const isOne = kind === "select";
  const pick = (option: string, isOn: boolean) =>
    onChange(
      isOne
        ? { chosen: [option] }
        : {
            ...entered,
            chosen: options.filter((one) => (one === option ? isOn : entered.chosen.includes(one))),
          },
    );
  const choice = (key: string, words: string, isOn: boolean, onPress: (isOn: boolean) => void) => (
    <label key={key}>
      <input
        type={isOne ? "radio" : "checkbox"}
        name={group}
        checked={isOn}
        onChange={({ target }) => onPress(target.checked)}
      />
      {!isOne && (isOn ? <TickedBoxIcon /> : <BoxIcon />)}
      <span>{words}</span>
    </label>
  );
  return (
    <fieldset className="chosen-from">
      <legend>{name}</legend>
      <div>
        {options.map((option) =>
          choice(option, option, entered.chosen.includes(option), (isOn) => pick(option, isOn)),
        )}
        {other &&
          choice(OTHER, "Other…", entered.other !== undefined, (isOn) =>
            onChange({
              chosen: isOne ? [] : entered.chosen,
              ...(isOn && { other: "" }),
            }),
          )}
      </div>
      <InOwnWords label={label} entered={entered} onChange={onChange} />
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
      {suggested.chosen.length > 0 ? (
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
        ? [{ name: onceName(field.label), value: entered[index]?.chosen.join("") ?? "" }]
        : [],
    );
    const all = JSON.stringify(hidden);
    if (hidden.length > 0 && given.current !== all) {
      await api.give(agent.id, { site, values: hidden });
      given.current = all;
    }
    const text = fields
      .map((field, index) => filledLine(field, entered[index] ?? NOTHING))
      .join("\n");
    await api.answer(agent.id, [{ id: ask.id, text }], once);
    setEntered(fields.map(() => NOTHING));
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
            isReady={fields.every((field, index) => isFilled(field, entered[index] ?? NOTHING))}
            save={save}
            onSaved={onSaved}
            beside={skip}
          >
            {fields.map((field, index) => (
              <Field
                key={field.label}
                field={field}
                entered={entered[index] ?? NOTHING}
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
