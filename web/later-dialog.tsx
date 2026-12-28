import { Button } from "@earendil-works/elanor-react";
import { useCallback, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { useArchive, usePutOff } from "./away.ts";
import type { ArchivePlan } from "./archive.ts";
import { lossOf } from "./archive.ts";
import { ChevronIcon } from "./icons.tsx";
import { dueWords, fieldTime, untilChoices } from "./later.ts";

type Asked = {
  agent: Pick<AgentRow, "id" | "name">;
  onDone: (() => void) | undefined;
  archive?: ReadonlyArray<ArchivePlan>;
};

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

/** Only irreversible side effects need a choice; a plain archive already has Undo. */
export function useAskArchive(refresh: () => Promise<void>) {
  const archive = useArchive(refresh);
  return useCallback(
    (plans: ReadonlyArray<ArchivePlan>, onDone?: () => void) => {
      const [agent] = plans;
      if (agent === undefined) {
        return;
      }
      if (plans.some(({ busy, ends }) => busy || ends.length > 0)) {
        show({ agent, onDone, archive: plans });
      } else {
        archive(plans);
        onDone?.();
      }
    },
    [archive],
  );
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
    : createPortal(
        open.archive !== undefined ? (
          <Ending key={open.agent.id} plans={open.archive} onDone={open.onDone} refresh={refresh} />
        ) : (
          <Choices key={open.agent.id} asked={open} refresh={refresh} />
        ),
        document.body,
      );
}

function Sheet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="later"
      aria-label={title}
      onClose={() => show(undefined)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          show(undefined);
        }
      }}
    >
      <div className="choices-until">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

function Ending({
  plans,
  onDone,
  refresh,
}: {
  plans: ReadonlyArray<ArchivePlan>;
  onDone: Asked["onDone"];
  refresh: () => Promise<void>;
}) {
  const archive = useArchive(refresh);
  const putOff = usePutOff(refresh);
  const [first] = plans;
  if (first === undefined) {
    return null;
  }
  const alone = plans.length === 1 && first.below === 0;
  const name =
    plans.length > 1
      ? `${plans.length} families`
      : alone
        ? `“${first.name}”`
        : `“${first.name}” and ${first.below} more`;
  const ends = plans.flatMap((plan) => plan.ends);
  const loss = lossOf(ends);
  const busy = plans.some((plan) => plan.busy);
  const title = busy
    ? alone
      ? `${name} is still working`
      : `Work is still going on in “${first.name}”`
    : `${name} ${alone ? "has" : "have"} ${loss}`;
  const stop = alone
    ? "Stop it"
    : `Stop all ${plans.reduce((total, plan) => total + plan.below + 1, 0)}`;
  const what = ends.length === 1 ? loss.replace(/^a /, "the ") : loss;
  const choose = (work: () => void) => {
    work();
    show(undefined);
    onDone?.();
  };
  return (
    <Sheet title={title}>
      <button type="button" onClick={() => choose(() => archive(plans))}>
        {busy ? `${stop}${loss ? `, end ${what}` : ""} and archive` : `End ${what} and archive`}
      </button>
      {plans.length === 1 && first.canHide ? (
        <button type="button" onClick={() => choose(() => putOff(first, undefined))}>
          {busy ? "Let it work, hide it until it has news" : "Keep it, hide until it has news"}
        </button>
      ) : (
        <button type="button" onClick={() => show(undefined)}>
          Cancel
        </button>
      )}
    </Sheet>
  );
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
    <Sheet title={`Hide “${agent.name}” until…`}>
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
    </Sheet>
  );
}
