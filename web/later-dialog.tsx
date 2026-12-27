import { Button } from "@earendil-works/elanor-react";
import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { usePutOff } from "./away.ts";
import { ChevronIcon } from "./icons.tsx";
import { dueWords, fieldTime, untilChoices } from "./later.ts";

type Asked = { agent: Pick<AgentRow, "id" | "name">; onDone: (() => void) | undefined };

let asked: Asked | undefined;
const listeners = new Set<() => void>();

function show(next: Asked | undefined): void {
  asked = next;
  for (const listener of listeners) {
    listener();
  }
}

/** Asks until when to hide `agent`; `onDone` runs once that is said. */
export function askLater(agent: Asked["agent"], onDone?: () => void): void {
  show({ agent, onDone });
}

export function LaterDialog({ refresh }: { refresh: () => Promise<void> }) {
  const open = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
  );
  return open === undefined
    ? null
    : createPortal(<Choices key={open.agent.id} asked={open} refresh={refresh} />, document.body);
}

function Choices({
  asked: { agent, onDone },
  refresh,
}: {
  asked: Asked;
  refresh: () => Promise<void>;
}) {
  const putOff = usePutOff(refresh);
  const [now] = useState(Date.now);
  const choices = untilChoices(now);
  const [own, setOwn] = useState<string>();
  const ownAt = own === undefined ? Number.NaN : new Date(own).getTime();
  const pick = (until: number | undefined) => {
    putOff(agent, until);
    show(undefined);
    onDone?.();
  };
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="later"
      aria-label={`Hide “${agent.name}” until…`}
      onClose={() => show(undefined)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          show(undefined);
        }
      }}
    >
      <div className="choices-until">
        <h2>Hide “{agent.name}” until…</h2>
        {choices.map(({ label, at }) => (
          <button key={label} type="button" onClick={() => pick(at)}>
            {label} <span className="quiet">{dueWords(at, now)}</span>
          </button>
        ))}
        {own === undefined ? (
          <button
            type="button"
            onClick={() => setOwn(fieldTime(choices.at(-1)?.at ?? now + 24 * 3_600_000))}
          >
            Pick a time <ChevronIcon />
          </button>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              pick(ownAt);
            }}
          >
            <input
              type="datetime-local"
              aria-label="Hide it until"
              min={fieldTime(now)}
              value={own}
              onChange={(event) => setOwn(event.target.value)}
              autoFocus
            />
            <Button type="submit" disabled={!(ownAt > now)}>
              Hide
            </Button>
          </form>
        )}
        <button type="button" onClick={() => pick(undefined)}>
          It has something new
        </button>
        <p className="quiet">If it asks you something new, it comes back sooner.</p>
      </div>
    </dialog>
  );
}
