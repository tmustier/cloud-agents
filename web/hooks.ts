import { updateRows } from "../clients/pi-roam/shared/list-update.ts";
import {
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { withBeforePrompt, withPage, withStepPage } from "../clients/pi-roam/shared/chat-model.ts";
import { applyTimelineEvent, readTimelineEvents } from "../src/timeline.ts";
import type { TimelineGap } from "../src/timeline.ts";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import type { Approvals } from "./approvals.tsx";
import { onSecond } from "./seconds.ts";
import { ownerSignal } from "./owner.ts";
import { isReading, whileReading } from "./reading.ts";
import { timeOf } from "./days.ts";
import { saveDrafts } from "./draft.ts";
import { holdKeyboard, isIPhoneOnItsSide, releaseKeyboard } from "./keyboard.ts";
import { ONE_PANE, THREE_PANES } from "./panes.ts";
import { problemOf, stillShowing } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { Answered, Question } from "./question.ts";
import { pageAt } from "../src/page-route.ts";
import { arriveAt, placeAt, placePath } from "./places.ts";
import type { Place } from "./places.ts";
import { signInAgain } from "./shell.ts";
import type { ListChange } from "./list-writes.ts";
import { useWritesOnChange } from "./list-writes.ts";
import { asWorking } from "./list-motion.ts";
import {
  chatFrom,
  claimWarmStream,
  fetchAhead,
  isBootedChat,
  keep,
  kept,
  knownRemoteDraft,
  noteRemoteDrafts,
  noteSignedIn,
  storeList,
  storedList,
  storedModels,
  storeModels,
  wasBootedFresh,
  watchKnownDrafts,
} from "./kept.ts";

// agent-default (not a user rule): 2026-12-22 — how often the list is read while the page shows.
const LIST_MS = 5000;
// agent-default (not a user rule): 2027-01-01 — safety poll interval while the push-only list WebSocket is open.
const WS_SAFETY_LIST_MS = 60_000;
// agent-default (not a user rule): 2027-01-01 — initial and maximum reconnect backoff for the list WebSocket.
const WS_RETRY_MIN_MS = 2000;
const WS_RETRY_MAX_MS = 30_000;
const LIST_WS_EXPIRED_CODE = 4401;
// agent-default (not a user rule): 2026-12-29 — a list that takes longer than this says that the connection is slow.
const SLOW_MS = 6000;
// agent-default (not a user rule): 2026-12-22 — how often a streaming answer is drawn.
const DRAW_MS = 80;
// agent-default (not a user rule): 2026-12-22 — the server pings a quiet stream, so this long without one is a dead link.
const SILENT_MS = 45_000;
// agent-default (not a user rule): 2026-12-22 — a stream this quiet when the phone wakes is opened again at once.
const STALE_MS = 5000;
// agent-default (not a user rule): 2026-12-22
const RETRY_MOST_MS = 15_000;

export type Route = {
  path: string;
  id?: string;
  changes: boolean;
  desktop: boolean;
  terminal: boolean;
  /** The agents it started. */
  started: boolean;
  /** The port of the portal shown. */
  portal?: number;
  /** The id of the file shown. */
  file?: string;
  fresh: boolean;
  /** One of the places the menu leads to; undefined for what opens over them. */
  place?: Place;
  models: boolean;
  cost: boolean;
  settings: boolean;
  /** The part of the settings to open at, by the end of its address. */
  settingsPart?: string;
  /** Where `/new?project=` starts the agent: a project's id, or `none`. */
  project?: string;
};

const moved = new EventTarget();

const COARSE = window.matchMedia("(pointer: coarse)");
const NARROW = window.matchMedia(ONE_PANE);
const ROOMY = window.matchMedia(THREE_PANES);
const STILL = window.matchMedia("(prefers-reduced-motion: reduce)");

function useMedia(media: MediaQueryList): boolean {
  return useSyncExternalStore(
    (listener) => {
      media.addEventListener("change", listener);
      return () => media.removeEventListener("change", listener);
    },
    () => media.matches,
  );
}

/** Whether one screen shows at a time, as on a phone. */
export const useNarrow = (): boolean => useMedia(NARROW);
export const isNarrow = (): boolean => NARROW.matches;
export const useCoarsePointer = (): boolean => useMedia(COARSE);

/** Whether an agent's work fits beside its chat. */
export const useRoomy = (): boolean => useMedia(ROOMY);

/** Whether `isOn` has lasted for `ms`. */
export function useLasting(isOn: boolean, ms: number): boolean {
  const [hasLasted, setLasted] = useState(false);
  if (hasLasted && !isOn) {
    setLasted(false);
  }
  // React may let timers run between a commit and the cleanup of its passive effects, but none before that of these.
  useLayoutEffect(() => {
    if (!isOn) {
      return undefined;
    }
    return whileReading(
      () => {
        const timer = setTimeout(() => setLasted(true), ms);
        return () => clearTimeout(timer);
      },
      { paused: () => setLasted(false) },
    );
  }, [isOn, ms]);
  return isOn && hasLasted;
}

/** Whether `count` went up in the last `ms`. */
export function useJustCounted(count: number, ms: number): boolean {
  const [over, setOver] = useState(count);
  useEffect(() => {
    if (over === count) {
      return undefined;
    }
    const timer = setTimeout(() => setOver(count), ms);
    return () => clearTimeout(timer);
  }, [over, count, ms]);
  return over !== count;
}

/** Whether the reader asks for reduced motion. */
export const useReducedMotion = (): boolean => useMedia(STILL);

/** Hears of every change of the address; returns the way to stop. */
export function onMoved(heard: () => void): () => void {
  moved.addEventListener("move", heard);
  return () => moved.removeEventListener("move", heard);
}

/** Calls `close` on a press outside `root`, once the focus goes there, and on Escape, while `isOpen`. `close` stays the same between renders. */
export function useDismissal(
  isOpen: boolean,
  root: RefObject<Element | null>,
  close: () => void,
): void {
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const heard = (event: PointerEvent | FocusEvent | KeyboardEvent) => {
      const isInside = root.current !== null && event.composedPath().includes(root.current);
      if ("key" in event ? event.key === "Escape" : !isInside) {
        close();
      }
    };
    document.addEventListener("pointerdown", heard);
    document.addEventListener("focusin", heard);
    document.addEventListener("keydown", heard);
    return () => {
      document.removeEventListener("pointerdown", heard);
      document.removeEventListener("focusin", heard);
      document.removeEventListener("keydown", heard);
    };
  }, [isOpen, root, close]);
}

