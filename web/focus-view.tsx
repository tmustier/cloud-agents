import { Button } from "@earendil-works/elanor-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { rowsOf, withTurns } from "../clients/pi-roam/chat-model.ts";
import type { Made } from "../clients/pi-roam/chat-model.ts";
import { clockOf } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isLivePage } from "../src/live-page.ts";
import { AgentsContext } from "./agent-mentions.tsx";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { ApprovalCard } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { archivePlan } from "./archive.ts";
import { usePutOff } from "./away.ts";
import { HandBackAnswer, MadeRow } from "./chat-rows.tsx";
import { Cloud, Loading } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { fly, spotOf, useFlight } from "./flight.ts";
import type { Item } from "./focus.ts";
import { ticks } from "./haptics.ts";
import { prefersReducedMotion, useHeld } from "./held.tsx";
import { go, problemOf, useAction, useNow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { fetchAhead, kept } from "./kept.ts";
import { dueWords, nextMorning } from "./later.ts";
import { askLater, useAskArchive } from "./later-dialog.tsx";
import { PlainMenuButton } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { OffersContext, useOffered } from "./offered.ts";
import { Questions } from "./questions.tsx";
import { lastSent } from "./shown.ts";
import { nextDue } from "./scheduled.ts";
import { followSwipes } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-29 — how long the cloud is glad that something was settled.
const GLAD_MS = 900;
// agent-default (not a user rule): 2026-12-29 — how many things are counted with a dot each.
const MOST_DOTS = 8;
// agent-default (not a user rule): 2026-12-29 — how many agents at work drift by.
const MOST_DRIFTING = 3;
// agent-default (not a user rule): 2026-12-29 — how far a card goes to the left before it is put off, and how much further its speed carries it.
const FAR = 110;
const CARRY_MS = 200;

type Refresh = () => Promise<void>;

/** All that its owner has to look at, one card at a time, and a clear sky once there is nothing left. */
export function FocusView({
  items,
  agents,
  working,
  approvals,
  problem,
  isShown,
  isReady,
  dismiss,
  refresh,
  onMenu,
}: {
  items: ReadonlyArray<Item>;
  agents: ReadonlyArray<AgentRow>;
  /** The names of the threads at work. */
  working: ReadonlyArray<string>;
  approvals: Approvals;
  /** Why what it shows may be old. */
  problem: Problem | undefined;
  /** Whether nothing lies over it. */
  isShown: boolean;
  /** Whether the agents were read. */
  isReady: boolean;
  /** Takes a card away until its agent says something new; without `isGone` it is back. */
  dismiss: (key: string, isGone?: boolean) => void;
  refresh: Refresh;
  onMenu: () => void;
}) {
  const now = useNow();
  const [chosen, setChosen] = useState<string>();
  const [left, setLeft] = useState<string>();
  // A card taken back is the one to see, not the one that came after it.
  const item =
    items.find(({ key }) => key === left) ?? items.find(({ key }) => key === chosen) ?? items[0];
  if (item?.key !== chosen) {
    setLeft(item?.key === left ? undefined : chosen);
    setChosen(item?.key);
  }
  const [last, setLast] = useState({ count: items.length, settled: 0 });
  if (last.count !== items.length) {
    setLast({
      count: items.length,
      settled: last.settled + Number(items.length < last.count),
    });
  }
  const isGlad = useGlad(last.settled);
  const isClear = item === undefined;
  const hero = useRef<HTMLDivElement>(null);
  useFlight(hero, isShown);
  useMoves(hero, item?.key);
  const mood: Mood = isGlad ? "glad" : !isClear ? "open" : working.length > 0 ? "glad" : "asleep";
  const next = nextDue(agents, now);
  const words = [
    working.length > 0 ? `${working.length} working` : "No agent is working",
    ...(next === undefined ? [] : [`next at ${dueWords(next, now)}`]),
  ];
  return (
    <section className="chat focus" aria-label="Focus" data-clear={isClear ? "" : undefined}>
      <header className="bar">
        <PlainMenuButton onPress={onMenu} />
        <h1>Focus</h1>
        {items.length > 0 && (
          <span className="to-go" role="status" aria-label={`${items.length} to look at`}>
            {items.length > MOST_DOTS
              ? items.length
              : items.map(({ key }) => (
                  <i key={key} data-now={key === item?.key ? "" : undefined} />
                ))}
          </span>
        )}
      </header>
      <div className="sky" aria-hidden="true">
        {working.slice(0, MOST_DRIFTING).map((name) => (
          <span key={name}>
            <Cloud mood="open" />
            <span>{name}</span>
          </span>
        ))}
      </div>
      <div className="deck">
        <Notice problem={problem ?? approvals.problem} />
        {isReady ? (
          <div ref={hero} className="hero" data-mood={mood} aria-hidden="true">
            <div key={last.settled} data-hop={last.settled > 0 ? "" : undefined}>
              <Cloud mood={mood} />
            </div>
          </div>
        ) : (
          <Loading />
        )}
        {item !== undefined ? (
          <OffersContext value={isShown}>
            <AgentsContext value={agents}>
              <Card
                key={item.key}
                item={item}
                agents={agents}
                dismiss={dismiss}
                refresh={refresh}
                hero={hero}
              />
            </AgentsContext>
          </OffersContext>
        ) : (
          isReady && (
            <div className="all-clear">
              <h2>All clear</h2>
              <p className="quiet">{words.join(" · ")}</p>
              <Button hierarchy="secondary" className="only-narrow" onClick={() => go("/")}>
                See threads
              </Button>
            </div>
          )
        )}
      </div>
    </section>
  );
}

/** Whether something was settled just now. */
function useGlad(settled: number): boolean {
  const [over, setOver] = useState(settled);
  useEffect(() => {
    if (over === settled) {
      return undefined;
    }
    const timer = setTimeout(() => setOver(settled), GLAD_MS);
    return () => clearTimeout(timer);
  }, [over, settled]);
  return over !== settled;
}

/** Lets an element go smoothly to where another card puts it. */
function useMoves(ref: RefObject<HTMLElement | null>, key: string | undefined): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return undefined;
    }
    const from = spotBefore.get(element);
    spotBefore.delete(element);
    if (from !== undefined) {
      fly(element, from);
    }
    return () => {
      spotBefore.set(element, spotOf(element));
    };
  }, [ref, key]);
}
const spotBefore = new WeakMap<HTMLElement, ReturnType<typeof spotOf>>();

