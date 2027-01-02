import "./workspace.css";
import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { Sharing } from "../src/sharing.ts";
import { Panel } from "./dialog.tsx";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { PROMPT_WARNING, SHARING_CHOICES } from "./workspace.ts";

export function Choices<Value extends string>({
  name,
  value,
  options,
  onChange,
  disabled = false,
}: {
  name: string;
  value: Value | undefined;
  options: ReadonlyArray<{ value: Value; label: string; about?: string | undefined }>;
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <div className="choices" role="radiogroup" aria-label={name}>
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          <span>
            <strong>{option.label}</strong>
            {option.about !== undefined && <span className="quiet">{option.about}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

export function ChoicesCover({ rows }: { rows: number }) {
  return (
    <div className="choices" role="status" aria-label="Loading…">
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="choice">
          <span className="ghost" style={{ inlineSize: `${64 - (index % 3) * 14}%` }} />
        </span>
      ))}
    </div>
  );
}

export function SharingChoice({
  name,
  value,
  onChange,
  disabled = false,
  aboutPrivate,
}: {
  name: string;
  value: Sharing;
  onChange: (sharing: Sharing) => void;
  disabled?: boolean;
  aboutPrivate?: string;
}) {
  return (
    <Choices
      name={name}
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={SHARING_CHOICES.map(({ sharing, label, about }) => ({
        value: sharing,
        label,
        about: sharing === "private" ? (aboutPrivate ?? about) : about,
      }))}
    />
  );
}

export function ShareDialog({
  sharing,
  onShare,
  onClose,
}: {
  sharing: Sharing;
  onShare: (sharing: Sharing) => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [chosen, setChosen] = useState(sharing);
  return (
    <Panel title="Workspace access" className="share" onClose={onClose}>
      {(close) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen !== sharing) {
              void action.run(() => onShare(chosen)).then((saved) => saved && close());
            }
          }}
        >
          <SharingChoice
            name="Workspace access"
            value={chosen}
            onChange={setChosen}
            disabled={action.pending}
          />
          <p className="quiet">Threads started from it are shared the same way.</p>
          {chosen === "prompt" && sharing !== "prompt" && (
            <p className="warning" role="alert">
              {PROMPT_WARNING}
            </p>
          )}
          <Notice problem={action.problem} />
          <div className="share-main">
            <Button type="submit" disabled={action.pending || chosen === sharing}>
              {chosen === "prompt" && sharing !== "prompt" ? "Let the workspace prompt" : "Save"}
            </Button>
            <Button type="button" hierarchy="secondary" onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Panel>
  );
}

export function ReadOnly({ owner, model }: { owner: string; model: string | undefined }) {
  return (
    <p className="read-only" role="note">
      Read-only. {owner}’s agent{model && ` · ${model}`}
    </p>
  );
}