/** Closes what lies over every screen, such as Search, when the browser goes back or forward to another one. */
export function useClosedByBack(close: () => void): void {
  useEffect(() => {
    moved.addEventListener("back", close);
    return () => moved.removeEventListener("back", close);
  }, [close]);
}

const told = () => {
  releaseKeyboard();
  arriveAt(location.pathname);
  moved.dispatchEvent(new Event("move"));
};
arriveAt(location.pathname);

let slideFrame: number | undefined;
// agent-default (not a user rule): 2026-12-27 — coalesce rapid visibilitychange/pageshow/online bursts on mobile resume.
const SHOWN_COALESCE_MS = 150;
// agent-default (not a user rule): 2026-12-27 — avoid aborting a timeline stream that just started opening.
const REOPEN_GUARD_MS = 500;

/** Ends the slide, returning the distance still to go if a finger took hold of `screen`. */
export function endSlide(screen?: HTMLElement): number {
  if (slideFrame === undefined) {
    return 0;
  }
  const left = screen?.getBoundingClientRect().left ?? 0;
  cancelAnimationFrame(slideFrame);
  slideFrame = undefined;
  delete document.documentElement.dataset["nav"];
  delete document.documentElement.dataset["fromList"];
  return left;
}

function startSlide(): void {
  const screens = document.querySelectorAll("main > :is(.list, .place, .agent, .chat)");
  const moves = [...screens]
    .flatMap((screen) => screen.getAnimations())
    .filter((move) => "animationName" in move);
  const entering = moves.find(
    (move) => move.animationName === "enter-front" || move.animationName === "enter-back",
  );
  if (entering === undefined) {
    endSlide();
    return;
  }
  entering.play();
  for (const move of moves) {
    if (move.animationName === "leave-back") {
      move.play();
    }
  }
  const frame = slideFrame;
  const done = () => {
    if (slideFrame === frame) {
      endSlide();
    }
  };
  void entering.finished.then(done, done);
}

/** Tells the page that the address changed; on a phone the next screen slides in `towards` it, unless it `isShown`. */
function tell(towards: "forward" | "back", isShown = false, fromList = false): void {
  endSlide();
  if (isShown || !NARROW.matches || STILL.matches) {
    told();
    return;
  }
  const root = document.documentElement;
  root.dataset["nav"] = towards;
  if (fromList) {
    root.dataset["fromList"] = "";
  }
  slideFrame = requestAnimationFrame(() => {
    slideFrame = requestAnimationFrame(startSlide);
  });
  told();
}

export function go(path: string, replace = false): void {
  const before = location.pathname;
  const next = new URL(path, location.href).pathname;
  // Another way to what is open already would take two swipes to leave.
  if (replace || next === before) {
    history.replaceState(history.state, "", path);
  } else {
    history.pushState({ inside: true, from: before }, "", path);
  }
  if (next === "/new" && !isIPhoneOnItsSide()) {
    holdKeyboard();
  }
  tell(
    placeAt(next) === undefined ? "forward" : "back",
    before === next || (placeAt(before) !== undefined && placeAt(next) !== undefined),
    placeAt(before) !== undefined,
  );
}

/** Has the screen that shows go on at `path`, without a slide. */
export function showInstead(path: string): void {
  endSlide();
  history.replaceState(history.state, "", path);
  told();
}

/** To the list of agents: back, when the page came from it. */
export function toList(): void {
  backTo("/");
}

/** To the place that lies under what is open: Focus goes on after a chat that was opened from it. */
export function toPlace(): void {
  backTo(placePath());
}

/** Go to this destination even if the previous page was a different one. */
export function backTo(path: string): void {
  const state: unknown = history.state;
  if (state !== null && typeof state === "object" && "from" in state && state.from === path) {
    back(path);
  } else {
    go(path, true);
  }
}

let goingBack: { path: string; slides: boolean; left: string } | undefined;

/** Back to where the page came from, or to `path` when it was opened here. Without `slides` when a swipe already moved the screen away. */
export function back(path: string, slides = true): void {
  const state: unknown = history.state;
  if (state !== null && typeof state === "object" && "inside" in state) {
    goingBack = { path, slides, left: location.pathname + location.search };
    history.back();
  } else {
    history.replaceState(null, "", path);
    tell("back", !slides);
  }
}

