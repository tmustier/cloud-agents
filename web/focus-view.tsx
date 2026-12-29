import { Button } from "@earendil-works/elanor-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Made } from "../clients/pi-roam/chat-model.ts";
import { clockOf } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isLivePage } from "../src/live-page.ts";
import { AgentsContext } from "./agent-mentions.tsx";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import type { Approval, Models } from "./api.ts";
import { ApprovalCard } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { archivePlan } from "./archive.ts";
import { usePutOff } from "./away.ts";
import { ChatRow, HandBackAnswer, MadeRow } from "./chat-rows.tsx";
import { Cloud, Loading } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { Views } from "./decision.tsx";
import { storedDraft, storeDraft } from "./draft.ts";
import { fly, spotOf, useFlight } from "./flight.ts";
import type { Item } from "./focus.ts";
import { leadOf } from "./hand-back.ts";
import { ticks } from "./haptics.ts";
import { prefersReducedMotion, useHeld } from "./held.tsx";
import { HoldNew } from "./hold-new.tsx";
import { go, problemOf, showInstead, useAction, useNarrow, useNow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { nextMorning } from "./later.ts";
import { askLater, useAskArchive } from "./later-dialog.tsx";
import { LiveAnswers } from "./live-answers.ts";
import { LiveAnswersContext } from "./live-page.tsx";
import { PlainMenuButton } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { NotificationsOffer } from "./notifications.tsx";
import { OffersContext, useOffered } from "./offered.ts";
import { PLACE_PATHS } from "./places.ts";
import { Questions } from "./questions.tsx";
import type { InProject } from "./sections.ts";
import { hasShown } from "./shown.ts";
import { readSinceAsked, useBrief } from "./since-asked.ts";
import type { Brief } from "./since-asked.ts";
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
  projects,
  models,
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
  /** The projects in the list, the one asked in last first. */
  projects: ReadonlyArray<InProject>;
  models: Models | undefined;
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
  const after = items[items.findIndex(({ key }) => key === item?.key) + 1]?.agent;
  useEffect(() => {
    if (after !== undefined) {
      void readSinceAsked(after);
    }
  }, [after]);
  const isGlad = useGlad(last.settled);
  const isNarrow = useNarrow();
  const isClear = item === undefined;
  const hero = useRef<HTMLDivElement>(null);
  useFlight(hero, isShown);
  useMoves(hero, item?.key);
  const mood: Mood = isGlad ? "glad" : !isClear ? "open" : working.length > 0 ? "glad" : "asleep";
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
      <NotificationsOffer />
      <div className="deck">
        <Notice problem={problem ?? approvals.problem} />
        {isReady ? (
          <div
            ref={hero}
            className="hero"
            data-mood={mood}
            data-cloud-home={isClear ? "" : undefined}
            aria-hidden="true"
          >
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
              <p className="quiet">
                {working.length > 0 ? `${working.length} working` : "No agent is working"}
              </p>
              <Button hierarchy="secondary" className="only-narrow" onClick={() => go("/")}>
                See threads
              </Button>
            </div>
          )
        )}
      </div>
      {isNarrow && <StartNew projects={projects} models={models} refresh={refresh} />}
    </section>
  );
}

const startNew = () => go("/new");

/** Goes on to the list, which shows what was said, unless its owner went elsewhere meanwhile. */
const showThreads = () => {
  if (location.pathname === PLACE_PATHS.focus) {
    showInstead(PLACE_PATHS.threads);
  }
};

