import { Button } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { moment } from "../clients/pi-roam/schedule-label.ts";
import { askView } from "../src/ask-view.ts";
import { AgentLink } from "./agent-link.tsx";
import { api } from "./api.ts";
import type { Approval } from "./api.ts";
import { problemOf, useNow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";

/** A press that has not been sent yet. */
type Held = { approval: Approval; allow: boolean; until: number };

export type Approvals = {
  waiting: ReadonlyArray<Approval>;
  problem: Problem | undefined;
  held: ReadonlyMap<string, Held>;
  /** Decides once the time to take it back is over. */
  press: (approval: Approval, allow: boolean) => void;
  undo: (approval: Approval) => void;
};

// agent-default (not a user rule): 2026-12-27 — how long a press can be taken back; longer for a yes, which nothing undoes.
const HOLD_MS = { yes: 10_000, no: 5000 };

// agent-default (not a user rule): 2026-12-27 — a longer text is cut in the card until it is opened.
const SHORT_BODY = 400;
const SHORT_LINES = 8;

const callOf = ({ agentId, taskId, key }: Approval) => `${agentId}/${taskId}/${key}`;

/** What waits for a decision, read again with the list of `agents`. */
export function useApprovals(agents: ReadonlyArray<AgentRow> | undefined): Approvals {
  const [waiting, setWaiting] = useState<ReadonlyArray<Approval>>([]);
  const [problem, setProblem] = useState<Problem>();
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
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
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());
  const holding = useRef(new Map<string, Held & { timer: ReturnType<typeof setTimeout> }>());
  const letGo = useCallback((call: string) => {
    clearTimeout(holding.current.get(call)?.timer);
    holding.current.delete(call);
    setHeld(new Map(holding.current));
  }, []);
  const send = useCallback(
    async (call: string) => {
      const one = holding.current.get(call);
      if (one === undefined) {
        return;
      }
      setDecided((before) => new Set([...before, call]));
      letGo(call);
      try {
        await api.decide(one.approval, one.allow);
        setProblem(undefined);
      } catch (error) {
        setProblem(problemOf(error));
        setDecided((before) => new Set([...before].filter((other) => other !== call)));
      }
    },
    [letGo],
  );
  const press = useCallback(
    (approval: Approval, allow: boolean) => {
      const call = callOf(approval);
      const ms = allow ? HOLD_MS.yes : HOLD_MS.no;
      letGo(call);
      const timer = setTimeout(() => void send(call), ms);
      holding.current.set(call, { approval, allow, until: Date.now() + ms, timer });
      setHeld(new Map(holding.current));
    },
    [letGo, send],
  );
  const undo = useCallback((approval: Approval) => letGo(callOf(approval)), [letGo]);
  useEffect(() => {
    // A page out of sight may never run again, and a press must not be lost with it.
    const sendAll = () => {
      if (document.visibilityState === "hidden") {
        for (const call of holding.current.keys()) {
          void send(call);
        }
      }
    };
    document.addEventListener("visibilitychange", sendAll);
    return () => document.removeEventListener("visibilitychange", sendAll);
  }, [send]);
  return {
    waiting: waiting.filter(
      (approval) => asking.has(approval.agentId) && !decided.has(callOf(approval)),
    ),
    problem: isAsked ? problem : undefined,
    held,
    press,
    undo,
  };
}

/** Calls that wait for a yes; with `agents`, each says who asks. */
export function ApprovalCards({
  approvals: { waiting, problem, held, press, undo },
  agents,
}: {
  approvals: Approvals;
  agents?: ReadonlyArray<AgentRow>;
}) {
  return (
    <>
      <Notice problem={problem} />
      {waiting.map((approval) => (
        <ApprovalCard
          key={callOf(approval)}
          approval={approval}
          held={held.get(callOf(approval))}
          press={press}
          undo={undo}
          asker={agents?.find((agent) => agent.id === approval.agentId)}
        />
      ))}
    </>
  );
}

/** What an agent would do, drawn as what it is, with the buttons that let it or don't. */
function ApprovalCard({
  approval,
  held,
  press,
  undo,
  asker,
}: {
  approval: Approval;
  held: Held | undefined;
  press: Approvals["press"];
  undo: Approvals["undo"];
  asker: AgentRow | undefined;
}) {
  const { title, fields, body, warning, url } = askView(
    approval.tool,
    approval.arguments,
    approval.draft,
  );
  const [isOpen, setOpen] = useState(asker === undefined);
  const isLong = (body ?? "").length > SHORT_BODY || (body ?? "").split("\n").length > SHORT_LINES;
  if (held !== undefined) {
    return (
      <section className="approval held" aria-label={title} role="status">
        <span>
          <b>{held.allow ? "Approved" : "Refused"}</b>
          {" · "}
          <span className="quiet">{title.replace(/\?$/, "")}</span>
        </span>
        <Button hierarchy="secondary" onClick={() => undo(approval)}>
          Undo <Left until={held.until} />
        </Button>
      </section>
    );
  }
  return (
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
      <div className="buttons">
        <Button onClick={() => press(approval, true)}>Approve</Button>
        <Button hierarchy="secondary" onClick={() => press(approval, false)}>
          Don’t
        </Button>
        <span className="quiet">Until {moment(approval.until, "en")}</span>
      </div>
    </section>
  );
}

/** The seconds left to take a press back. */
function Left({ until }: { until: number }) {
  const now = useNow();
  return <span className="left">{Math.max(1, Math.ceil((until - now) / 1000))}</span>;
}