// A phone's browser slides the page itself when a swipe goes back, so only the page's own way back slides here.
window.addEventListener("popstate", (event) => {
  const way = goingBack;
  goingBack = undefined;
  const isSameScreen = way?.left === location.pathname + location.search;
  if (way !== undefined && isSameScreen) {
    event.stopImmediatePropagation();
    back(way.path, way.slides);
    return;
  }
  moved.dispatchEvent(new Event("back"));
  tell("back", way?.slides !== true);
});
window.addEventListener("pageshow", () => {
  goingBack = undefined;
});

function onMove(listener: () => void) {
  moved.addEventListener("move", listener);
  window.addEventListener("hashchange", listener);
  return () => {
    moved.removeEventListener("move", listener);
    window.removeEventListener("hashchange", listener);
  };
}

/** Whether an action may still open a page: the screen that began it is mounted and the reader hasn't left it. */
export function useStillHere(): () => boolean {
  const address = useSyncExternalStore(onMove, () => location.href);
  const visit = useMemo(() => ({ address }), [address]);
  const current = useRef<typeof visit>(null);
  useLayoutEffect(() => {
    current.current = visit;
    return () => {
      current.current = null;
    };
  }, [visit]);
  return () => current.current === visit && location.href === visit.address;
}

export { MODELS_PATH } from "../src/page-route.ts";

export function useRoute(): Route {
  const address = useSyncExternalStore(onMove, () => location.pathname + location.search);
  const { pathname: path, searchParams } = new URL(address, location.origin);
  const page = pageAt(path);
  const fresh = page?.screen === "new";
  const project = fresh ? searchParams.get("project") : null;
  return {
    path,
    id: page?.id,
    changes: page?.view === "changes",
    desktop: page?.view === "desktop",
    terminal: page?.view === "terminal",
    started: page?.view === "agents",
    portal: page?.portal,
    file: page?.file,
    fresh,
    place: page?.place,
    models: page?.screen === "models",
    cost: page?.screen === "cost",
    settings: page?.screen === "settings",
    settingsPart: page?.settingsPart,
    ...(project !== null && project !== "" && { project }),
  };
}

/** Where a new agent starts in `project`, or in none. */
export const newIn = (project: string | undefined): string =>
  `/new?project=${encodeURIComponent(project ?? "none")}`;

/** The message the address names. */
export function useTarget(): string | undefined {
  const hash = useSyncExternalStore(onMove, () => location.hash);
  return /^#m(\d+(?:-\d+)?)$/.exec(hash)?.[1];
}

export function untilVisible(): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      if (document.visibilityState === "visible") {
        document.removeEventListener("visibilitychange", look);
        resolve();
      }
    };
    document.addEventListener("visibilitychange", look);
    look();
  });
}

export function useShown(onShown: (() => void) | undefined): void {
  const latest = useRef(onShown);
  const listening = onShown !== undefined;
  useEffect(() => {
    latest.current = onShown;
  }, [onShown]);
  useEffect(() => {
    if (!listening) {
      return undefined;
    }
    let lastFired = 0;
    const fire = () => {
      if (!isReading()) {
        return;
      }
      const now = Date.now();
      if (now - lastFired < SHOWN_COALESCE_MS) {
        return;
      }
      lastFired = now;
      latest.current?.();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        fire();
      }
    };
    document.addEventListener("visibilitychange", fire);
    window.addEventListener("online", fire);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", fire);
      window.removeEventListener("online", fire);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [listening]);
}

/** Remote draft revision for `key` from the latest list or bootstrap payload. */
export function useKnownRemoteDraft(key: string): string | null | undefined {
  const get = useCallback(() => knownRemoteDraft(key), [key]);
  return useSyncExternalStore(watchKnownDrafts, get);
}

/** What the Worker answers to `question`: what is known already at once, and what is so now as soon as it says. */
export function useAnswer<T>(question: Question<T>): Answered<T> {
  const known = useSyncExternalStore(question.listen, question.known);
  useShown(question.isFinal && known.problem === undefined ? undefined : question.again);
  useEffect(() => {
    const first = setTimeout(() => {
      if (question.isFinal || isReading()) {
        void question.look();
      }
    });
    return () => clearTimeout(first);
  }, [question]);
  return { ...known, refresh: question.refresh };
}

/** Reads again when the resource `key` changes. An immutable resource only needs a retry after a failed read. */
export function useReadFor<T>(
  key: string | number | undefined,
  read: (signal: AbortSignal) => Promise<T>,
  options?: { stored?: () => T | undefined; immutable?: boolean },
) {
  const [found, setFound] = useState<{ key: typeof key; value: T } | undefined>(() => {
    const value = options?.stored?.();
    return value === undefined ? undefined : { key, value };
  });
  const [failed, setFailed] = useState<{ key: typeof key; problem: Problem }>();
  const problem = failed?.key === key ? failed?.problem : undefined;
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  }, [read]);
  const request = useRef<AbortController>(undefined);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    try {
      const value = await latest.current(mine.signal);
      if (!mine.signal.aborted) {
        setFound({ key, value });
        setFailed(undefined);
      }
    } catch (error) {
      if (!mine.signal.aborted) {
        setFailed({ key, problem: problemOf(error) });
      }
    } finally {
      if (request.current === mine) {
        request.current = undefined;
      }
    }
  }, [key]);
  const immutable = options?.immutable === true;
  useShown(
    immutable && problem === undefined
      ? undefined
      : () => {
          if (!immutable || request.current === undefined) {
            void refresh();
          }
        },
  );
  useEffect(() => {
    const first = setTimeout(() => {
      if (immutable || isReading()) {
        void refresh();
      }
    });
    return () => {
      clearTimeout(first);
      request.current?.abort();
    };
  }, [immutable, refresh]);
  return { value: immutable && found?.key !== key ? undefined : found?.value, problem, refresh };
}

