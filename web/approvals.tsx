import { Button } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { askView } from "../src/ask-view.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { ticks } from "./haptics.ts";
import { HeldPress, prefersReducedMotion, useHeightMorph, useHeld } from "./held.tsx";
import { problemOf } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { KeyHint } from "./keys.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";

export type Approvals = {
  waiting: ReadonlyArray<Approval>;
  problem: Problem | undefined;
};

// agent-default (not a user rule): 2026-12-27 — how long a press can be taken back; longer for a yes, which nothing undoes.
const HOLD_MS = { yes: 10_000, no: 5000 };
const EXIT_MS = 200;

// agent-default (not a user rule): 2026-12-27 — a longer text is cut in the card until it is opened.
const SHORT_BODY = 400;
const SHORT_LINES = 8;

const callOf = ({ agentId, taskId, key }: Approval) => `${agentId}/${taskId}/${key}`;

/** What waits for a decision, read again with the list of `agents`. */
export function useApprovals(agents: ReadonlyArray<AgentRow> | undefined): Approvals {
  const [waiting, setWaiting] = useState<ReadonlyArray<Approval>>([]);
  const [problem, setProblem] = useState<Problem>();
  const { sent } = useHeld();
  const isReading = useRef(false);
  const asking = new Set(agents?.flatMap((one) => (one.pendingApprovals > 0 ? [one.id] : [])));
  const isAsked = asking.size > 0;
  useEffect(() => {
    if (!isAsked || isReading.current) {
      return;
    }
    isReading.current = true;
    void (async () => {
      try {
        setWaiting(await api.approvals());
        setProblem(undefined);
      } catch (error) {
        setProblem(problemOf(error));
      } finally {
        isReading.current = false;
      }
    })();
  }, [agents, isAsked]);
  return {
    waiting: waiting.filter(
      (approval) => asking.has(approval.agentId) && !sent.has(callOf(approval)),
    ),
    problem: isAsked ? problem : undefined,
  };
}

type LeavingApproval = { key: string; said: string; about: string };

