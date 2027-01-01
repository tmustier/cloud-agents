import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { Button } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import {
  Component,
  Activity,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Made } from "../clients/pi-roam/shared/chat-model.ts";
import { clockOf } from "../clients/pi-roam/shared/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import { isLivePage } from "../src/live-page.ts";
import { canBeSeen } from "../src/since-asked.ts";
import { MAP_VIEW_TYPE } from "../src/map-view.ts";
import { DESKTOP_VIEW_TYPE } from "../src/work-views.ts";
import { AgentsContext } from "./agent-mentions.tsx";
import { ago } from "./agent-list.tsx";
import { answers } from "./answers.ts";
import { api, fileUrl } from "./api.ts";
import type { Approval, Models } from "./api.ts";
import { ApprovalCard } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { archivePlan } from "./archive.ts";
import { hasBegunReply, ReplyBox, ReplyLine } from "./card-reply.tsx";
import type { BeginReply } from "./card-reply.tsx";
import { ChatRow, HandBackAnswer, MadeRow } from "./chat-rows.tsx";
import { Clipped } from "./clipped.tsx";
import { Cloud, Loading } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { Small, Views } from "./decision.tsx";
import { newerDraft, storedDraft, storeDraft } from "./draft.ts";
import { fly, spotOf, useFlight } from "./flight.ts";
import { cardOf, hasBrief, pruneKeys, sinceOf } from "./focus.ts";
import type { Item, Looked } from "./focus.ts";
import { focusIsAt, keptPlace } from "./focus-place.ts";
import { ticks } from "./haptics.ts";
import { NotSent } from "./not-sent.tsx";
import { HeroPuff } from "./hero-puff.ts";
import { prefersReducedMotion, useHeld } from "./held.tsx";
import { HoldNew } from "./hold-new.tsx";
import {
  go,
  showInstead,
  useAction,
  useAnswer,
  useJustCounted,
  useKnownRemoteDraft,
  useLasting,
  useNarrow,
  useReducedMotion,
} from "./hooks.ts";
import { BackIcon, ChevronIcon, DesktopIcon, MapIcon, PlayIcon } from "./icons.tsx";
import { isWrittenIn } from "./keyboard.ts";
import { useListWrites } from "./list-writes.ts";
import { askLater, useAskArchive } from "./later-dialog.tsx";
import { LiveAnswers } from "./live-answers.ts";
import { LiveAnswersContext } from "./live-page.tsx";
import { PlainMenuButton } from "./menu.tsx";
import { stillUrl } from "./media.ts";
import { Notice } from "./notice.tsx";
import { NotificationsOffer } from "./notifications.tsx";
import { OffersContext, useOffered } from "./offered.ts";
import { PLACE_PATHS } from "./places.ts";
import { Picture, PictureViewer } from "./pictures.tsx";
import { Questions } from "./questions.tsx";
import type { InProject } from "./sections.ts";
import { hasShown } from "./shown.ts";
import { poke, Sky } from "./sky.tsx";
import type { SkyHandle } from "./sky.tsx";
import { BRIEF_MS, useBrief, useFirstBrief } from "./since-asked.ts";
import type { Brief } from "./since-asked.ts";
import { followSwipes, scrollsBack } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-29 — how long the cloud is glad that something was settled.
const GLAD_MS = 900;
// agent-default (not a user rule): 2026-12-29 — how many things are counted with a dot each.
const MOST_DOTS = 8;
// agent-default (not a user rule): 2026-12-29 — how many agents at work drift by.
const MOST_DRIFTING = 3;
// user-rule: 2026-12-31 — of the small clouds while a card is up: "Only on All clear"
const NONE_DRIFTING: ReadonlyArray<string> = [];
// agent-default (not a user rule): 2026-12-29 — how far a card is swiped before the next one comes, and how much further its speed carries it.
const FAR = 90;
const CARRY_MS = 200;
// agent-default (not a user rule): 2026-12-29 — how much of a swipe a card follows where there is none to go to.
const STOPPED = 0.25;
/** How far apart two cards are as one follows the other, as in places.css. */
const APART_PX = 12;
const FLIP = { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
// agent-default (not a user rule): 2026-12-31 — how far up a card that was settled goes as it leaves, of the height of all cards' room, and for how long; places.css has the next one come forward once it is mostly gone.
const SETTLED = { share: 0.28, ms: 260 };

const lookedAt = ({ key, agent }: Item): Looked => ({ key, agentId: agent.id });

type Refresh = () => Promise<void>;
type Way = 1 | -1;
type Flips = {
  hasBefore: boolean;
  hasAfter: boolean;
  /** To the card after this one or before it, from where a finger that moved it `by` pixels let go. */
  flip: (way: Way, by?: number) => void;
};

/** The message box of the card that a part of it is on. */
const CardReplyContext = createContext({
  answers: new LiveAnswers(),
  hasBox: false,
  reply: () => {},
});

/** Keeps a skipped form’s local state for Undo or refusal, without saving what was typed anywhere. */
function useCards(current: Item | undefined) {
  const { presses, sending } = useHeld();
  const [previous, setPrevious] = useState<ReadonlyArray<Item>>([]);
  const skipped = previous.filter(
    (one) =>
      one.key !== current?.key &&
      one.kind === "questions" &&
      one.agent.asks?.some(
        ({ id, fill, secret }) =>
          (fill !== undefined || secret !== undefined) && (presses.has(id) || sending.has(id)),
      ),
  );
  const cards = current === undefined ? skipped : [current, ...skipped];
  if (
    previous.length !== cards.length ||
    cards.some((card, index) => card.key !== previous[index]?.key)
  ) {
    setPrevious(cards);
  }
  return cards;
}

/** All that its owner has to look at, one card at a time, and a clear sky once there is nothing left. */
function FocusViewScreen({
  items,
  agents,
  working,
  projects,
  models,
  approvals,
  problem,
  isShown,
  isReady,
  onLook,
  dismiss,
  beginReply,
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
  /** Told which card is looked at. */
  onLook: (key: string | undefined) => void;
  /** Takes a card away until its agent says something new; without `isGone` it is back. */
  dismiss: (key: string, isGone?: boolean) => void;
  beginReply: BeginReply;
  refresh: Refresh;
  onMenu: () => void;
}) {
  const [chosen, setChosen] = useState<Looked | undefined>(() => keptPlace()?.looked);
  const [left, setLeft] = useState<string>();
  const [passed, setPassed] = useState<ReadonlySet<string>>(() => new Set(keptPlace()?.passed));
  const [flipped, setFlipped] = useState<{ way: Way; to: string; by: number }>();
  const activeKeys = useMemo(() => new Set(items.map(({ key }) => key)), [items]);
  const prunedPassed = useMemo(
    () => (isReady ? pruneKeys(passed, activeKeys) : passed),
    [isReady, passed, activeKeys],
  );
  if (prunedPassed !== passed) {
    setPassed(prunedPassed);
  }
  // A card taken back is the one to see, not the one that came after it.
  const item = cardOf(items, chosen, left, prunedPassed);
  if (item?.key !== chosen?.key && (item !== undefined || isReady)) {
    setLeft(item?.key === left ? undefined : chosen?.key);
    setChosen(item && lookedAt(item));
  }
  useEffect(() => focusIsAt({ looked: chosen, passed: [...passed] }), [chosen, passed]);
  useEffect(() => () => focusIsAt(undefined), []);
  const [shown, setShown] = useState({ key: item?.key, follows: false });
  if (shown.key !== item?.key) {
    setShown({ key: item?.key, follows: shown.key !== undefined });
  }
  const at = items.findIndex(({ key }) => key === item?.key);
  const isOpen = useFirstBrief(
    item !== undefined && hasBrief(item) ? item.agent : undefined,
    isReady,
  );
  const cards = useCards(isOpen ? item : undefined);
  const going = useRef<Way>(undefined);
  const hasBefore = at > 0;
  const flips: Flips = {
    hasBefore,
    hasAfter: at < items.length - 1,
    flip: (way, by = 0) => {
      const next = items[at + way];
      if (item === undefined || next === undefined) {
        return;
      }
      const to = next.key;
      going.current = way;
      setPassed((before) =>
        way === 1
          ? new Set([...before, item.key])
          : new Set([...before].filter((one) => one !== to)),
      );
      setFlipped({ way, to, by });
      setLeft(undefined);
      setChosen(lookedAt(next));
    },
  };
  const [last, setLast] = useState({ count: items.length, settled: 0 });
  if (last.count !== items.length) {
    setLast({
      count: items.length,
      settled: last.settled + Number(items.length < last.count),
    });
  }
  const looked = item?.key;
  useEffect(() => onLook(looked), [onLook, looked]);
  const [pokes, setPokes] = useState(0);
  const [isSquished, setSquished] = useState(false);
  const isGlad = useJustCounted(last.settled + pokes, GLAD_MS);
  const isNarrow = useNarrow();
  const isStill = useReducedMotion();
  const isClear = item === undefined;
  const hero = useRef<HTMLDivElement>(null);
  const sky = useRef<SkyHandle | null>(null);
  const behindCard = useRef(!isClear);
  useEffect(() => {
    behindCard.current = !isClear;
  }, [isClear]);
  const puff = useRef<HeroPuff | null>(null);
  useLayoutEffect(() => {
    if (!isShown) {
      puff.current?.letGo();
    }
  }, [isShown]);
  const attachHero = useCallback(
    (element: HTMLDivElement | null) => {
      hero.current = element;
      if (element === null || isStill) {
        return undefined;
      }
      const pressed = new HeroPuff(
        element,
        () => behindCard.current,
        (phase) => setSquished(phase === "squish"),
        (origin, power) => {
          setPokes((before) => before + 1);
          sky.current?.gust(origin, power);
        },
      );
      puff.current = pressed;
      return () => {
        pressed.stop();
        if (puff.current === pressed) {
          puff.current = null;
        }
        if (hero.current === element) {
          hero.current = null;
        }
      };
    },
    [isStill],
  );
  useFlight(hero, isShown && isOpen);
  const screen = useRef<HTMLElement>(null);
  useFlipSwipe(screen, flips);
  useMoves(hero, isOpen ? (item?.key ?? "") : undefined);
  const mood: Mood = isSquished
    ? "squish"
    : isGlad
      ? "glad"
      : !isClear
        ? "open"
        : working.length > 0
          ? "glad"
          : "asleep";
  return (
    <section
      ref={screen}
      className="chat focus"
      aria-label="Focus"
      data-clear={isClear ? "" : undefined}
      data-flips-back={hasBefore ? "" : undefined}
    >
      <header className="bar">
        <PlainMenuButton onPress={onMenu} />
        <h1>Focus</h1>
      </header>
      <Sky
        names={isClear ? working.slice(0, MOST_DRIFTING) : NONE_DRIFTING}
        hero={hero}
        skyRef={sky}
        onBump={() => {
          setPokes((before) => before + 1);
          poke(hero.current, false);
        }}
      />
      <NotificationsOffer />
      <SpotBefore of={hero} at={isOpen ? (item?.key ?? "") : undefined} />
      <div className="deck">
        <Notice problem={problem ?? approvals.problem} />
        {isOpen ? (
          <div
            ref={attachHero}
            className="hero"
            data-mood={mood}
            data-cloud-home={isClear ? "" : "behind"}
            aria-hidden="true"
          >
            <div key={last.settled} data-hop={last.settled > 0 ? "" : undefined}>
              <button
                ref={ticks}
                type="button"
                tabIndex={-1}
                onClick={() => {
                  setPokes((before) => before + 1);
                  if (!prefersReducedMotion()) {
                    poke(hero.current, !isClear);
                  }
                }}
              >
                <Cloud mood={mood} watches />
              </button>
            </div>
          </div>
        ) : (
          <Loading />
        )}
        <OffersContext value={isShown}>
          <AgentsContext value={agents}>
            {cards.map((one) => (
              <Activity key={one.key} mode={one.key === item?.key ? "visible" : "hidden"}>
                <Card
                  item={one}
                  agents={agents}
                  flips={flips}
                  came={flipped?.to === one.key ? flipped : undefined}
                  follows={shown.follows && one.key === item?.key}
                  going={going}
                  dismiss={dismiss}
                  beginReply={beginReply}
                  refresh={refresh}
                  hero={hero}
                />
              </Activity>
            ))}
          </AgentsContext>
        </OffersContext>
        {item === undefined && isOpen && (
          <div className="all-clear">
            <h2>All clear</h2>
            <p className="quiet">
              {working.length > 0 ? `${working.length} working` : "No agent is working"}
            </p>
            <Button hierarchy="secondary" className="only-narrow" onClick={() => go("/")}>
              See threads
            </Button>
          </div>
        )}
      </div>
      {items.length > 1 && isOpen && <Pager items={items} at={at} flips={flips} />}
      {isShown && <PictureViewer />}
      {isNarrow && (
        <HoldNew
          label="New agent"
          recent={projects}
          project={undefined}
          models={models}
          onPress={startNew}
          onSaid={showThreads}
          onStarted={refresh}
        />
      )}
    </section>
  );
}

export const FocusView = deferCovered("focus", FocusViewScreen, (a, b) => !a.isShown && !b.isShown);

const startNew = () => go("/new");

/** Goes on to the list, which shows what was said, unless its owner went elsewhere meanwhile. */
const showThreads = () => {
  if (location.pathname === PLACE_PATHS.focus) {
    showInstead(PLACE_PATHS.threads);
  }
};

/** Where this card is among all of them, and the way to the others. */
function Pager({ items, at, flips }: { items: ReadonlyArray<Item>; at: number; flips: Flips }) {
  const place = `${at + 1} of ${items.length}`;
  return (
    <nav className="pager" aria-label="Cards">
      <button
        ref={ticks}
        type="button"
        className="icon"
        aria-label="Previous card"
        disabled={!flips.hasBefore}
        onClick={() => flips.flip(-1)}
      >
        <BackIcon />
      </button>
      <span role="status" aria-label={place}>
        {items.length > MOST_DOTS
          ? place
          : items.map(({ key }, index) => <i key={key} data-now={index === at ? "" : undefined} />)}
      </span>
      <button
        ref={ticks}
        type="button"
        className="icon"
        aria-label="Next card"
        disabled={!flips.hasAfter}
        onClick={() => flips.flip(1)}
      >
        <ChevronIcon />
      </button>
    </nav>
  );
}

/** Lets an element go smoothly to where another card puts it, from where `SpotBefore` found it. */
function useMoves(ref: RefObject<HTMLElement | null>, key: string | undefined): void {
  useLayoutEffect(() => {
    const element = ref.current;
    const from = element === null ? undefined : spotBefore.get(element);
    if (element !== null && from !== undefined) {
      spotBefore.delete(element);
      fly(element, from);
    }
  }, [ref, key]);
}

/**
 * Notes where an element is before another card changes the page. React tells only a class of that moment: a layout
 * effect's cleanup runs once the page has changed.
 */
class SpotBefore extends Component<{ of: RefObject<HTMLElement | null>; at: string | undefined }> {
  override getSnapshotBeforeUpdate(before: { at: string | undefined }): null {
    const element = this.props.of.current;
    if (before.at !== this.props.at && element !== null) {
      spotBefore.set(element, spotOf(element));
    }
    return null;
  }

  override componentDidUpdate(): void {}

  override render(): null {
    return null;
  }
}
const spotBefore = new WeakMap<HTMLElement, ReturnType<typeof spotOf>>();

/** Lets a card that is gone leave the way it went: up when it was settled, sideways when another was looked at. */
function useLeaving(ref: RefObject<HTMLElement | null>, going: RefObject<Way | undefined>): void {
  useLayoutEffect(() => {
    const card = ref.current;
    const deck = card?.parentElement;
    if (card === null || deck === null || deck === undefined) {
      return undefined;
    }
    return () => {
      const way = going.current;
      going.current = undefined;
      if (prefersReducedMotion() || card.closest(".place")?.hasAttribute("data-under") !== false) {
        return;
      }
      const { offsetLeft: x, offsetTop: y, offsetWidth: width } = card;
      const ghost = document.createElement("article");
      ghost.className = card.className;
      ghost.append(...[...card.childNodes].map((child) => child.cloneNode(true)));
      ghost.inert = true;
      ghost.ariaHidden = "true";
      ghost.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${width}px;margin:0;z-index:2`;
      deck.append(ghost);
      const from = { translate: card.style.translate || "0 0" };
      const up = deck.clientHeight * SETTLED.share;
      const leaving =
        way === undefined
          ? ghost.animate(
              [
                { ...from, opacity: 1 },
                { translate: `0 ${-up}px`, scale: 0.96, opacity: 0 },
              ],
              { duration: SETTLED.ms, easing: "cubic-bezier(0.4, 0, 1, 0.7)", fill: "forwards" },
            )
          : ghost.animate([from, { translate: `${-way * (width + APART_PX)}px 0` }], {
              ...FLIP,
              fill: "forwards",
            });
      const over = () => ghost.remove();
      leaving.addEventListener("finish", over);
      leaving.addEventListener("cancel", over);
    };
  }, [ref, going]);
}

/** Lets a card that was flipped to follow the one that it takes the place of. */
function useArriving(
  ref: RefObject<HTMLElement | null>,
  came: { way: Way; by: number } | undefined,
): void {
  const first = useRef(came);
  useLayoutEffect(() => {
    const card = ref.current;
    if (card !== null && first.current !== undefined && !prefersReducedMotion()) {
      const { way, by } = first.current;
      card.animate(
        [{ translate: `${way * (card.offsetWidth + APART_PX) + by}px 0` }, { translate: "0 0" }],
        { ...FLIP, fill: "backwards" },
      );
    }
  }, [ref]);
}

const NOT_FROM =
  "input, textarea, [contenteditable='true'], [role='dialog'], pre, table, .slippy, .strip, .views, .map-view, .live-page, .code, .hold-new, .flyer, .hero, [data-base-ui-swipe-ignore]";

/**
 * Swipes to the card after this one, or back to the one before, from anywhere on the screen, as the card may still be on
 * its way. From the first a swipe back is for the menu.
 */
function useFlipSwipe(ref: RefObject<HTMLElement | null>, flips: Flips): void {
  const latest = useRef(flips);
  useLayoutEffect(() => {
    latest.current = flips;
  }, [flips]);
  useLayoutEffect(() => {
    const screen = ref.current;
    if (screen === null) {
      return undefined;
    }
    return followSwipes<{ card: HTMLElement; target: Element }>(screen, {
      start: (target) => {
        const card = screen.querySelector<HTMLElement>(".focus-card:not([inert])");
        return card === null || card.offsetWidth === 0 || target.closest(NOT_FROM) !== null
          ? undefined
          : { card, target };
      },
      goes: ({ target }, by) =>
        by < 0 || (latest.current.hasBefore && !scrollsBack(target, screen)),
      move: ({ card }, by) => {
        const { hasBefore, hasAfter } = latest.current;
        const isStopped = by < 0 ? !hasAfter : !hasBefore;
        for (const animation of card.getAnimations()) {
          animation.finish();
        }
        card.style.transition = "none";
        card.style.translate = `${isStopped ? by * STOPPED : by}px 0`;
      },
      end: ({ card }, by, speed) => {
        const { hasBefore, hasAfter, flip } = latest.current;
        const to = by + speed * CARRY_MS;
        card.style.removeProperty("transition");
        if (to < -FAR && by < 0 && hasAfter) {
          flip(1, by);
        } else if (to > FAR && by > 0 && hasBefore) {
          flip(-1, by);
        } else {
          card.style.removeProperty("translate");
        }
      },
    });
  }, [ref]);
}

function Card({
  item,
  agents,
  flips,
  came,
  follows,
  going,
  dismiss,
  beginReply,
  refresh,
  hero,
}: {
  item: Item;
  agents: ReadonlyArray<AgentRow>;
  flips: Flips;
  /** How it was flipped to, when it was. */
  came: { way: Way; by: number } | undefined;
  /** Whether it takes the place of a card that was there. */
  follows: boolean;
  /** Which way the card that leaves is flipped. */
  going: RefObject<Way | undefined>;
  dismiss: (key: string, isGone?: boolean) => void;
  beginReply: BeginReply;
  refresh: Refresh;
  hero: RefObject<HTMLElement | null>;
}) {
  const { agent, head } = item;
  const card = useRef<HTMLElement>(null);
  const writes = useListWrites();
  const archive = useAskArchive();
  useLeaving(card, going);
  useArriving(card, came);
  const [arrival] = useState(() => (came !== undefined ? "" : follows ? "next" : undefined));
  useHeroOn(card, hero);
  const what = useRef<HTMLDivElement>(null);
  useKeepsEnd(what);
  const [isReplying, setReplying] = useState(false);
  const [hasBegun, setBegun] = useState(() => hasBegunReply(agent.id));
  const [answers] = useState(() => new LiveAnswers());
  const open = () => go(`/a/${agent.id}`);
  const later = () => askLater(head);
  const isTold = item.kind === "result" || item.kind === "said";
  const isUnsent = item.kind === "unsent";
  const hasReply = item.kind !== "approval" && !isUnsent;
  const hasBox = hasReply && (isReplying || hasBegun);
  const answersInWords = item.kind === "questions" && isLoneChoice(agent);
  const isShown = useContext(OffersContext);
  const [coveredWith, setCoveredWith] = useState<string>();
  const [boxKey, setBoxKey] = useState(0);
  if (!isShown && coveredWith === undefined) {
    setCoveredWith(JSON.stringify(storedDraft(agent.id)));
  } else if (isShown && coveredWith !== undefined) {
    setCoveredWith(undefined);
    if (JSON.stringify(storedDraft(agent.id)) !== coveredWith) {
      setBoxKey(boxKey + 1);
      setBegun(hasBegunReply(agent.id));
      setReplying(false);
    }
  }
  const reply = () => setReplying(true);
  const talkRef = useRef(false);
  const talk = () => {
    talkRef.current = true;
    // Within the press, without which an iPhone gives no microphone.
    flushSync(() => setBegun(true));
  };
  const remoteDraft = useKnownRemoteDraft(agent.id);
  const mayHaveDraft = hasReply && !hasBox && isShown && remoteDraft !== null;
  useEffect(() => {
    if (!mayHaveDraft) {
      return undefined;
    }
    let isCurrent = true;
    newerDraft(agent.id, () => isCurrent).then(
      (newer) => {
        if (isCurrent && newer !== undefined) {
          setBegun(hasBegunReply(agent.id));
        }
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [agent.id, mayHaveDraft, remoteDraft]);
  const { report } = useHeld();
  const gotIt = () => {
    const { key } = item;
    const through = agent.saidThrough;
    dismiss(key);
    if (through !== undefined) {
      writes.seen(agent.id, through).catch((error: unknown) => {
        dismiss(key, false);
        report(problemOf(error));
      });
    }
  };
  const putAway = () => archive([archivePlan(agents, head)]);
  useOffered([
    ...(isUnsent ? [] : [{ name: "later", label: `Hide ${head.name} until later`, run: later }]),
    ...(isTold ? [{ name: "archive", label: `Archive ${head.name}`, run: putAway }] : []),
    ...(hasReply ? [{ name: "reply", label: `Reply to ${agent.name}`, run: reply }] : []),
    { name: hasReply ? "open" : "reply", label: `Open ${agent.name}`, run: open },
    ...(flips.hasAfter ? [{ name: "next", label: "Next card", run: () => flips.flip(1) }] : []),
    ...(flips.hasBefore
      ? [{ name: "previous", label: "Previous card", run: () => flips.flip(-1) }]
      : []),
  ]);
  return (
    <article
      ref={card}
      className="focus-card"
      aria-label={agent.name}
      data-came={arrival}
      data-replying={isReplying ? "" : undefined}
    >
      <div className="who">
        <button type="button" className="thread" aria-label={`Open ${agent.name}`} onClick={open}>
          <b>{agent.name}</b>
          {agent.id !== head.id && <span>for {head.name}</span>}
          <ChevronIcon />
        </button>
        <time>{ago(sinceOf(item))}</time>
        {isTold && (
          <button ref={ticks} type="button" onClick={putAway}>
            Archive
          </button>
        )}
        {!isUnsent && (
          <button type="button" onClick={later}>
            Later
          </button>
        )}
      </div>
      <div ref={what} className="what">
        <CardReplyContext value={{ answers, hasBox, reply }}>
          {isUnsent ? (
            <>
              <div className="asked">
                <div className="said">
                  <p>{agent.task}</p>
                </div>
              </div>
              <NotSent id={agent.id} task={agent.name} />
            </>
          ) : (
            <What item={item} dismiss={dismiss} refresh={refresh} />
          )}
        </CardReplyContext>
      </div>
      {(hasReply || isTold) && (
        <footer>
          {hasBox ? (
            <ReplyBox
              key={boxKey}
              agent={agent}
              answers={answers}
              beginReply={beginReply}
              dismiss={(isGone) => dismiss(item.key, isGone)}
              isReplying={isReplying}
              talkRef={talkRef}
              onReply={reply}
              onRest={(isInUse) => {
                setBegun(isInUse || hasBegunReply(agent.id));
                setReplying(false);
              }}
            />
          ) : (
            hasReply && (
              <ReplyLine
                agent={agent}
                answersInWords={answersInWords}
                onOpen={reply}
                onTalk={talk}
              />
            )
          )}
          {isTold && !isReplying && (
            <Button ref={ticks} onClick={gotIt}>
              Got it
            </Button>
          )}
        </footer>
      )}
    </article>
  );
}

const ALONG: KeyframeAnimationOptions = {
  duration: 260,
  easing: "cubic-bezier(0.33, 1, 0.68, 1)",
  fill: "backwards",
};

/**
 * Keeps the cloud on the edge of a card that grows or shrinks, without a jump. A card that had covered it for writing
 * slides off it. When a keyboard changes the room for both, the cloud goes along at once.
 */
function useHeroOn(card: RefObject<HTMLElement | null>, hero: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = card.current;
    const deck = element?.parentElement;
    const cloud = hero.current;
    if (!element || !deck || cloud === null) {
      return undefined;
    }
    const measure = () => ({ height: element.offsetHeight, cloud: cloud.offsetHeight });
    let before = measure();
    const resized = new ResizeObserver((entries) => {
      const last = before;
      before = measure();
      const uncovered = before.cloud - last.cloud;
      const by = before.height - last.height;
      if (prefersReducedMotion()) {
        return;
      }
      // Safari rounds a height up or down by where it stands.
      if (uncovered > 1) {
        element.animate([{ translate: `0 ${-uncovered}px` }, { translate: "0 0" }], ALONG);
      } else if (Math.abs(by) > 1 && entries.every(({ target }) => target === element)) {
        // It can still be on its way here.
        cloud.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], {
          ...ALONG,
          composite: "add",
        });
      }
    });
    for (const one of [element, deck, cloud]) {
      resized.observe(one);
    }
    return () => resized.disconnect();
  }, [card, hero]);
}

// agent-default (not a user rule): 2027-01-01 — how far from its end a card still counts as read to the end: less than a line.
const END_PX = 16;

/** Keeps the end of a card in view for who had scrolled to it, as a keyboard takes some of its height. */
function useKeepsEnd(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (scroller === null) {
      return undefined;
    }
    let height = scroller.clientHeight;
    let isAtEnd = false;
    const scrolled = () => {
      // A scroll that a new height brought about is told only after it.
      if (scroller.clientHeight === height) {
        const { scrollTop, scrollHeight } = scroller;
        isAtEnd = scrollTop > 0 && scrollHeight - height - scrollTop < END_PX;
      }
    };
    const resized = new ResizeObserver(() => {
      height = scroller.clientHeight;
      if (isAtEnd && !isWrittenIn(scroller)) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });
    scroller.addEventListener("scroll", scrolled, { passive: true });
    resized.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", scrolled);
      resized.disconnect();
    };
  }, [ref]);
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
  const { brief, isRead } = useBrief(agent);
  const isLate = useLasting(!isRead, BRIEF_MS);
  const isTold = item.kind === "said" || item.kind === "result";
  if (item.kind === "missed") {
    return <Missed agent={agent} row={item.row} done={() => dismiss(key)} />;
  }
  if (!isRead && (isTold || !isLate)) {
    return <WhatCover />;
  }
  switch (item.kind) {
    case "approval":
      return <Approving agent={agent} brief={brief} approval={item.approval} />;
    case "questions":
      return <Asking agent={agent} brief={brief} refresh={refresh} />;
    case "failure":
      return <Failure agent={agent} brief={brief} done={() => dismiss(key)} refresh={refresh} />;
    case "said":
    case "result":
      return <Told agent={agent} brief={brief} />;
    case "unsent":
      return null;
  }
}

/** With what the agent was last asked and what came of it, once that is read. */
type Briefed = { agent: AgentRow; brief: Brief | undefined };

/** Stands in for a card's contents until they are read. */
function WhatCover() {
  return (
    <div className="what-cover" role="status" aria-label="Loading…">
      <span className="ghost" />
      <span className="ghost" />
      <span className="ghost" />
    </div>
  );
}

function Approving({ agent, approval, brief }: Briefed & { approval: Approval }) {
  return (
    <>
      <Asked agent={agent} asked={brief?.asked} />
      <ApprovalCard approval={approval} asker={undefined} isFirst leaves />
    </>
  );
}

/**
 * The question comes first, under what the agent sent when the question shows nothing itself. What was last said in the
 * thread follows it, as that can be about something else.
 */
function Asking({ agent, refresh, brief }: Briefed & { refresh: Refresh }) {
  const { before, beforeAt, asked, answer = "" } = brief ?? {};
  const isShown = (agent.asks ?? []).some(hasShown);
  return (
    <>
      {!isShown && (
        <div className="context">
          <Earlier agent={agent} made={before} at={beforeAt} />
          <SentSince agent={agent} brief={brief} />
        </div>
      )}
      <Questions agent={agent} onAnswered={refresh} leaves hasReplyBelow={isLoneChoice(agent)} />
      {(asked !== undefined || answer !== "") && (
        <div className="latest">
          <p className="latest-line">Latest in the thread</p>
          <Asked agent={agent} asked={asked} />
          <Said agent={agent} text={answer} />
        </div>
      )}
    </>
  );
}

/** Whether all it asks is one question with options, which the message box under it answers in other words. */
const isLoneChoice = ({ asks = [] }: AgentRow): boolean =>
  asks.length === 1 && asks.every(({ options }) => options.length > 0);

/** What an agent said, which reading settles. */
function Told({ agent, brief }: Briefed) {
  return (
    <>
      <Earlier agent={agent} made={brief?.before} at={brief?.beforeAt} />
      <Asked agent={agent} asked={brief?.asked} />
      <SentSince agent={agent} brief={brief} />
      <Said agent={agent} text={brief?.answer ?? agent.activity} />
    </>
  );
}

function Failure({
  agent,
  brief,
  done,
  refresh,
}: Briefed & {
  done: () => void;
  refresh: Refresh;
}) {
  const { pending, problem, run } = useAction();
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

function Missed({ agent, row, done }: { agent: AgentRow; row: ScheduleRow; done: () => void }) {
  const writes = useListWrites();
  const now = useMinute();
  const { pending, problem, run } = useAction();
  const act = (what: "run" | "pause" | "stop") =>
    void run(async () => {
      await writes.schedule(agent.id, what, row.id);
      done();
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

/** What the agent sent since it was asked: small once its owner has seen it and the answer brought nothing new. */
function SentSince({ agent, brief }: Briefed) {
  if (brief === undefined) {
    return null;
  }
  const { made, madeAt, isMadeBefore } = brief;
  const isSeen = madeAt !== undefined && madeAt <= (agent.seenAt ?? 0);
  return isMadeBefore && isSeen ? (
    <Earlier agent={agent} made={made} at={madeAt} />
  ) : (
    <Sent agent={agent} made={made} />
  );
}

// agent-default (not a user rule): 2026-12-31 — how many of the things shown earlier are drawn small beside each other.
const MOST_SMALL = 3;

const isMap = ({ contentType }: { contentType: string }) => contentType === MAP_VIEW_TYPE;

function MapTitle({ src }: { src: string }) {
  const { value } = useAnswer(answers.mapView(src));
  return value === undefined ? null : <b>{value.title}</b>;
}

/** What was shown before the news on this card: small and with its age, so that it reminds of the talk without passing for news. A press shows it whole. */
function Earlier({
  agent,
  made,
  at,
}: {
  agent: AgentRow;
  made: Made | undefined;
  at: number | undefined;
}) {
  const [isWhole, setWhole] = useState(false);
  const seen = [...(made?.changes.map(({ after }) => after) ?? []), ...(made?.files ?? [])].filter(
    canBeSeen,
  );
  if (made === undefined || at === undefined || seen.length === 0) {
    return <Sent agent={agent} made={made} />;
  }
  const age = ago(at);
  const map = seen.length === 1 ? seen.find(isMap) : undefined;
  const reader = agent.access === undefined ? undefined : agent.id;
  return (
    <>
      <button
        type="button"
        className="earlier"
        aria-expanded={isWhole}
        onClick={() => setWhole(!isWhole)}
      >
        {seen.slice(0, MOST_SMALL).map((file) => {
          const Icon = isMap(file)
            ? MapIcon
            : file.contentType === DESKTOP_VIEW_TYPE
              ? DesktopIcon
              : undefined;
          const still = file.contentType.startsWith("video/")
            ? stillUrl(fileUrl(file.id, reader))
            : undefined;
          return (
            <span key={file.id} className="thumb">
              {Icon !== undefined ? (
                <Icon />
              ) : still !== undefined ? (
                <Picture src={still} alt="" />
              ) : file.contentType.startsWith("video/") ? (
                <PlayIcon />
              ) : (
                <Small file={file} label={file.name} agent={reader} />
              )}
            </span>
          );
        })}
        <span className="about">
          {map !== undefined && <MapTitle src={fileUrl(map.id, reader)} />}
          <span>{age === "now" ? "Shown just now" : `Shown ${age} ago`}</span>
        </span>
        <ChevronIcon />
      </button>
      {isWhole && <Sent agent={agent} made={made} />}
    </>
  );
}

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

/** Has what is picked in a page wait in the message box, as it does in the chat. */
function Answering({ id, children }: { id: string; children: ReactNode }) {
  const { answers, hasBox, reply } = useContext(CardReplyContext);
  const [hasPicked, setPicked] = useState(false);
  useEffect(() => {
    if (hasBox) {
      return undefined;
    }
    let message = storedDraft(id);
    answers.update(message);
    return answers.attach((change) => {
      message = change(message);
      storeDraft(id, message);
      answers.update(message);
      setPicked(message.some((part) => typeof part !== "string" && part.kind === "answer"));
    });
  }, [answers, id, hasBox]);
  return (
    <LiveAnswersContext value={answers}>
      {children}
      {hasPicked && !hasBox && (
        <Button ref={ticks} onClick={reply}>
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