export type ReplyHandle = {
  /** Keeps the optimistic working state until a fresh list poll lands after the send succeeded. */
  delivered: () => void;
  /** Reverts the optimistic working state when the send fails. */
  failed: () => void;
};

export type ListPollState =
  | {
      readonly phase: "paused";
      readonly offline: boolean;
      readonly lastRead: number;
      readonly request: number;
    }
  | { readonly phase: "idle"; readonly lastRead: number; readonly request: number }
  | {
      readonly phase: "polling";
      readonly lastRead: number;
      readonly request: number;
      readonly isSlow: boolean;
      readonly wasFailed: boolean;
    }
  | {
      readonly phase: "failed";
      readonly lastRead: number;
      readonly request: number;
      readonly problem: Problem;
    };

/** Every agent, read again while the page shows, with pending approvals fetched in the same pass. */
export function useAgents() {
  const known = storedList();
  const confirmed = useRef(known);
  const optimistic = useRef(false);
  const [agents, setAgents] = useState<ReadonlyArray<AgentRow> | undefined>(known?.agents);
  const [replying, setReplying] = useState<ReadonlyMap<string, { count: number; at: number }>>(
    () => new Map(),
  );
  const [listVersion, setListVersion] = useState(0);
  const [approvals, setApprovals] = useState<Approvals>(() => ({
    waiting: known?.approvals ?? [],
    problem: undefined,
  }));
  const [problem, setProblem] = useState<Problem>();
  const poll = useRef<ListPollState>({ phase: "paused", offline: false, lastRead: 0, request: 0 });
  const reading = useRef<AbortSignal>(undefined);
  const repoll = useRef(false);
  const markRead = useCallback((id: string) => {
    if (!confirmed.current?.agents.some((one) => one.id === id && one.unread === true)) {
      return;
    }
    optimistic.current = true;
    setAgents((previous) =>
      previous?.map((one) => (one.id === id ? { ...one, unread: false } : one)),
    );
  }, []);
  const version = useRef(0);
  const withAge = useCallback((problem: Problem): Problem => {
    if (problem.signedOut || confirmed.current === undefined) {
      return problem;
    }
    const { lastRead } = poll.current;
    return stillShowing(
      problem,
      lastRead === 0 ? "Showing the saved list" : `Last updated ${timeOf(lastRead)}`,
    );
  }, []);
  /** Unless it `isAwaited`, what someone types meanwhile goes before drawing the list, which takes a phone a while. */
  const read = useCallback(
    async (isAwaited: boolean) => {
      for (let awaited = isAwaited; ; awaited = false) {
        const signal = reading.current;
        if (signal === undefined || signal.aborted) {
          return;
        }
        const prev = poll.current;
        const request = prev.request + 1;
        const wasFailed =
          prev.phase === "failed" ||
          (prev.phase === "paused" && prev.offline) ||
          (prev.phase === "polling" && prev.wasFailed);
        poll.current = {
          phase: "polling",
          lastRead: prev.lastRead,
          request,
          isSlow: false,
          wasFailed,
        };
        const slow = setTimeout(() => {
          const now = poll.current;
          if (now.phase === "polling" && now.request === request) {
            poll.current = { ...now, isSlow: true };
            setProblem(
              (previous) =>
                previous ??
                withAge({ text: "Slow connection.", signedOut: false, isConnection: true }),
            );
          }
        }, SLOW_MS);
        const cancel = () => clearTimeout(slow);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const before = confirmed.current;
          const answer = await api.list(before?.cursor, signal);
          if (poll.current.request !== request || ownerSignal.aborted) {
            return;
          }
          const now = Date.now();
          noteSignedIn(answer.owner);
          if (ownerSignal.aborted) {
            return;
          }
          const currentPoll = poll.current;
          const wasSlow = currentPoll.phase === "polling" && currentPoll.isSlow;
          const recovered = currentPoll.phase === "polling" && currentPoll.wasFailed;
          poll.current = { phase: "idle", lastRead: now, request };
          if (recovered) {
            saveDrafts();
          }
          if (answer.drafts !== undefined) {
            noteRemoteDrafts(answer.drafts);
          }
          const found = updateRows(before?.agents, answer);
          const waiting = answer.approvals ?? before?.approvals ?? [];
          const hasNewAgents = found !== before?.agents || optimistic.current;
          const hasNewApprovals = waiting !== before?.approvals;
          optimistic.current = false;
          if (found !== before?.agents || hasNewApprovals || answer.cursor !== before?.cursor) {
            confirmed.current = { agents: found, approvals: waiting, cursor: answer.cursor };
            storeList(confirmed.current, answer.drafts);
          }
          const checked = ++version.current;
          if (awaited || wasSlow || recovered || hasNewAgents || hasNewApprovals || checked <= 1) {
            const show = () => {
              if (hasNewAgents) {
                setAgents(found);
              }
              if (hasNewApprovals) {
                setApprovals({ waiting, problem: undefined });
              }
              setListVersion(checked);
              setProblem(undefined);
            };
            if (awaited) {
              show();
            } else {
              startTransition(show);
            }
          }
        } catch (error) {
          if (poll.current.request !== request || ownerSignal.aborted) {
            return;
          }
          const aged = withAge(problemOf(error));
          poll.current = {
            phase: "failed",
            lastRead: poll.current.lastRead,
            request,
            problem: aged,
          };
          setProblem(aged);
        } finally {
          signal.removeEventListener("abort", cancel);
          cancel();
          if (poll.current.phase === "polling" && poll.current.request === request) {
            poll.current = { phase: "idle", lastRead: poll.current.lastRead, request };
          }
        }
        if (
          !repoll.current ||
          poll.current.phase !== "idle" ||
          signal.aborted ||
          ownerSignal.aborted
        ) {
          return;
        }
        repoll.current = false;
      }
    },
    [withAge],
  );
  const refresh = useCallback(() => read(true), [read]);
  const changed = useCallback(
    (apply?: ListChange) => {
      if (apply !== undefined) {
        optimistic.current = true;
        setAgents((previous) => previous && apply(previous));
      }
      void refresh();
    },
    [refresh],
  );
  const writes = useWritesOnChange(changed);
  const beginReply = useCallback(
    (id: string): ReplyHandle => {
      const at = Date.now();
      poll.current = {
        phase: "idle",
        lastRead: poll.current.lastRead,
        request: poll.current.request + 1,
      };
      setReplying((previous) => {
        const current = previous.get(id);
        return new Map([...previous, [id, { count: (current?.count ?? 0) + 1, at }]]);
      });
      let released = false;
      const release = () => {
        if (released) {
          return;
        }
        released = true;
        setReplying((previous) => {
          const current = previous.get(id);
          if (current === undefined) {
            return previous;
          }
          const next = new Map(previous);
          if (current.count <= 1) {
            next.delete(id);
          } else {
            next.set(id, { ...current, count: current.count - 1 });
          }
          return next;
        });
      };
      const delivered = () => {
        optimistic.current = true;
        setAgents((previous) => previous?.map((one) => (one.id === id ? asWorking(one, at) : one)));
        void refresh().finally(release);
      };
      return { delivered, failed: release };
    },
    [refresh],
  );
  const visibleAgents = useMemo(() => {
    if (agents === undefined || replying.size === 0) {
      return agents;
    }
    return agents.map((one) => {
      const pending = replying.get(one.id);
      return pending === undefined ? one : asWorking(one, pending.at);
    });
  }, [agents, replying]);
  useEffect(() => {
    let opening = true;
    const ask = () => void refresh();
    const stop = whileReading(
      (signal) => {
        reading.current = signal;
        repoll.current = false;
        const first = opening && !wasBootedFresh() ? setTimeout(ask) : undefined;
        if (!opening) {
          ask();
        }
        const triggerRead = () => {
          if (signal.aborted || ownerSignal.aborted) {
            return;
          }
          if (poll.current.phase === "polling") {
            repoll.current = true;
            return;
          }
          repoll.current = false;
          void read(false);
        };
        let pollMs = LIST_MS;
        let timer: ReturnType<typeof setInterval> | undefined;
        const schedulePoll = (ms: number) => {
          if (timer !== undefined && pollMs === ms) {
            return;
          }
          clearInterval(timer);
          pollMs = ms;
          timer = setInterval(() => {
            if (poll.current.phase !== "polling") {
              void read(false);
            }
          }, ms);
        };
        schedulePoll(LIST_MS);

        let socket: WebSocket | undefined;
        let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
        let retryMs = WS_RETRY_MIN_MS;
        let hadClose = false;

        const closeSocket = () => {
          const current = socket;
          socket = undefined;
          if (current === undefined) {
            return;
          }
          current.onopen = null;
          current.onmessage = null;
          current.onerror = null;
          current.onclose = null;
          if (
            current.readyState === WebSocket.CONNECTING ||
            current.readyState === WebSocket.OPEN
          ) {
            current.close(1000, "paused");
          }
        };

        const scheduleReconnect = () => {
          if (signal.aborted || ownerSignal.aborted || reconnectTimer !== undefined) {
            return;
          }
          const delay = retryMs;
          retryMs = Math.min(retryMs * 2, WS_RETRY_MAX_MS);
          reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            connect();
          }, delay);
        };

        const connect = () => {
          if (signal.aborted || ownerSignal.aborted) {
            return;
          }
          if (
            typeof WebSocket !== "function" ||
            (location.protocol !== "http:" && location.protocol !== "https:")
          ) {
            return;
          }
          closeSocket();
          let ws: WebSocket;
          try {
            const url = new URL("/api/list/events", location.href);
            url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
            ws = new WebSocket(url);
          } catch {
            schedulePoll(LIST_MS);
            scheduleReconnect();
            return;
          }
          socket = ws;
          ws.onopen = () => {
            if (socket !== ws || signal.aborted) {
              ws.close(1000, "paused");
              return;
            }
            retryMs = WS_RETRY_MIN_MS;
            schedulePoll(WS_SAFETY_LIST_MS);
            if (hadClose) {
              hadClose = false;
              triggerRead();
            }
          };
          ws.onmessage = () => {
            if (socket !== ws || signal.aborted) {
              return;
            }
            triggerRead();
          };
          ws.onerror = () => {
            if (socket !== ws || signal.aborted) {
              return;
            }
            schedulePoll(LIST_MS);
          };
          ws.onclose = (event) => {
            if (socket !== ws) {
              return;
            }
            socket = undefined;
            if (signal.aborted || ownerSignal.aborted) {
              return;
            }
            hadClose = true;
            schedulePoll(LIST_MS);
            if (event.code === LIST_WS_EXPIRED_CODE) {
              triggerRead();
              return;
            }
            scheduleReconnect();
          };
        };

        const onOnline = () => {
          ask();
          if (socket === undefined) {
            clearTimeout(reconnectTimer);
            reconnectTimer = undefined;
            retryMs = WS_RETRY_MIN_MS;
            connect();
          }
        };
        window.addEventListener("online", onOnline, { signal });
        connect();

        return () => {
          reading.current = undefined;
          repoll.current = false;
          poll.current = {
            phase: "paused",
            offline: false,
            lastRead: poll.current.lastRead,
            request: poll.current.request + 1,
          };
          clearTimeout(first);
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
          clearInterval(timer);
          timer = undefined;
          closeSocket();
        };
      },
      {
        paused(offline) {
          if (offline) {
            const aged = withAge({
              text: "You’re offline.",
              signedOut: false,
              isConnection: true,
            });
            poll.current = {
              phase: "paused",
              offline: true,
              lastRead: poll.current.lastRead,
              request: poll.current.request,
            };
            setProblem(aged);
          }
        },
      },
    );
    opening = false;
    return stop;
  }, [read, refresh, withAge]);
  return {
    agents: visibleAgents,
    approvals,
    problem,
    refresh,
    writes,
    markRead,
    beginReply,
    listVersion,
  };
}