/** On a phone, where the list and its + are not beside Focus, what leads to a new agent. */
function StartNew({
  projects,
  models,
  refresh,
}: {
  projects: ReadonlyArray<InProject>;
  models: Models | undefined;
  refresh: Refresh;
}) {
  return (
    <div className="start-new">
      <button type="button" onClick={startNew}>
        New agent…
      </button>
      <HoldNew
        label="New agent"
        recent={projects}
        project={undefined}
        models={models}
        onPress={startNew}
        onSaid={showThreads}
        onStarted={refresh}
      />
    </div>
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

const NOT_FROM =
  "input, textarea, [contenteditable='true'], [role='dialog'], pre, table, .slippy, .strip, .views, .map-view, .live-page, .code";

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
  const isTold = item.kind === "result" || item.kind === "said";
  const { report } = useHeld();
  const gotIt = () => {
    const { key } = item;
    const through = agent.saidThrough;
    dismiss(key);
    if (through !== undefined) {
      api.seen(agent.id, through).then(refresh, (error: unknown) => {
        dismiss(key, false);
        report(problemOf(error));
      });
    }
  };
  const putAway = () => archive([archivePlan(agents, head)]);
  useOffered([
    { name: "later", label: `Hide ${head.name} until later`, run: later },
    ...(isTold ? [{ name: "archive", label: `Archive ${head.name}`, run: putAway }] : []),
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
          <What item={item} dismiss={dismiss} refresh={refresh} />
        </div>
        <footer>
          {item.kind === "said" ? (
            <button ref={ticks} type="button" onClick={gotIt}>
              Got it
            </button>
          ) : (
            <button type="button" onClick={open}>
              Open thread
            </button>
          )}
          {isTold && (
            <button ref={ticks} type="button" onClick={putAway}>
              Archive
            </button>
          )}
          <button type="button" onClick={later}>
            Later
          </button>
          {isTold && (
            <Button ref={ticks} onClick={item.kind === "said" ? open : gotIt}>
              {item.kind === "said" ? "Reply" : "Got it"}
            </Button>
          )}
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
          // It can still be on its way here.
          composite: "add",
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
}: {
  item: Item;
  dismiss: (key: string, isGone?: boolean) => void;
  refresh: Refresh;
}): ReactNode {
  const { agent, key } = item;
  switch (item.kind) {
    case "approval":
      return <Approving agent={agent} approval={item.approval} />;
    case "questions":
      return <Asking agent={agent} refresh={refresh} />;
    case "failure":
      return <Failure agent={agent} done={() => dismiss(key)} refresh={refresh} />;
    case "missed":
      return <Missed agent={agent} row={item.row} done={() => dismiss(key)} refresh={refresh} />;
    case "said":
    case "result":
      return <Told agent={agent} />;
  }
}

function Approving({ agent, approval }: { agent: AgentRow; approval: Approval }) {
  const { brief } = useBrief(agent);
  return (
    <>
      <Asked agent={agent} asked={brief?.asked} />
      <ApprovalCard approval={approval} asker={undefined} isFirst leaves />
    </>
  );
}

/** What can be seen says at once what a question is about; its words are above it only when they are all there is. */
function Asking({ agent, refresh }: { agent: AgentRow; refresh: Refresh }) {
  const { brief } = useBrief(agent);
  const { before, asked, made, answer = "" } = brief ?? {};
  const isShown = (agent.asks ?? []).some(hasShown);
  const { lead, rest } =
    isShown || before !== undefined || made !== undefined
      ? { lead: "", rest: answer }
      : leadOf(answer);
  return (
    <>
      <div className="context">
        {!isShown && <Sent agent={agent} made={before} />}
        <Asked agent={agent} asked={asked} />
        {!isShown && <Sent agent={agent} made={made} />}
        <Said agent={agent} text={lead} />
      </div>
      <Questions agent={agent} onAnswered={refresh} leaves />
      <Said agent={agent} text={rest} />
    </>
  );
}

/** What an agent said, which reading settles. */
function Told({ agent }: { agent: AgentRow }) {
  const { brief, isRead } = useBrief(agent);
  return brief === undefined && !isRead ? (
    <Loading />
  ) : (
    <>
      <Sent agent={agent} made={brief?.before} />
      <Asked agent={agent} asked={brief?.asked} />
      <Sent agent={agent} made={brief?.made} />
      <Said agent={agent} text={brief?.answer ?? agent.activity} />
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
  const { brief } = useBrief(agent);
  return (
    <>
      <Asked agent={agent} asked={brief?.asked} />
      <h2>Stopped with an error</h2>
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
      <h2>{row.name ?? row.message}</h2>
      <p>Didn’t run · {clockOf(row.nextAt, now)}</p>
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

/** Its first lines, and all of it on a press. */
function Clipped({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [isLong, setLong] = useState(false);
  const [isWhole, setWhole] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || isWhole) {
      return;
    }
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => resized.disconnect();
  }, [isWhole]);
  return (
    <>
      <div ref={box} className="clipped" data-state={isWhole ? "whole" : isLong ? "cut" : "fits"}>
        {children}
      </div>
      {isLong && (
        <button type="button" className="plain" onClick={() => setWhole(!isWhole)}>
          {isWhole ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}

/** The last message to the agent, as it is drawn in the chat, cut to its first lines until it is pressed. */
function Asked({ agent, asked }: { agent: AgentRow; asked: Brief["asked"] }) {
  return asked === undefined ? null : (
    <div className="asked">
      <Clipped>
        <ChatRow
          row={asked}
          agent={agent.id}
          reader={undefined}
          onQuote={undefined}
          going={false}
          whole={NOTHING_WHOLE}
          target={undefined}
        />
      </Clipped>
    </div>
  );
}
const NOTHING_WHOLE = () => Promise.resolve([]);

const isPage = ({ contentType }: Made["files"][number]) => isLivePage(contentType);

/** The pictures, changes, pages and files the agent sent. */
function Sent({ agent, made }: { agent: AgentRow; made: Made | undefined }) {
  const [look, setLook] = useState(0);
  if (made === undefined) {
    return null;
  }
  const pages = made.files.filter(
    (file, index, all) =>
      isPage(file) && all.findLastIndex(({ name }) => name === file.name) === index,
  );
  const others = {
    ...made,
    agents: [],
    asked: [],
    files: made.files.filter((one) => !isPage(one)),
  };
  return (
    <div className="sent">
      <MadeRow agent={agent.id} made={others} />
      {pages.length > 0 && (
        <Answering id={agent.id}>
          <Views
            options={pages.map((file) => ({ label: file.name, shows: file }))}
            look={Math.min(look, pages.length - 1)}
            agent={agent.access === undefined ? undefined : agent.id}
            onLook={setLook}
          />
        </Answering>
      )}
    </div>
  );
}

/** Has what is picked in a page wait in the message box of its chat, as it does there. */
function Answering({ id, children }: { id: string; children: ReactNode }) {
  const [answers] = useState(() => new LiveAnswers());
  const [hasPicked, setPicked] = useState(false);
  useEffect(() => {
    let message = storedDraft(id);
    answers.update(message);
    return answers.attach((change) => {
      message = change(message);
      storeDraft(id, message);
      answers.update(message);
      setPicked(message.some((part) => typeof part !== "string" && part.kind === "answer"));
    });
  }, [answers, id]);
  return (
    <LiveAnswersContext value={answers}>
      {children}
      {hasPicked && (
        <Button ref={ticks} onClick={() => go(`/a/${id}`)}>
          Reply with your pick
        </Button>
      )}
    </LiveAnswersContext>
  );
}

function Said({ agent, text }: { agent: AgentRow; text: string | undefined }) {
  return text === undefined || text === "" ? null : (
    <div className="last-said">
      <HandBackAnswer
        text={text}
        writing={false}
        landings={agent.landings ?? []}
        onQuote={undefined}
      />
    </div>
  );
}
