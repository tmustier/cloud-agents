import { ArrowDownwardIcon } from "@earendil-works/elanor-icons-react/arrow-downward";
import { Button, IconButton, Input } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { canArchive } from "../clients/pi-roam/agent-tree.ts";
import { rowsOf, withoutEnvelope, withTurns } from "../clients/pi-roam/chat-model.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { Changes, useChanges } from "./changes.tsx";
import { AgentsContext, ChatRow, Said } from "./chat-rows.tsx";
import { lineWords } from "./line-comment.ts";
import type { LineComment } from "./line-comment.ts";
import { Desktop } from "./desktop.tsx";
import { back, go, useAction, useEndSeen, useSeen, useTarget, useTimeline } from "./hooks.ts";
import { BackIcon, DesktopIcon, MoreIcon } from "./icons.tsx";
import type { MessageChip } from "./draft.ts";
import { Figures } from "./figures.tsx";
import { useOffered } from "./offered.ts";
import { AgentUsageDialog } from "./agent-usage.tsx";
import { MessageBox } from "./message-box.tsx";
import { ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { repliesAt, settledEntry } from "./settled.ts";
import { NextSteps } from "./next-steps.tsx";
import { Notice } from "./notice.tsx";
import { Portal } from "./portal.tsx";
import { PictureViewer } from "./pictures.tsx";
import { WatchChips } from "./watch-chips.tsx";

// agent-default (not a user rule): 2026-12-22 — this close to the end, new text keeps it in view.
const AT_END = 60;

export function Chat({
  id,
  agents,
  approvals,
  models,
  showChanges,
  showDesktop,
  portal,
  refresh,
}: {
  id: string;
  agents: ReadonlyArray<AgentRow>;
  approvals: Approvals;
  models: Models | undefined;
  showChanges: boolean;
  showDesktop: boolean;
  portal: number | undefined;
  refresh: () => Promise<void>;
}) {
  const agent = agents.find((one) => one.id === id);
  const { live, known, problem, earlier, fresh } = useTimeline(id);
  const action = useAction();
  const busy = live?.busy ?? agent?.status === "running";
  const names = useMemo(() => new Map(agents.map((one) => [one.id, one.name])), [agents]);
  const [away, setAway] = useState(false);
  const [isOpen, setOpen] = useState(busy);
  if (isOpen !== busy && (busy || !away)) {
    setOpen(busy);
  }
  const rows = useMemo(
    () =>
      known === undefined || live === undefined
        ? []
        : withTurns(rowsOf(known.entries, live, names), isOpen),
    [known, live, names, isOpen],
  );
  const changes = useChanges(id, String(busy));

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const target = useTarget();
  const reached = useRef<string>(undefined);
  const atEnd = useRef(target === undefined);
  const end = useRef<HTMLDivElement>(null);
  const newest = settledEntry(known, live, !fresh);
  const [arrived, setArrived] = useState<string>();
  const isJumping = target !== undefined && target !== arrived;
  const read = useEndSeen(end, isJumping ? undefined : newest) ? newest : undefined;
  useSeen(id, read, agent?.unread === true, refresh);
  const composer = useRef<ComposerActions<MessageChip>>(null);
  const [renaming, setRenaming] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [picked, setPicked] = useState<Choice>();
  const toEnd = useCallback(() => {
    const element = scroller.current;
    if (element !== null && atEnd.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, []);
  useLayoutEffect(toEnd, [toEnd, rows]);
  const { run } = action;
  useEffect(() => {
    if (target === undefined || target === reached.current) {
      reached.current = target;
      return;
    }
    if (known === undefined || live === undefined) {
      return;
    }
    atEnd.current = false;
    const { earlier: through } = known;
    const element = document.querySelector(`#m${CSS.escape(target)}`);
    if (element === null && through !== undefined && through >= Number.parseInt(target)) {
      void run(() => earlier(through));
      return;
    }
    reached.current = target;
    requestAnimationFrame(() => setArrived(target));
    if (element === null) {
      atEnd.current = true;
      toEnd();
    } else {
      element.scrollIntoView({ block: "center" });
    }
  }, [target, known, live, earlier, run, toEnd]);
  useEffect(() => {
    const resized = new ResizeObserver(toEnd);
    for (const element of [scroller.current, content.current]) {
      if (element !== null) {
        resized.observe(element);
      }
    }
    return () => resized.disconnect();
  }, [toEnd]);

  const whole = useCallback(
    (entries: ReadonlyArray<number>) => Promise.all(entries.map((entry) => api.entry(id, entry))),
    [id],
  );
  const loadEarlier = (through: number) => {
    const element = scroller.current;
    const fromEnd = element === null ? 0 : element.scrollHeight - element.scrollTop;
    void action.run(async () => {
      await earlier(through);
      requestAnimationFrame(() => {
        if (element !== null) {
          element.scrollTop = element.scrollHeight - fromEnd;
        }
      });
    });
  };
  const act = (work: () => Promise<void>) =>
    void action.run(async () => {
      await work();
      await refresh();
    });

  const stop = async () => {
    const waiting = live?.queued.map((message) => message.text) ?? [];
    await api.abort(id);
    return waiting.filter((text) => withoutEnvelope(text) === text).join("\n\n");
  };

  const usual = models?.default;
  const model = live?.model ?? agent?.model ?? usual?.model ?? "";
  const thinking = live?.thinking ?? usual?.thinking ?? "";
  const choice = picked ?? { model, thinking };
  const configure = (next: Choice) => {
    setPicked(next);
    void action.run(async () => {
      try {
        await api.settings(id, next);
      } finally {
        setPicked(undefined);
      }
    });
  };
  // A summary starts the context over; its size is known with the next answer.
  const measured = known?.entries.findLast(
    (entry) => entry.context !== undefined || entry.role === "summary" || entry.role === "reset",
  );
  const quote = useCallback((text: string) => {
    const chip = {
      kind: "quote" as const,
      id: `quote:${crypto.randomUUID()}`,
      label: text
        .replaceAll(/[\s#*`>|]+/g, " ")
        .trim()
        .slice(0, 80),
      text,
    };
    composer.current?.insert(chip, { space: true });
    composer.current?.focus();
  }, []);

  const comment = useCallback((path: string, { row, text, isStale }: LineComment) => {
    const line = row.kind === "remove" ? row.old : row.new;
    composer.current?.insert(
      {
        kind: "comment",
        id: `comment:${crypto.randomUUID()}`,
        label: `${path.split("/").at(-1)}:${line} ${text}`.slice(0, 80),
        on: lineWords(path, { row, isStale }),
        code: row.text,
        text,
      },
      { space: true },
    );
  }, []);

  const files = useCallback(() => api.files(id), [id]);
  const archived = agent?.archivedAt !== undefined;
  const items = [
    { name: "rename", label: "Rename", run: async () => setRenaming(true) },
    agent?.pinned === true
      ? { name: "unpin", label: "Unpin", run: () => api.pin(id, false) }
      : { name: "pin", label: "Pin", run: () => api.pin(id, true) },
    {
      name: "unread",
      label: "Mark as unread",
      run: async () => {
        await api.seen(id, 0);
        go("/");
      },
    },
    { name: "usage", label: "Tokens and cost", run: async () => setShowUsage(true) },
    ...(busy
      ? [{ name: "stop", label: "Stop it and its agents", run: () => api.stopTree(id) }]
      : [{ name: "compact", label: "Compact the conversation", run: () => api.compact(id) }]),
    ...(archived ? [{ name: "restore", label: "Restore", run: () => api.restore(id) }] : []),
    ...(!archived && !busy && canArchive(agents, id)
      ? [{ name: "archive", label: "Archive", run: () => api.archive(id) }]
      : []),
  ];
  const commands = items.map((item) => ({ ...item, run: () => act(item.run) }));
  const asked = {
    ...approvals,
    waiting: approvals.waiting.filter((approval) => approval.agentId === id),
  };
  const hasDesktop =
    agent !== undefined && !archived && agent.target?.startsWith("runner:") !== true;
  useOffered([
    ...commands,
    { name: "changes", label: "Show changed files", run: () => go(`/a/${id}/changes`) },
    ...(hasDesktop
      ? [{ name: "desktop", label: "Show its desktop", run: () => go(`/a/${id}/desktop`) }]
      : []),
  ]);
  const parent = agents.find((one) => one.id === agent?.parentId);
  const newestRow = rows.findLastIndex((row) => row.kind !== "made");
  const lastKind = rows[newestRow]?.kind;
  return (
    <div
      className="agent"
      data-beside={showChanges || showDesktop || portal !== undefined ? "" : undefined}
    >
      <section className="chat" aria-label={agent?.name ?? "Agent"}>
        <header className="bar">
          <button
            type="button"
            className="icon only-narrow"
            aria-label="All agents"
            onClick={() => back("/")}
          >
            <BackIcon />
          </button>
          <div className="title">
            {parent !== undefined && <AgentLink agent={parent.id}>{parent.name}</AgentLink>}
            <h1>{agent?.name ?? "Agent"}</h1>
          </div>
          {hasDesktop && (
            <button
              type="button"
              className="icon"
              aria-label="Desktop"
              title="Desktop"
              onClick={() => go(`/a/${id}/desktop`)}
            >
              <DesktopIcon />
            </button>
          )}
          <Menu items={items} act={act} />
        </header>
        <div
          ref={scroller}
          className="scroll"
          onScroll={(event) => {
            const element = event.currentTarget;
            atEnd.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END;
            setAway(!atEnd.current);
          }}
        >
          <div ref={content} className="rows">
            {known?.earlier !== undefined && (
              <button
                type="button"
                className="plain"
                disabled={action.pending}
                onClick={() => known.earlier !== undefined && loadEarlier(known.earlier)}
              >
                Show earlier messages
              </button>
            )}
            {live === undefined && problem === undefined && <p className="quiet">Loading…</p>}
            <AgentsContext value={agents}>
              {rows.map((row, index) => (
                <ChatRow
                  key={row.key}
                  row={row}
                  agent={id}
                  reader={agent?.owner}
                  onQuote={quote}
                  going={busy && index === newestRow}
                  whole={whole}
                  target={target}
                />
              ))}
            </AgentsContext>
            <ApprovalCards approvals={asked} />
            {live?.queued.map((message) => (
              <Said
                key={`queued-${message.id}`}
                text={withoutEnvelope(message.text)}
                note={message.steer ? "Sending to the running agent" : "Queued"}
              />
            ))}
            {busy && lastKind !== "steps" && (
              <p className="quiet">
                <span className="working" aria-hidden="true" />{" "}
                {live?.compacting === true ? "Making room in its memory…" : "Working…"}
              </p>
            )}
            {live?.retry !== undefined && (
              <p className="failed">The model failed, trying again: {live.retry.error}</p>
            )}
            {!busy &&
              lastKind !== "error" &&
              live?.failure !== undefined &&
              live.failure.reason !== "aborted" && (
                <p className="failed">
                  The run ended: {live.failure.detail ?? live.failure.reason}
                </p>
              )}
            <Notice problem={action.problem} />
            <div ref={end} className="end" />
          </div>
        </div>
        <Notice problem={problem} />
        <div className="dock">
          {away && (
            <IconButton
              className="to-end"
              hierarchy="secondary"
              aria-label="Scroll to the end"
              onClick={() => {
                atEnd.current = true;
                toEnd();
              }}
            >
              <ArrowDownwardIcon />
            </IconButton>
          )}
          <WatchChips
            watches={agent?.watches ?? []}
            schedules={agent?.schedules ?? []}
            portals={agent?.portals ?? []}
            disabled={action.pending}
            onStop={(url) => act(() => api.unwatch(id, url))}
            onOpen={(port) => go(`/a/${id}/portal/${port}`)}
            onClose={(port) => act(() => api.closePortal(id, port))}
            onEnd={(schedule) => act(() => api.unschedule(id, schedule))}
          />
          <NextSteps
            changes={changes.changes}
            replies={repliesAt(read, agent)}
            about={newest}
            busy={busy || live === undefined}
            shipping={agent?.watches?.some((url) => url.includes("/pull/")) === true}
            onEdit={(text) => {
              composer.current?.insert(text, { space: true });
              composer.current?.focus();
            }}
            onChanges={() => go(showChanges ? `/a/${id}` : `/a/${id}/changes`)}
            send={async (text, key) => {
              atEnd.current = true;
              await api.send(id, { text, files: [], steer: false, id: key });
            }}
          />
          <MessageBox
            key={id}
            draft={id}
            placeholder="Message this agent"
            files={files}
            commands={commands}
            actionsRef={composer}
            send={async ({ text, files, key }) => {
              atEnd.current = true;
              await api.send(id, { text, files, steer: busy, id: key });
            }}
            onStop={busy ? stop : undefined}
            footer={
              models !== undefined &&
              live !== undefined && (
                <>
                  <ModelPicker models={models.models} value={choice} onChange={configure} />
                  <Figures
                    context={measured?.context}
                    cached={measured?.cached}
                    size={models.models.find((one) => one.id === choice.model)?.contextWindow}
                    spent={agent?.usageCost ?? 0}
                    onUsage={() => setShowUsage(true)}
                  />
                </>
              )
            }
          />
        </div>
        {showUsage && (
          <AgentUsageDialog id={id} agents={agents} onClose={() => setShowUsage(false)} />
        )}
        {renaming && agent !== undefined && (
          <Rename
            name={agent.name}
            onClose={() => setRenaming(false)}
            onRename={(name) => act(() => api.rename(id, name))}
          />
        )}
      </section>
      <PictureViewer />
      {showChanges && <Changes id={id} read={changes} onComment={comment} />}
      {showDesktop && <Desktop key={id} id={id} />}
      {portal !== undefined && agent !== undefined && (
        <Portal
          key={`${id}-${portal}`}
          id={id}
          port={portal}
          title={agent.portals?.find(({ port }) => port === portal)?.title}
        />
      )}
    </div>
  );
}

function Rename({
  name,
  onRename,
  onClose,
}: {
  name: string;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  return (
    <dialog ref={(element) => element?.showModal()} aria-label="Rename" onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(event) => {
          const next = new FormData(event.currentTarget).get("name");
          if (typeof next === "string" && next.trim() !== "" && next.trim() !== name) {
            onRename(next.trim());
          }
        }}
      >
        <Input name="name" aria-label="Name" defaultValue={name} autoFocus />
        <Button type="submit">Rename</Button>
      </form>
    </dialog>
  );
}

function Menu({
  items,
  act,
}: {
  items: Array<{ label: string; run: () => Promise<void> }>;
  act: (work: () => Promise<void>) => void;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <>
      <button type="button" className="icon" aria-label="More" popoverTarget="more">
        <MoreIcon />
      </button>
      <div id="more" popover="auto" className="menu">
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            popoverTarget="more"
            popoverTargetAction="hide"
            onClick={() => act(item.run)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