/** Explicit lifecycle of a chat's live timeline stream. `fresh && isFromBefore` is unrepresentable. */
export type TimelineStreamPhase =
  | { readonly phase: "empty" }
  | { readonly phase: "cached" }
  | { readonly phase: "connecting"; readonly hasCache: boolean }
  | { readonly phase: "live" }
  | { readonly phase: "reconnecting"; readonly hasCache: boolean }
  | { readonly phase: "failed"; readonly hasCache: boolean; readonly problem: Problem };

export type TimelineStreamEvent =
  | { readonly type: "connect" }
  | { readonly type: "cache_loaded" }
  | { readonly type: "snapshot" }
  | { readonly type: "disconnected" }
  | { readonly type: "failed"; readonly problem: Problem }
  | { readonly type: "paused"; readonly offline: boolean };

function hasCacheOf(state: TimelineStreamPhase): boolean {
  switch (state.phase) {
    case "empty":
    case "live":
      return false;
    case "cached":
      return true;
    case "connecting":
    case "reconnecting":
    case "failed":
      return state.hasCache;
  }
}

export function transitionTimelinePhase(
  state: TimelineStreamPhase,
  event: TimelineStreamEvent,
): TimelineStreamPhase {
  if (event.type === "connect") {
    switch (state.phase) {
      case "empty":
        return { phase: "connecting", hasCache: false };
      case "cached":
        return { phase: "connecting", hasCache: true };
      case "connecting":
      case "reconnecting":
      case "live":
        return state;
      case "failed":
        return { phase: "reconnecting", hasCache: state.hasCache };
    }
  }
  if (event.type === "cache_loaded") {
    switch (state.phase) {
      case "empty":
        return { phase: "cached" };
      case "connecting":
        return state.hasCache ? state : { phase: "connecting", hasCache: true };
      case "failed":
        return state.hasCache ? state : { phase: "failed", hasCache: true, problem: state.problem };
      case "cached":
      case "live":
      case "reconnecting":
        return state;
    }
  }
  if (event.type === "snapshot") {
    return { phase: "live" };
  }
  if (event.type === "disconnected") {
    switch (state.phase) {
      case "live":
        return { phase: "reconnecting", hasCache: false };
      case "connecting":
        return { phase: "reconnecting", hasCache: state.hasCache };
      case "empty":
      case "cached":
      case "reconnecting":
      case "failed":
        return state;
    }
  }
  if (event.type === "failed") {
    return { phase: "failed", hasCache: hasCacheOf(state), problem: event.problem };
  }
  if (event.offline) {
    return {
      phase: "failed",
      hasCache: hasCacheOf(state),
      problem: { text: "You’re offline.", signedOut: false, isConnection: true },
    };
  }
  switch (state.phase) {
    case "live":
      return { phase: "reconnecting", hasCache: false };
    case "connecting":
    case "reconnecting":
      return state.hasCache ? { phase: "cached" } : { phase: "empty" };
    case "empty":
    case "cached":
    case "failed":
      return state;
  }
}