/** Lets a card that is gone leave the way it went: up when it was settled, to the left when it was put off. */
function useLeaving(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const card = ref.current;
    const deck = card?.parentElement;
    if (card === null || deck === null || deck === undefined) {
      return undefined;
    }
    return () => {
      deck.style.removeProperty("--off");
      if (prefersReducedMotion() || card.closest(".place")?.hasAttribute("data-under") !== false) {
        return;
      }
      const isPutOff = card.style.translate !== "";
      const { offsetLeft: x, offsetTop: y, offsetWidth: width } = card;
      const ghost = document.createElement("article");
      ghost.className = card.className;
      ghost.append(...[...card.childNodes].map((child) => child.cloneNode(true)));
      ghost.inert = true;
      ghost.ariaHidden = "true";
      ghost.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${width}px;margin:0;z-index:2`;
      deck.append(ghost);
      const going = ghost.animate(
        [
          { translate: card.style.translate || "0 0", rotate: card.style.rotate || "0deg" },
          isPutOff
            ? { translate: "-120% 0", rotate: "-6deg", opacity: 0.4 }
            : { translate: "0 -70px", scale: 0.96, opacity: 0 },
        ],
        { duration: 260, easing: "cubic-bezier(0.33, 1, 0.68, 1)", fill: "forwards" },
      );
      const over = () => ghost.remove();
      going.addEventListener("finish", over);
      going.addEventListener("cancel", over);
    };
  }, [ref]);
}

const NOT_FROM = "input, textarea, pre, table, .slippy, .strip, .views, .live-page, .code";

/** Swipes a card to the left. */
function usePutOffSwipe(ref: RefObject<HTMLElement | null>, onPutOff: () => void): void {
  const latest = useRef(onPutOff);
  useEffect(() => {
    latest.current = onPutOff;
  }, [onPutOff]);
  useEffect(() => {
    const card = ref.current;
    if (card === null) {
      return undefined;
    }
    const rest = () => {
      card.style.removeProperty("translate");
      card.style.removeProperty("rotate");
      card.parentElement?.style.removeProperty("--off");
    };
    return followSwipes<HTMLElement>(card, {
      start: (target) => (target.closest(NOT_FROM) === null ? card : undefined),
      goes: (_, by) => by < 0,
      move: (_, by) => {
        const off = Math.min(by, 0);
        card.style.transition = "none";
        card.style.translate = `${off}px 0`;
        card.style.rotate = `${off / 60}deg`;
        card.parentElement?.style.setProperty("--off", String(Math.min(1, -off / FAR)));
      },
      end: (_, by, speed) => {
        card.style.removeProperty("transition");
        if (by + speed * CARRY_MS < -FAR) {
          latest.current();
          // Without a press to take back, nothing would take the card away.
          setTimeout(rest, CARRY_MS);
        } else {
          rest();
        }
      },
    });
  }, [ref]);
}

function Card({
  item,
  agents,
  dismiss,
  refresh,
  hero,
}: {
  item: Item;
  agents: ReadonlyArray<AgentRow>;
  dismiss: (key: string, isGone?: boolean) => void;
  refresh: Refresh;
  hero: RefObject<HTMLElement | null>;
}) {
  const { agent, head } = item;
  const card = useRef<HTMLElement>(null);
  const putOff = usePutOff(refresh);
  const archive = useAskArchive(refresh);
  useLeaving(card);
  usePutOffSwipe(card, () => putOff(head, nextMorning(Date.now())));
  useHeroOn(card, hero);
  const open = () => go(`/a/${agent.id}`);
  const later = () => askLater(head);
  const canArchive = item.kind === "result" || item.kind === "said";
  const putAway = () => archive([archivePlan(agents, head)]);
  useOffered([
    { name: "later", label: `Hide ${head.name} until later`, run: later },
    ...(canArchive ? [{ name: "archive", label: `Archive ${head.name}`, run: putAway }] : []),
    { name: "reply", label: `Open ${agent.name}`, run: open },
  ]);
  return (
    <>
      <span className="put-off" aria-hidden="true">
        Tomorrow
      </span>
      <article ref={card} className="focus-card" aria-label={agent.name}>
        <p className="who">
          <b>{agent.name}</b>
          {agent.id !== head.id && <span>for {head.name}</span>}
          <time>{ago(agent.needsAt ?? agent.updatedAt)}</time>
        </p>
        <div className="what">
          <What item={item} dismiss={dismiss} refresh={refresh} onOpen={open} />
        </div>
        <footer>
          <button type="button" onClick={open}>
            Open thread
          </button>
          {canArchive && (
            <button ref={ticks} type="button" onClick={putAway}>
              Archive
            </button>
          )}
          <button type="button" onClick={later}>
            Later
          </button>
        </footer>
      </article>
    </>
  );
}

/** Keeps the cloud on the edge of a card that grows or shrinks, without a jump. */
function useHeroOn(card: RefObject<HTMLElement | null>, hero: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = card.current;
    if (element === null) {
      return undefined;
    }
    let height = element.offsetHeight;
    const resized = new ResizeObserver(() => {
      const by = element.offsetHeight - height;
      height = element.offsetHeight;
      if (Math.abs(by) > 1 && !prefersReducedMotion()) {
        hero.current?.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], {
          duration: 260,
          easing: "cubic-bezier(0.33, 1, 0.68, 1)",
        });
      }
    });
    resized.observe(element);
    return () => resized.disconnect();
  }, [card, hero]);
}

function What({
  item,
  dismiss,
  refresh,
  onOpen,
}: {
  item: Item;
  dismiss: (key: string, isGone?: boolean) => void;
  refresh: Refresh;
  onOpen: () => void;
}): ReactNode {
  const { agent, key } = item;
  switch (item.kind) {
    case "approval":
      return <ApprovalCard approval={item.approval} asker={undefined} isFirst leaves />;
    case "questions":
      return <Asking agent={agent} refresh={refresh} />;
    case "failure":
      return <Failure agent={agent} done={() => dismiss(key)} refresh={refresh} />;
    case "missed":
      return <Missed agent={agent} row={item.row} done={() => dismiss(key)} refresh={refresh} />;
    case "said":
    case "result":
      return <Told item={item} dismiss={dismiss} refresh={refresh} onOpen={onOpen} />;
  }
}

function Asking({ agent, refresh }: { agent: AgentRow; refresh: Refresh }) {
  const last = useLastSaid(agent);
  return (
    <>
      <Questions agent={agent} onAnswered={refresh} leaves sent={last.said?.sent} />
      <Said {...last} agent={agent} isFolded />
    </>
  );
}

/** What an agent said, which reading settles. */
function Told({
  item: { agent, key, kind },
  dismiss,
  refresh,
  onOpen,
}: {
  item: Item;
  dismiss: (key: string, isGone?: boolean) => void;
  refresh: Refresh;
  onOpen: () => void;
}) {
  const { report } = useHeld();
  const through = agent.saidThrough;
  const gotIt = () => {
    dismiss(key);
    if (through !== undefined) {
      api.seen(agent.id, through).then(refresh, (error: unknown) => {
        dismiss(key, false);
        report(problemOf(error));
      });
    }
  };
  const reply = (
    <Button ref={ticks} hierarchy={kind === "said" ? "primary" : "secondary"} onClick={onOpen}>
      Reply
    </Button>
  );
  return (
    <>
      <h2>{agent.activity ?? "It has something new"}</h2>
      <LastSaid agent={agent} />
      <div className="buttons">
        {kind === "said" && reply}
        <Button ref={ticks} hierarchy={kind === "said" ? "secondary" : "primary"} onClick={gotIt}>
          Got it
        </Button>
        {kind !== "said" && reply}
      </div>
    </>
  );
}

function Failure({
  agent,
  done,
  refresh,
}: {
  agent: AgentRow;
  done: () => void;
  refresh: Refresh;
}) {
  const { pending, problem, run } = useAction();
  return (
    <>
      <h2>It stopped with an error</h2>
      {agent.activity !== undefined && <p>{agent.activity}</p>}
      <Notice problem={problem} />
      <div className="buttons">
        <Button
          ref={ticks}
          disabled={pending}
          onClick={() =>
            void run(async () => {
              await api.retry(agent.id);
              done();
              await refresh();
            })
          }
        >
          Try again
        </Button>
      </div>
    </>
  );
}

function Missed({
  agent,
  row,
  done,
  refresh,
}: {
  agent: AgentRow;
  row: ScheduleRow;
  done: () => void;
  refresh: Refresh;
}) {
  const now = useNow();
  const { pending, problem, run } = useAction();
  const act = (what: "run" | "pause" | "stop") =>
    void run(async () => {
      await api.schedule(agent.id, what, row.id);
      done();
      await refresh();
    });
  return (
    <>
      <h2>A run didn’t happen</h2>
      <p>
        {row.name === undefined ? "It" : `“${row.name}”`} was due at {clockOf(row.nextAt, now)}.
        Running it now also starts its schedule again.
      </p>
      <Notice problem={problem} />
      <div className="buttons">
        <Button ref={ticks} disabled={pending} onClick={() => act("run")}>
          Run it now
        </Button>
        <Button
          ref={ticks}
          hierarchy="secondary"
          disabled={pending}
          onClick={() => act("once" in row.time ? "stop" : "pause")}
        >
          {"once" in row.time ? "Skip it" : "Pause it"}
        </Button>
      </div>
    </>
  );
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** The last answer in a chat, with the pictures and changes it came with. */
function useLastSaid({ id, updatedAt }: AgentRow) {
  const [chat, setChat] = useState(() => kept(id));
  const [isRead, setRead] = useState(chat !== undefined);
  useEffect(() => {
    let isLeft = false;
    void fetchAhead(id, updatedAt).then(() => {
      if (!isLeft) {
        setChat(kept(id));
        setRead(true);
      }
    });
    return () => {
      isLeft = true;
    };
  }, [id, updatedAt]);
  const said = useMemo(() => {
    if (chat === undefined) {
      return undefined;
    }
    const rows = withTurns(rowsOf(chat.known.entries, chat.timeline.live, NO_NAMES), false);
    const from = rows.findLastIndex(({ kind }) => kind === "message");
    const answer = rows.findLast((row) => row.kind === "answer");
    const made = rows.slice(from + 1).flatMap((row): Array<Made> => {
      if (row.kind !== "made") {
        return [];
      }
      const seen = {
        ...row,
        agents: [],
        asked: [],
        files: row.files.filter(({ contentType }) => contentType.startsWith("image/")),
      };
      return seen.files.length + seen.pictures.length + seen.changes.length === 0 ? [] : [seen];
    });
    const pages = rows
      .slice(from + 1)
      .flatMap((row) => (row.kind === "made" ? row.files : []))
      .filter(({ contentType }) => isLivePage(contentType)).length;
    return { text: answer?.text, made: made.slice(-1), pages, sent: lastSent(rows) };
  }, [chat]);
  return { said, isRead };
}

function LastSaid({ agent }: { agent: AgentRow }) {
  return <Said {...useLastSaid(agent)} agent={agent} />;
}

function Said({
  agent,
  said,
  isRead,
  isFolded = false,
}: ReturnType<typeof useLastSaid> & { agent: AgentRow; isFolded?: boolean }) {
  if (said?.text === undefined) {
    return isRead || isFolded ? null : <Loading />;
  }
  const body = (
    <div className="last-said">
      {said.made.map((made) => (
        <MadeRow key={made.key} agent={agent.id} made={made} />
      ))}
      <HandBackAnswer
        text={said.text}
        writing={false}
        landings={agent.landings ?? []}
        onQuote={undefined}
      />
      {said.pages > 0 && <p className="quiet">It also sent a page to try, in the thread.</p>}
    </div>
  );
  return isFolded ? (
    <details className="fold">
      <summary>
        <span className="gist">What it said</span>
      </summary>
      {body}
    </details>
  ) : (
    body
  );
}
