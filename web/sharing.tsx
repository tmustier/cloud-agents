import "./workspace.css";
import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { Sharing } from "../src/sharing.ts";
import { PROMPT_WARNING, SHARING_CHOICES } from "./workspace.ts";

/** How an agent of the reader's own is shared, in the words of the menu that changes it. */
export function sharingLabel(sharing: Sharing | undefined): string {
  return sharing === "view"
    ? "Shared: workspace can read"
    : sharing === "prompt"
      ? "Shared: workspace can prompt"
      : "Share with the workspace";
}

/** One of the ways to share, as a group of radio buttons. */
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
  /** What stands under "Private", where that is not about the reader's own agent. */
  aboutPrivate?: string;
}) {
  return (
    <div className="choices" role="radiogroup" aria-label={name}>
      {SHARING_CHOICES.map(({ sharing, label, about }) => (
        <label key={sharing} className="choice">
          <input
            type="radio"
            name={name}
            value={sharing}
            checked={value === sharing}
            disabled={disabled}
            onChange={() => onChange(sharing)}
          />
          <span>
            <strong>{label}</strong>
            <span className="quiet">{sharing === "private" ? (aboutPrivate ?? about) : about}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Asks its owner who may open an agent, and says what letting others prompt it means before they choose that. */
export function ShareDialog({
  sharing,
  onShare,
  onClose,
}: {
  sharing: Sharing;
  onShare: (sharing: Sharing) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(sharing);
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="share"
      aria-label="Who can open this agent"
      onClose={onClose}
    >
      <form
        method="dialog"
        onSubmit={() => {
          if (chosen !== sharing) {
            onShare(chosen);
          }
        }}
      >
        <h2>Who can open this agent</h2>
        <SharingChoice name="Who can open this agent" value={chosen} onChange={setChosen} />
        <p className="quiet">The agents it started are shared the same way.</p>
        {chosen === "prompt" && sharing !== "prompt" && (
          <p className="warning" role="alert">
            {PROMPT_WARNING}
          </p>
        )}
        <div className="share-acts">
          <Button type="submit" disabled={chosen === sharing}>
            {chosen === "prompt" && sharing !== "prompt" ? "Let the workspace prompt" : "Save"}
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** What stands in place of the message box for a member who may only read. */
export function ReadOnly({ owner }: { owner: string }) {
  return (
    <p className="read-only" role="note">
      Read-only. This is {owner}’s agent, shared with the workspace to read.
    </p>
  );
}