export function timelineFlags(state: TimelineStreamPhase) {
  return {
    fresh: state.phase === "live",
    isFromBefore: hasCacheOf(state),
    problem: state.phase === "failed" ? state.problem : undefined,
  };
}

/**
 * An agent's chat as it happens; opened again whenever the link is lost, and `fresh` while it is not. A chat seen
 * before shows at once as it was then, and `isFromBefore` until it is read again.
 */
export function useTimeline(id: string) {
  const [chat, setChat] = useState(() => kept(id));
  const currentTimeline = useEffectEvent(() => chat?.timeline);
  const [stream, setStream] = useState<TimelineStreamPhase>(() =>
    isReading(true) && isBootedChat(id)
      ? { phase: "live" }
      : chat !== undefined
        ? { phase: "cached" }
        : { phase: "empty" },
  );
  const dispatch = useCallback((event: TimelineStreamEvent) => {
    setStream((previous) => transitionTimelinePhase(previous, event));
  }, []);
  const link = useRef<{ heard: number; started: number; reopen: () => void }>(undefined);
  useEffect(() => {
    if (chat !== undefined && isReading(true)) {
      keep(id, chat);
    }
  }, [id, chat]);

  useEffect(() => {
    let current = currentTimeline();
    const followWhileReading = (ended: AbortSignal) => {
      let attempt = new AbortController();
      let due: ReturnType<typeof setTimeout> | undefined;
      let silent: ReturnType<typeof setInterval> | undefined;
      let wake: (() => void) | undefined;
      let warm = claimWarmStream(id, current);
      let streamStarted = false;
      const draw = () => {
        clearTimeout(due);
        due = undefined;
        if (current !== undefined && !ended.aborted) {
          const timeline = current;
          setChat((before) => chatFrom(timeline, before));
        }
      };
      const state = {
        heard: 0,
        started: 0,
        reopen: () => {
          if (Date.now() - state.started < REOPEN_GUARD_MS) {
            return;
          }
          dispatch({ type: "disconnected" });
          attempt.abort(new Error("The connection was out of date"));
          wake?.();
        },
      };
      link.current = state;

      const follow = async () => {
        dispatch({ type: "connect" });
        const claimed = warm;
        warm = undefined;
        attempt = claimed === undefined ? new AbortController() : claimed.controller;
        const { signal } = attempt;
        const now = Date.now();
        state.heard = claimed?.startedAt ?? now;
        state.started = now;
        silent = setInterval(() => {
          if (Date.now() - state.heard > SILENT_MS) {
            attempt.abort(new Error("The server stopped responding"));
          }
        }, LIST_MS);
        try {
          const body =
            claimed === undefined ? await api.stream(id, signal, current) : await claimed.body;
          const heard = body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                state.heard = Date.now();
                controller.enqueue(chunk);
              },
            }),
            { signal },
          );
          let first = true;
          for await (const event of readTimelineEvents(heard)) {
            if (signal.aborted || ended.aborted) {
              return;
            }
            if (first && event.type !== "snapshot") {
              throw new Error("Missing the opening chat snapshot");
            }
            first = false;
            streamStarted = true;
            current = applyTimelineEvent(current, event);
            if (!current) {
              throw new Error("The chat resumed from a different entry");
            }
            if (event.type === "snapshot") {
              draw();
              dispatch({ type: "snapshot" });
            } else {
              due ??= setTimeout(draw, DRAW_MS);
            }
          }
        } finally {
          clearInterval(silent);
          if (!ended.aborted) {
            dispatch({ type: "disconnected" });
          }
        }
      };

      if (current === undefined) {
        void fetchAhead(id).then(() => {
          const found = kept(id);
          if (!streamStarted && current === undefined && found !== undefined && !ended.aborted) {
            current = found.timeline;
            dispatch({ type: "cache_loaded" });
            draw();
          }
        });
      }
      void (async () => {
        let wait = 500;
        while (!ended.aborted) {
          const from = Date.now();
          try {
            await follow();
          } catch (error) {
            if (!ended.aborted && !attempt.signal.aborted) {
              dispatch({ type: "failed", problem: problemOf(error) });
            }
          }
          if (ended.aborted) {
            return;
          }
          wait = Date.now() - from > RETRY_MOST_MS ? 500 : Math.min(wait * 2, RETRY_MOST_MS);
          if (!attempt.signal.aborted) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, wait);
              wake = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          }
        }
      })();
      return () => {
        link.current = undefined;
        attempt.abort();
        clearInterval(silent);
        clearTimeout(due);
        wake?.();
      };
    };
    return whileReading(followWhileReading, {
      throughCalls: true,
      paused(offline) {
        dispatch({ type: "paused", offline });
      },
    });
  }, [id, dispatch]);

  useShown(() => {
    if (link.current !== undefined && Date.now() - link.current.heard > STALE_MS) {
      link.current.reopen();
    }
  });

  const earlier = useCallback(
    async (through: number) => {
      const page = await api.earlier(id, through);
      setChat((now) =>
        now?.known.earlier === through ? { ...now, known: withPage(now.known, page) } : now,
      );
    },
    [id],
  );
  const earlierBeforePrompt = useCallback(
    async (through: number) => {
      const page = await api.earlier(id, through);
      setChat((now) =>
        now?.known.beforePrompt === through
          ? { ...now, known: withBeforePrompt(now.known, page) }
          : now,
      );
    },
    [id],
  );
  const earlierSteps = useCallback(
    async (through: number, gap?: TimelineGap) => {
      const page = await api.earlier(id, through);
      setChat((now) => {
        if (now === undefined) {
          return now;
        }
        if (gap === undefined) {
          return now.known.earlier === through
            ? { ...now, known: withStepPage(now.known, page) }
            : now;
        }
        return now.known.gaps?.some((one) => one.after === gap.after && one.through === gap.through)
          ? { ...now, known: withStepPage(now.known, page, gap) }
          : now;
      });
    },
    [id],
  );
  const { fresh, isFromBefore, problem } = timelineFlags(stream);
  return {
    live: chat?.timeline.live,
    known: chat?.known,
    problem,
    earlier,
    earlierBeforePrompt,
    earlierSteps,
    fresh,
    isFromBefore,
    streamPhase: stream.phase,
  };
}

