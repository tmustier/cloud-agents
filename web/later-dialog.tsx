import { Button, Drawer } from "@earendil-works/elanor-react";
import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { BedtimeIcon } from "@earendil-works/elanor-icons-react/bedtime";
import { ClearDayIcon } from "@earendil-works/elanor-icons-react/clear-day";
import { DateRangeIcon } from "@earendil-works/elanor-icons-react/date-range";
import { EditCalendarIcon } from "@earendil-works/elanor-icons-react/edit-calendar";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { NotificationsIcon } from "@earendil-works/elanor-icons-react/notifications";
import { ScheduleIcon } from "@earendil-works/elanor-icons-react/schedule";
import { StopCircleIcon } from "@earendil-works/elanor-icons-react/stop-circle";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyIn } from "../clients/pi-roam/shared/agent-tree.ts";
import { useArchive, usePutOff } from "./away.ts";
import type { LaterUntil } from "./away.ts";
import type { ArchivePlan } from "./archive.ts";
import { lossOf } from "./archive.ts";
import { ticks } from "./haptics.ts";
import { useClosedByBack, useNarrow } from "./hooks.ts";
import { ChevronIcon, PinnedIcon } from "./icons.tsx";
import { fieldTime, hourWords, untilChoices } from "./later.ts";
import type { Until } from "./later.ts";
import { Sheet as BottomSheet } from "./sheet.tsx";

type Asked = {
  agent: Pick<AgentRow, "id" | "name">;
  onDone: (() => void) | undefined;
  archive?: ReadonlyArray<ArchivePlan>;
};

/** What is asked, also while its sheet still goes away. */
let asked: { what: Asked; time: number; isOpen: boolean } | undefined;
let times = 0;
const listeners = new Set<() => void>();

function set(next: typeof asked): void {
  asked = next;
  for (const listener of listeners) {
    listener();
  }
}

const show = (what: Asked) => set({ what, time: ++times, isOpen: true });
const close = () => set(asked && { ...asked, isOpen: false });
const forget = () => {
  if (asked?.isOpen === false) {
    set(undefined);
  }
};

/** Asks until when to hide `agent`; `onDone` runs once that is said. */
export function askLater(agent: Asked["agent"], onDone?: () => void): void {
  show({ agent, onDone });
}

/** Only irreversible side effects need a choice; a plain archive already has Undo. */
export function useAskArchive() {
  const archive = useArchive();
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

export function LaterDialog({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  useClosedByBack(close);
  const now = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
  );
  if (now === undefined) {
    return null;
  }
  const { what, time, isOpen } = now;
  return createPortal(
    what.archive !== undefined ? (
      <Ending key={time} plans={what.archive} isOpen={isOpen} onDone={what.onDone} />
    ) : (
      <Choices key={time} asked={what} isOpen={isOpen} agents={agents} />
    ),
    document.body,
  );
}

function Sheet({
  title,
  about,
  isOpen,
  children,
}: {
  title: string;
  about?: string | undefined;
  isOpen: boolean;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const name = about !== undefined && <p className="quiet gist">{about}</p>;
  if (narrow) {
    return (
      <Drawer.Root
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) {
            close();
          }
        }}
        onOpenChangeComplete={(next) => {
          if (!next) {
            forget();
          }
        }}
      >
        <BottomSheet title={title} about={name} className="later">
          {children}
        </BottomSheet>
      </Drawer.Root>
    );
  }
  return isOpen ? (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="later"
      aria-label={title}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div className="choices-until">
        <h2>{title}</h2>
        {name}
        {children}
      </div>
    </dialog>
  ) : null;
}

/** One thing to choose: a line of the sheet. */
function Choice({
  icon,
  label,
  time,
  kind,
  onPick,
}: {
  icon: ReactNode;
  label: string;
  time?: string;
  kind?: "stop";
  onPick: () => void;
}) {
  return (
    <button ref={ticks} type="button" className="setup-line" data-kind={kind} onClick={onPick}>
      {icon}
      <span className="gist">{label}</span>
      {time !== undefined && <time>{time}</time>}
    </button>
  );
}