/** Calls that wait for a yes; with `agents`, each says who asks. */
export function ApprovalCards({
  approvals: { waiting, problem },
  agents,
}: {
  approvals: Approvals;
  agents?: ReadonlyArray<AgentRow>;
}) {
  const { presses } = useHeld();
  const [tracked, setTracked] = useState<ReadonlyArray<LeavingApproval>>([]);
  const [leaving, setLeaving] = useState<ReadonlyArray<LeavingApproval>>([]);
  const currentHeld: Array<LeavingApproval> = waiting.flatMap((approval) => {
    const key = callOf(approval);
    const held = presses.get(key);
    if (held === undefined) {
      return [];
    }
    const { title } = askView(approval.tool, approval.arguments, approval.draft);
    return [{ key, said: held.said, about: title.replace(/\?$/, "") }];
  });
  const waitingKeys = new Set(waiting.map(callOf));
  const trackedSignature = tracked.map((one) => `${one.key}:${one.said}`).join("|");
  const currentSignature = currentHeld.map((one) => `${one.key}:${one.said}`).join("|");
  if (trackedSignature !== currentSignature) {
    const gone = tracked.filter((one) => !waitingKeys.has(one.key));
    setTracked(currentHeld);
    if (gone.length > 0 && !prefersReducedMotion()) {
      setLeaving((before) => [
        ...before.filter((one) => !gone.some((next) => next.key === one.key)),
        ...gone,
      ]);
    }
  }
  useEffect(() => {
    if (leaving.length === 0) {
      return undefined;
    }
    const timer = setTimeout(() => setLeaving([]), EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <>
      <Notice problem={problem} />
      {waiting.map((approval, index) => (
        <ApprovalCard
          key={callOf(approval)}
          approval={approval}
          isFirst={index === 0}
          asker={agents?.find((agent) => agent.id === approval.agentId)}
        />
      ))}
      {leaving.map(({ key, said, about }) => (
        <div key={`leaving-${key}`} className="card-collapse" data-leaving="" aria-hidden="true">
          <div className="card-collapse-inner">
            <div className="approval held-leaving">
              <span>
                <b>{said}</b> · <span className="quiet">{about}</span>
              </span>
            </div>
          </div>
        </div>
      ))}
    </>
  );
}

/** What an agent would do, drawn as what it is, with the buttons that let it or don't. */
function ApprovalCard({
  approval,
  asker,
  isFirst,
}: {
  approval: Approval;
  asker: AgentRow | undefined;
  isFirst: boolean;
}) {
  const { title, fields, body, warning, url } = askView(
    approval.tool,
    approval.arguments,
    approval.draft,
  );
  const [isOpen, setOpen] = useState(asker === undefined);
  const isLong = (body ?? "").length > SHORT_BODY || (body ?? "").split("\n").length > SHORT_LINES;
  const key = callOf(approval);
  const { presses, problems, press, undo } = useHeld();
  const held = presses.get(key);
  const shell = useRef<HTMLDivElement>(null);
  const isHeld = held !== undefined;
  const [prevHeld, setPrevHeld] = useState(isHeld);
  const [hasSwapped, setSwapped] = useState(false);
  if (prevHeld !== isHeld) {
    setPrevHeld(isHeld);
    setSwapped(true);
  }
  useHeightMorph(shell, isHeld);
  const [change, setChange] = useState("");
  const wanted = change.trim();
  const decide = (allow: boolean) =>
    press(key, {
      said: allow ? "Approved" : wanted === "" ? "Refused" : "Sent back",
      ms: allow ? HOLD_MS.yes : HOLD_MS.no,
      send: () => api.decide(approval, allow, wanted === "" ? undefined : wanted),
    });
  const hasKeys = asker === undefined && isFirst && held === undefined && wanted === "";
  useOffered(
    hasKeys
      ? [
          { name: "approve", label: `Approve: ${title}`, run: () => decide(true) },
          { name: "refuse", label: `Don’t: ${title}`, run: () => decide(false) },
        ]
      : [],
  );
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress press={held} about={title.replace(/\?$/, "")} onUndo={() => undo(key)} />
      ) : (
        <section className="approval" aria-label={title}>
          {asker !== undefined && (
            <p className="quiet">
              <AgentLink agent={asker.id}>{asker.name}</AgentLink>
              {asker.project !== undefined && ` in ${asker.project.name}`} asks
            </p>
          )}
          <h3>{title}</h3>
          {fields.length > 0 && (
            <dl>
              {fields.map(({ name, value }) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {body !== undefined && (
            <div className="letter" data-cut={isLong && !isOpen ? "" : undefined}>
              {body}
            </div>
          )}
          {isLong && !isOpen && (
            <button type="button" className="plain" onClick={() => setOpen(true)}>
              Read all of it
            </button>
          )}
          {warning !== undefined && <p className="warning">{warning}</p>}
          {url !== undefined && (
            <a href={url} target="_blank" rel="noreferrer">
              Open the draft
            </a>
          )}
          <Notice problem={problems.get(key)} />
          <textarea
            className="to-change"
            rows={1}
            aria-label={`What to change: ${title}`}
            placeholder="Or say what to change"
            value={change}
            onChange={(event) => setChange(event.target.value)}
          />
          <div className="buttons">
            {wanted === "" ? (
              <>
                <Button ref={ticks} onClick={() => decide(true)}>
                  Approve {hasKeys && <KeyHint name="approve" />}
                </Button>
                <Button ref={ticks} hierarchy="secondary" onClick={() => decide(false)}>
                  Don’t {hasKeys && <KeyHint name="refuse" />}
                </Button>
              </>
            ) : (
              <Button ref={ticks} onClick={() => decide(false)}>
                Send back with this change
              </Button>
            )}
            <span className="quiet">Until {moment(approval.until, "en")}</span>
          </div>
        </section>
      )}
    </div>
  );
}