/**
 * Whether the person saw `end`, which stands after the chat's last message, since that has been entry `newest`. Seen
 * once is enough: the reply buttons that then appear may push it off the screen.
 */
export function useEndSeen(end: RefObject<Element | null>, newest: number | undefined): boolean {
  const [seen, setSeen] = useState<number>();
  useEffect(() => {
    const target = end.current;
    if (target === null || newest === undefined) {
      return undefined;
    }
    let inside = false;
    const look = () => {
      if (inside && document.visibilityState === "visible") {
        setSeen(newest);
      }
    };
    const observer = new IntersectionObserver((entries) => {
      inside = entries.at(-1)?.isIntersecting === true;
      look();
    });
    observer.observe(target);
    document.addEventListener("visibilitychange", look);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", look);
    };
  }, [end, newest]);
  return newest !== undefined && seen === newest;
}

/** Tells the Worker that the person saw the chat up to entry `through`, also when it is `unread` all the same. */
export function useSeen(
  id: string,
  through: number | undefined,
  unread: boolean,
  onSeen: () => Promise<void>,
  onOptimistic?: () => void,
): void {
  const [tries, setTries] = useState(0);
  const sent = useRef<{ id: string; through: number }>(undefined);
  const optimistic = useRef(onOptimistic);
  useEffect(() => {
    optimistic.current = onOptimistic;
  }, [onOptimistic]);
  useEffect(() => {
    if (through === undefined) {
      return undefined;
    }
    return whileReading((signal) => {
      if (!unread && sent.current?.id === id && sent.current.through === through) {
        return undefined;
      }
      const message = { id, through };
      sent.current = message;
      if (unread) {
        optimistic.current?.();
      }
      let again: ReturnType<typeof setTimeout> | undefined;
      api.seen(id, through).then(onSeen, () => {
        if (sent.current === message) {
          sent.current = undefined;
          if (!signal.aborted) {
            again = setTimeout(() => setTries((before) => before + 1), LIST_MS);
          }
        }
      });
      return () => clearTimeout(again);
    });
  }, [id, through, unread, onSeen, tries]);
}

