import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { canArchive } from "../clients/pi-roam/agent-tree.ts";
import { rowsOf, withoutEnvelope, withSteps } from "../clients/pi-roam/chat-model.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { api } from "./api.ts";
import { changedCount, Changes, useChanges } from "./changes.tsx";
import { ChatRow, Said } from "./chat-rows.tsx";
import { back, go, useAction, useTimeline } from "./hooks.ts";
import { BackIcon, MoreIcon } from "./icons.tsx";
import { MessageBox } from "./message-box.tsx";
import { Notice } from "./notice.tsx";

// agent-default (not a user rule): 2026-12-22 — this close to the end, new text keeps it in view.
const AT_END = 60;

export function Chat({
  id,
  agents,
  showChanges,
  refresh,
}: {
  id: string;
  agents: ReadonlyArray<AgentRow>;
  showChanges: boolean;
  refresh: () => Promise<void>;
}) {
  const agent = agents.find((one) => one.id === id);
  const { live, known, problem, earlier } = useTimeline(id);
  const action = useAction();
  const busy = live?.busy ?? agent?.status === "running";
  const names = useMemo(() => new Map(agents.map((one) => [one.id, one.name])), [agents]);
  const rows = useMemo(
    () =>
      known === undefined || live === undefined
        ? []
        : withSteps(rowsOf(known.entries, live, names)),
    [known, live, names],
  );
  const changes = useChanges(id, String(busy));
  const count = changedCount(changes.changes);

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const toEnd = useCallback(() => {
    const element = scroller.current;
    if (element !== null && atEnd.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, []);
  useLayoutEffect(toEnd, [toEnd, rows]);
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

  const answered = known?.entries.findLast((entry) => entry.model !== undefined)?.model;
  const archived = agent?.archivedAt !== undefined;
  const parent = agents.find((one) => one.id === agent?.parentId);
  const lastKind = rows.at(-1)?.kind;
  return (
    <div className="agent" data-changes={showChanges ? "" : undefined}>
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
            {parent !== undefined && (
              <a href={`/a/${parent.id}`} className="quiet">
                {parent.name}
              </a>
            )}
            <h1>{agent?.name ?? "Agent"}</h1>
          </div>
          {count > 0 && (
            <button type="button" className="plain" onClick={() => go(`/a/${id}/changes`)}>
              {count === 1 ? "1 file" : `${count} files`}
            </button>
          )}
          <Menu
            items={[
              ...(busy ? [{ label: "Stop it and its agents", run: () => api.stopTree(id) }] : []),
              ...(archived ? [{ label: "Restore", run: () => api.restore(id) }] : []),
              ...(!archived && !busy && canArchive(agents, id)
                ? [{ label: "Archive", run: () => api.archive(id) }]
                : []),
            ]}
            act={act}
          />
        </header>
        <div
          ref={scroller}
          className="scroll"
          onScroll={(event) => {
            const element = event.currentTarget;
            atEnd.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END;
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
            {rows.map((row, index) => (
              <ChatRow
                key={row.key}
                row={row}
                reader={agent?.owner}
                going={busy && index === rows.length - 1}
                whole={whole}
              />
            ))}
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
          </div>
        </div>
        <Notice problem={problem} />
        <MessageBox
          key={id}
          draft={id}
          placeholder="Message this agent"
          send={async (text, key) => {
            atEnd.current = true;
            await api.send(id, text, busy, key);
          }}
          onStop={busy ? stop : undefined}
          footer={
            <>
              <span>{modelName(answered ?? agent?.model ?? "")}</span>
              {agent !== undefined && agent.usageCost >= 0.005 && (
                <span>${agent.usageCost.toFixed(2)}</span>
              )}
            </>
          }
        />
      </section>
      {showChanges && <Changes id={id} read={changes} />}
    </div>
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