function Ending({
  plans,
  isOpen,
  onDone,
}: {
  plans: ReadonlyArray<ArchivePlan>;
  isOpen: boolean;
  onDone: Asked["onDone"];
}) {
  const archive = useArchive();
  const putOff = usePutOff();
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
      : `Work is still in progress in “${first.name}”`
    : `${name} ${alone ? "has" : "have"} ${loss}`;
  const stop = alone
    ? "Stop it"
    : `Stop all ${plans.reduce((total, plan) => total + plan.below + 1, 0)}`;
  const what = ends.length === 1 ? loss.replace(/^a /, "the ") : "them";
  const choose = (work: () => void) => {
    work();
    close();
    onDone?.();
  };
  return (
    <Sheet title={title} isOpen={isOpen}>
      <div className="setup">
        <Choice
          icon={busy ? <StopCircleIcon /> : <ArchiveIcon />}
          kind="stop"
          label={
            busy
              ? `${stop}${loss ? `, end ${ends.length === 1 ? what : loss}` : ""} and archive`
              : `End ${what} and archive`
          }
          onPick={() => choose(() => archive(plans))}
        />
        {plans.length === 1 && first.canHide && (
          <Choice
            icon={<NotificationsIcon />}
            label="Hide until there’s news"
            onPick={() => choose(() => putOff(first, "news"))}
          />
        )}
      </div>
    </Sheet>
  );
}

const ICONS: Record<Until["name"], ReactNode> = {
  while: <ScheduleIcon />,
  morning: <ClearDayIcon />,
  evening: <BedtimeIcon />,
  tomorrow: <ClearDayIcon />,
  week: <DateRangeIcon />,
};

const UNPINNED = { icon: <KeepIcon />, label: "Pin for later" };

function Choices({
  asked: { agent, onDone },
  isOpen,
  agents,
}: {
  asked: Asked;
  isOpen: boolean;
  agents: ReadonlyArray<AgentRow>;
}) {
  const putOff = usePutOff();
  const [now] = useState(Date.now);
  const choices = untilChoices(now);
  const [family] = useState(() => familyIn(agents, agent.id));
  // An agent at rest has news only once its owner writes to it.
  const hasNewsToCome = family.some(
    ({ status, watches = [], schedules = [] }) =>
      status === "running" || watches.length + schedules.length > 0,
  );
  const [pin] = useState(() => {
    const isPinned = agents.find(({ id }) => id === agent.id)?.pinned === true;
    const asks = family.some(({ needsYou, unread }) => needsYou !== undefined || unread === true);
    return isPinned ? asks && { icon: <PinnedIcon />, label: "Keep it pinned" } : UNPINNED;
  });
  const pick = (until: LaterUntil) => {
    putOff(agent, until);
    close();
    onDone?.();
  };
  return (
    <Sheet title="Later" about={agent.name} isOpen={isOpen}>
      <div className="setup" role="group" aria-label="Until a set time">
        {choices.map(({ name, label, at }) => (
          <Choice
            key={name}
            icon={ICONS[name]}
            label={label}
            time={hourWords(at, now)}
            onPick={() => pick(at)}
          />
        ))}
        <OwnTime now={now} first={choices.at(-1)?.at ?? now + 24 * 3_600_000} onPick={pick} />
      </div>
      {(hasNewsToCome || pin) && (
        <div className="setup">
          {hasNewsToCome && (
            <Choice
              icon={<NotificationsIcon />}
              label="When there’s news"
              onPick={() => pick("news")}
            />
          )}
          {pin && <Choice {...pin} onPick={() => pick("pin")} />}
        </div>
      )}
    </Sheet>
  );
}

function focusWithPicker(field: HTMLInputElement): void {
  field.focus();
  try {
    field.showPicker();
  } catch (error) {
    // Browsers refuse a press they don't count as a person's, such as one a script or an extension makes.
    if (!(error instanceof DOMException && error.name === "NotAllowedError")) {
      throw error;
    }
  }
}

/** A line that turns into a field for a time of one's own, with the device's picker open. */
function OwnTime({
  now,
  first,
  onPick,
}: {
  now: number;
  first: number;
  onPick: (at: number) => void;
}) {
  const [own, setOwn] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  if (own === undefined) {
    return (
      <button
        type="button"
        className="setup-line"
        onClick={() => {
          flushSync(() => setOwn(fieldTime(first)));
          if (field.current !== null) {
            focusWithPicker(field.current);
          }
        }}
      >
        <EditCalendarIcon />
        <span className="gist">Pick a time</span>
        <ChevronIcon />
      </button>
    );
  }
  const at = new Date(own).getTime();
  return (
    <form
      className="setup-line"
      onSubmit={(event) => {
        event.preventDefault();
        onPick(at);
      }}
    >
      <EditCalendarIcon />
      <input
        ref={field}
        type="datetime-local"
        aria-label="Until"
        min={fieldTime(now)}
        value={own}
        onChange={(event) => setOwn(event.target.value)}
      />
      <Button type="submit" disabled={!(at > now)}>
        Set
      </Button>
    </form>
  );
}