/** The models agents can use; undefined until they are read. */
const signIns = new EventTarget();

/** Tells the page that its person signed in to a model provider or out of one, so other models are on offer. */
export const signInsChanged = (): void => {
  signIns.dispatchEvent(new Event("change"));
};

export function useModels(): Models | undefined {
  const [models, setModels] = useState<Models | undefined>(storedModels);
  useEffect(() => {
    let needed = !wasBootedFresh() || storedModels() === undefined;
    let refresh: (() => void) | undefined;
    const stop = whileReading((signal) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ask = async () => {
        clearTimeout(timer);
        try {
          const found = await api.models(signal);
          if (!signal.aborted) {
            needed = false;
            setModels(found);
            storeModels(found);
          }
        } catch {
          if (!signal.aborted) {
            timer = setTimeout(() => void ask(), LIST_MS);
          }
        }
      };
      refresh = () => void ask();
      if (needed) {
        refresh();
      }
      return () => {
        refresh = undefined;
        clearTimeout(timer);
      };
    });
    const again = () => {
      needed = true;
      refresh?.();
    };
    signIns.addEventListener("change", again);
    return () => {
      stop();
      signIns.removeEventListener("change", again);
    };
  }, []);
  return models;
}

// agent-default (not a user rule): 2026-12-22 — a sign-in that did not help is not tried again for this long.
const SIGN_IN_AGAIN_MS = 60_000;

/** Goes through the sign-in again when it ran out, unless someone is writing: with Google still signed in nobody notices. */
export function useSignInAgain(signedOut: boolean): void {
  useEffect(() => {
    const tried = Number(sessionStorage.getItem("signed-in-at") ?? 0);
    const writing = document.activeElement?.closest("[contenteditable], input") ?? null;
    if (signedOut && writing === null && Date.now() - tried > SIGN_IN_AGAIN_MS) {
      sessionStorage.setItem("signed-in-at", String(Date.now()));
      void signInAgain();
    }
  }, [signedOut]);
}

/** Runs one thing at a time and keeps why the last one failed. */
export function useAction(report?: (problem: Problem) => void) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const running = useRef(false);
  const run = useCallback(
    async (work: () => Promise<void>): Promise<boolean> => {
      if (running.current) {
        report?.({ text: "Another action is still in progress.", signedOut: false });
        return false;
      }
      running.current = true;
      setPending(true);
      setProblem(undefined);
      try {
        await work();
        return true;
      } catch (error) {
        const failure = problemOf(error);
        setProblem(failure);
        report?.(failure);
        return false;
      } finally {
        running.current = false;
        setPending(false);
      }
    },
    [report],
  );
  return { pending, problem, run };
}

/** The time, told each second. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => onSecond(setNow), []);
  return now;
}
