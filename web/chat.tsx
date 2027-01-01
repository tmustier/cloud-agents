import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { ArrowDownwardIcon } from "@earendil-works/elanor-icons-react/arrow-downward";
import { Button, Input } from "@earendil-works/elanor-react";
import type { ComposerActions } from "@earendil-works/elanor-react";
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AgentAsk, AgentRow, AgentTopic } from "../clients/pi-roam/shared/agent-row.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/shared/agent-landing.ts";
import { currentHead, familyIn, familyOf, parentOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { awaitedBy } from "../clients/pi-roam/shared/awaited.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
import {
  errorText,
  prepareTurns,
  queuedRow,
  rowsOf,
} from "../clients/pi-roam/shared/chat-model.ts";
import type { Known } from "../clients/pi-roam/shared/chat-model.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry, TimelineGap } from "../src/timeline.ts";
import { Clipped } from "./clipped.tsx";
import {
  ChatCover,
  Loading,
  LookingCloud,
  BusyCloud,
  PosingCloud,
  ReconnectingCloud,
} from "./cloud.tsx";
import type { Pose } from "./cloud.tsx";
import { AgentLink } from "./agent-link.tsx";
import { useListWrites } from "./list-writes.ts";
import { useEndings } from "./endings.ts";
import { archivePlan, lossOf, stopLabel } from "./archive.ts";
import { kept, setPlace } from "./kept.ts";
import { placePath } from "./places.ts";
import { DragStrip } from "./drag-strip.tsx";
import { RowsCover } from "./in-order.tsx";
import { needsDragStrip } from "./haptics.ts";
import type { ReplyHandle } from "./hooks.ts";
import { api } from "./api.ts";
import { callOf } from "./call-key.ts";
import type { Models } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import { Questions } from "./questions.tsx";
import type { AboutAsk } from "./questions.tsx";
import { askedNow, hasShown, lastSent, previewRows } from "./shown.ts";
import type { Approvals } from "./approvals.tsx";
import { changedCount, Changes, useChanges } from "./changes.tsx";
import { AgentIdsContext, AgentsContext } from "./agent-mentions.tsx";
import type { Answered } from "./answered.ts";
import {
  AskedContext,
  Below,
  plainWords,
  ChatRow,
  Leaving,
  NodesContext,
  nodesOf,
  Retrying,
  SharedAgentContext,
  SupersededViewsContext,
} from "./chat-rows.tsx";
import { supersededUiViews } from "../src/ui-views.ts";
import { answersIn, startOfExchange, underBar } from "./exchange.ts";
import type { Answers } from "./exchange.ts";
import { AWAY_MS } from "./focus-return.ts";
import { isWrittenIn } from "./keyboard.ts";
import { lineWords } from "./line-comment.ts";
import { liveCall } from "./live-call.ts";
import { LiveAnswers } from "./live-answers.ts";
import { LiveAnswersContext } from "./live-page.tsx";
import type { LineComment } from "./line-comment.ts";
import { prefersReducedMotion, useHeld, usePresence } from "./held.tsx";
import { useRetained } from "./retained.ts";
import {
  back,
  backTo,
  go,
  newIn,
  showInstead,
  toPlace,
  useAction,
  useEndSeen,
  useLasting,
  useNarrow,
  useSeen,
  useRoomy,
  useTarget,
  useTimeline,
} from "./hooks.ts";
import {
  BackIcon,
  ChatIcon,
  DesktopIcon,
  TerminalIcon,
  FilesIcon,
  MoreIcon,
  PinnedIcon,
} from "./icons.tsx";
import { draftRevision, returnToDraft, toWrite, uploadedIn } from "./draft.ts";
import type { Message, MessageChip } from "./draft.ts";
import { figureLine, percentText, shareOf } from "./figure-text.ts";
import { LiveDesktopContext, newestDesktop } from "./live-desktop.ts";
import { Arc, lowOf, PlanLine, PlanRing, usePlan } from "./plan-limits.tsx";
import { Figures } from "./figures.tsx";
import { Fold } from "./fold.tsx";
import { kindsOf } from "./waits-behind.ts";
import { useOffered } from "./offered.ts";
import { MessageBox } from "./message-box.tsx";

const ShellView = lazy(() =>
  import("./terminal/shell-view.tsx").then((m) => ({ default: m.ShellView })),
);
const Desktop = lazy(() => import("./desktop.tsx").then((m) => ({ default: m.Desktop })));
const AgentUsageDialog = lazy(() =>
  import("./agent-usage.tsx").then((m) => ({ default: m.AgentUsageDialog })),
);
import type { Sent } from "./message-box.tsx";
import {
  answeredChoice,
  failedChoice,
  initialChoice,
  isSavingChoice,
  observedChoice,
  queueChoice,
  sendingChoice,
  showingChoice,
} from "./chat-choice.ts";
import type { ChatChoice } from "./chat-choice.ts";
import {
  detachViewport,
  FOLLOWING_END,
  hasMoreBelow,
  holdViewport,
  initialViewportMode,
  isAtAskMode,
  isAtEndMode,
  isAwayMode,
  isHoldingMode,
  isJumpingMode,
  isPinnedMode,
  onViewportJumpSettled,
  onViewportLeadingAsk,
  onViewportLeaveAsk,
  onViewportResizeNearEnd,
  onViewportScroll,
  sameViewportMode,
} from "./chat-viewport.ts";
import type { ChatViewportMode } from "./chat-viewport.ts";
import { rememberChoice } from "./last-choice.ts";
import { ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { isInList, repliesAt, settledEntry } from "./settled.ts";
import { Standing } from "./standing.tsx";
import { startedPath, startedSummary } from "./started.ts";
import { StartedView } from "./started-view.tsx";
import { Topics } from "./topics.tsx";
import { trackedOf } from "./track.ts";
import { NextSteps } from "./next-steps.tsx";
import { isPutOffIn } from "../clients/pi-roam/shared/later.ts";
import { useBringBack } from "./away.ts";
import { FileView } from "./file-view.tsx";
import type { FileComments } from "./file-comments.tsx";
import { ChatSheet } from "./chat-sheet.tsx";
import { useAskArchive, askLater } from "./later-dialog.tsx";
import { withNews } from "./news.ts";
import { asSentence, problemOf, stillShowing } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { Notice } from "./notice.tsx";
import type { HearWaits } from "./connection.ts";
import { hold, letGo, sendHeld, wasTakenBack } from "./outbox.ts";
import { sendPicked } from "./picked.ts";
import { PanelContext, PanelHead, Views } from "./panel.tsx";
import type { PanelTab } from "./panel.tsx";
import { pathAfter } from "./palette.tsx";
import { lastPlace } from "./places.ts";
import { PinnedPlan } from "./plan.tsx";
import { Portal } from "./portal.tsx";
import { PictureViewer } from "./pictures.tsx";
import { stopNow, useSending } from "./sending.ts";
import { MoveDialog } from "./project-move.tsx";
import { ProfileDialog } from "./profile-dialog.tsx";
import { ReadOnly, ShareDialog, sharingLabel } from "./sharing.tsx";
import { withArrived } from "./uploads.ts";
import { hasOthers, nameIn, SHARING_CHOICES, useWorkspace } from "./workspace.ts";
import { Sizing, useSizing } from "./view-cover.tsx";
import { Waits } from "./waits.tsx";

// agent-default (not a user rule): 2026-12-22 — this close to the end, new text keeps it in view.
const AT_END = 60;
const nearEnd = (element: Element) =>
  element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END;

/** Kept while the changes stay open beside whichever chat shows. */
const BESIDE = "beside";
// agent-default (not a user rule): 2026-12-27 — a new answer, or questions, longer than the screen open at their start, with this much of what is above it.
const ABOVE_ANSWER = 44;
// agent-default (not a user rule): 2026-12-29 — less above an answer that asks, so that its question and buttons fit under it.
const ABOVE_LEAD = 8;

// agent-default (not a user rule): 2027-01-01 — how long what came since still moves a chat that was opened or come back to, and not touched.
const CATCHES_UP_MS = 10_000;

const answerIn = (scroller: Element | null, key: string) =>
  scroller?.querySelector<HTMLElement>(`#m${CSS.escape(key)}`) ?? null;

/** Whether the end of a question is in view, where the way to the end would cover its buttons. */
function showsButtons(card: Element | null, scroller: Element): boolean {
  if (card === null) {
    return false;
  }
  const { bottom } = card.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return bottom > view.top && bottom < view.bottom;
}

/** What to open a conversation at that waits for an answer: the result over its question, or the question where a small screen can't hold both. */
function askTop(scroller: Element): { top: number; above: number } | undefined {
  const lead = scroller.querySelector(".lead");
  const card = scroller.querySelector(".questions, .approval");
  if (lead !== null) {
    const { top } = lead.getBoundingClientRect();
    const bottom = (card ?? lead).getBoundingClientRect().bottom;
    const room = scroller.clientHeight - underBar(scroller);
    const start = startOfExchange(scroller, lead);
    // Pictures of the options take the room that is left, so there is none for more above them.
    const fillsRoom = card !== null && card.querySelector(".views") !== null;
    if (!fillsRoom && bottom - start <= room) {
      return { top: start, above: 0 };
    }
    if (card === null || bottom - top <= room - ABOVE_LEAD) {
      return { top, above: ABOVE_LEAD };
    }
  }
  return card === null
    ? undefined
    : {
        top: card.getBoundingClientRect().top,
        above: lead === null ? ABOVE_ANSWER : ABOVE_LEAD,
      };
}

const PANEL_EXIT_MS = 300;
const WORKING_EXIT_MS = 180;
const TO_END_EXIT_MS = 160;
const TO_END_SPACE = 52 + 4;
// agent-default (not a user rule): 2026-12-29 — how long a chat may be behind before it says so; most opens and returns catch up sooner.
const BEHIND_MS = 2000;

type ActivePanel =
  /** One whose agent is still to be read. */
  | { kind: "pending" }
  | { kind: "changes" }
  | { kind: "desktop" }
  | { kind: "terminal" }
  | { kind: "started" }
  | { kind: "file"; file: string }
  | { kind: "portal"; port: number; title: string | undefined };

/** Whether what is still to be read of a chat holds the entry `id`. */
const leadsTo = ({ earlier, prompt, beforePrompt, gaps }: Known, id: number): boolean =>
  (earlier !== undefined && id <= earlier) ||
  (prompt !== undefined && beforePrompt !== undefined && id < prompt.id) ||
  gaps?.some(({ after, through }) => id > after && id <= through) === true;

export function Chat({
  id,
  agents,
  listPending,
  rawAsks,
  approvals,
  models,
  showChanges,
  showDesktop,
  showTerminal,
  showStarted,
  portal,
  file,
  refresh,
  markRead,
  onReply,
  onLiveBusy,
}: {
  id: string;
  agents: ReadonlyArray<AgentRow>;
  listPending: boolean;
  rawAsks?: ReadonlyArray<AgentAsk> | undefined;
  approvals: Approvals;
  models: Models | undefined;
  showChanges: boolean;
  showDesktop: boolean;
  showTerminal: boolean;
  showStarted: boolean;
  portal: number | undefined;
  file: string | undefined;
  refresh: () => Promise<void>;
  markRead?: (id: string) => void;
  onReply?: ((id: string) => ReplyHandle) | undefined;
  onLiveBusy?: ((busy: boolean | undefined) => void) | undefined;
}) {
  const agent = agents.find((one) => one.id === id);
  const { live, known, problem, earlier, earlierBeforePrompt, earlierSteps, fresh, isFromBefore } =
    useTimeline(id);
  const { report, presses, sendNow } = useHeld();
  const action = useAction(report);
  const writes = useListWrites();
  const narrow = useNarrow();
  const waitingForApproval = agent?.status === "waiting_approval";
  const busy =
    live === undefined || (isFromBefore && agent !== undefined)
      ? agent?.status === "running" || waitingForApproval
      : live.busy;
  const reportedBusy = live !== undefined && fresh ? live.busy : undefined;
  useEffect(() => {
    onLiveBusy?.(reportedBusy);
  }, [reportedBusy, onLiveBusy]);
  const parked = fresh
    ? live?.tools
        .filter((tool) => tool.status === "parked")
        .map((tool) => tool.callId)
        .join(",")
    : undefined;
  const lastParked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (parked !== undefined && (parked || lastParked.current) && parked !== lastParked.current) {
      void refresh();
    }
    lastParked.current = parked;
  }, [parked, refresh]);
  const workspace = useWorkspace();
  const access = agent === undefined ? "view" : (agent.access ?? "owner");
  const isMine = access === "owner";
  const ownerName = nameIn(workspace, agent?.owner);
  const me = workspace?.me.owner ?? (isMine ? agent?.owner : undefined);
  const reader = me === undefined ? undefined : nameIn(workspace, me);
  const nextNames = useMemo(() => new Map(agents.map(({ id, name }) => [id, name])), [agents]);
  const [previousNames, setNames] = useState(nextNames);
  const agentNames = useMemo(
    () =>
      nextNames.size === previousNames.size &&
      Array.from(nextNames).every(([id, name]) => previousNames.get(id) === name)
        ? previousNames
        : nextNames,
    [previousNames, nextNames],
  );
  if (agentNames !== previousNames) {
    setNames(agentNames);
  }
  const ids = useMemo(() => Array.from(agentNames.keys(), (id) => ({ id })), [agentNames]);
  const names = useMemo(
    () =>
      new Map([
        ...(workspace?.members ?? []).map((one) => [one.owner, one.displayName] as const),
        ...agentNames,
      ]),
    [agentNames, workspace],
  );
  const target = useTarget();
  const [arrived, setArrived] = useState<string>();
  const [viewportState, setViewportState] = useState<ChatViewportMode>(() =>
    initialViewportMode(target),
  );
  const viewport = useMemo<ChatViewportMode>(
    () =>
      target !== undefined && target !== arrived ? { kind: "jumping", target } : viewportState,
    [target, arrived, viewportState],
  );
  const viewportRef = useRef<ChatViewportMode>(viewport);
  useLayoutEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);
  const answered = useRef<Answers>({ keys: [], last: undefined });
  /** The answer that the chat was brought to the start of, or whose end its reader went to. */
  const begun = useRef<{ key: string; offset: number; within?: number }>(undefined);
  const passLast = useCallback(() => {
    const key = answered.current.keys.at(-1);
    begun.current = key === undefined ? undefined : { key, offset: 0 };
  }, []);
  const setViewport = useCallback(
    (next: ChatViewportMode) => {
      const prev = viewportRef.current;
      viewportRef.current = next;
      if (isAtEndMode(next) && prev.kind === "reading") {
        passLast();
      }
      if (!sameViewportMode(prev, next)) {
        setViewportState(next);
      }
    },
    [passLast],
  );
  const away = isAwayMode(viewport);
  const hasMore = hasMoreBelow(viewport);
  const isJumping = isJumpingMode(viewport);
  const [roomForArrow, setRoomForArrow] = useState(false);
  const [isOpen, setOpen] = useState(busy);
  if (isOpen !== busy && (busy || !away)) {
    setOpen(busy);
  }
  const drawTurns = useMemo(
    () => known && prepareTurns(known.entries, names, me, agent?.owner),
    [known, names, me, agent?.owner],
  );
  const settledRows = useMemo(
    () => (drawTurns === undefined ? [] : drawTurns(IDLE, false)),
    [drawTurns],
  );
  const rows = useMemo(
    () => (live === undefined || drawTurns === undefined ? [] : drawTurns(live, isOpen)),
    [drawTurns, live, isOpen],
  );
  const previewRow = useCallback(
    (entry: TimelineEntry | undefined, kind: "opening" | "prompt") => {
      if (entry === undefined) {
        return undefined;
      }
      const row = rowsOf([entry], IDLE, names, me, agent?.owner)[0];
      return row?.kind === "message" ? { ...row, key: `preview-${kind}-${entry.id}` } : undefined;
    },
    [names, me, agent?.owner],
  );
  const promptEntry = known?.earlier !== undefined ? known.prompt : undefined;
  const openingEntry =
    known?.earlier !== undefined &&
    known.opening !== undefined &&
    known.opening.id !== promptEntry?.id
      ? known.opening
      : undefined;
  const openingRow = useMemo(() => previewRow(openingEntry, "opening"), [previewRow, openingEntry]);
  const promptRow = useMemo(() => previewRow(promptEntry, "prompt"), [previewRow, promptEntry]);
  const gapByAfter = useMemo(
    () => new Map((known?.gaps ?? []).map((gap) => [gap.after, gap] as const)),
    [known?.gaps],
  );
  const hasTopStepGap =
    promptEntry !== undefined && known?.earlier !== undefined && known.earlier > promptEntry.id;
  const earlierAction =
    promptEntry !== undefined
      ? known?.beforePrompt === undefined
        ? undefined
        : { kind: "beforePrompt" as const, through: known.beforePrompt }
      : known?.earlier === undefined
        ? undefined
        : { kind: "page" as const, through: known.earlier };
  const asks = rawAsks ?? agent?.asks;
  const isAsked =
    asks !== undefined && asks.length > 0 && access === "owner" && agent?.archivedAt === undefined;
  /** What the agent sent last, when its one question doesn't say what it is about. */
  const guess = useMemo(
    () =>
      isAsked &&
      asks.length === 1 &&
      asks[0] !== undefined &&
      asks[0].secret === undefined &&
      asks[0].connect === undefined &&
      !hasShown(asks[0])
        ? lastSent(settledRows)
        : undefined,
    [asks, isAsked, settledRows],
  );
  const askedContext = useMemo(() => {
    const now = askedNow(settledRows, isAsked ? asks : []);
    return guess === undefined ? now : { ...now, files: new Set([...now.files, guess.id]) };
  }, [asks, guess, isAsked, settledRows]);
  const lastRow = rows.at(-1);
  /** The answer that the open questions belong to: they stand under its first paragraph. */
  const leading =
    isAsked && !isOpen && lastRow?.kind === "answer" && !lastRow.writing ? lastRow : undefined;
  const waiting = useMemo(
    () =>
      (live?.queued ?? []).flatMap((message) => {
        const row = queuedRow(message, names, me);
        return row === undefined || row.kind === "call" || row.kind === "thought"
          ? []
          : [
              {
                row,
                steer: message.steer,
                isByOwner: message.source === "user" && message.author === agent?.owner,
              },
            ];
      }),
    [live?.queued, names, me, agent?.owner],
  );
  /** What the agent takes once its owner has decided on the call it waits with. */
  const behind = useMemo(
    () =>
      busy && waitingForApproval
        ? waiting.filter(({ steer, isByOwner }) => !(steer && isByOwner))
        : [],
    [busy, waitingForApproval, waiting],
  );
  const { sending, send } = useSending(id);
  const received = useMemo(
    () =>
      new Set(
        [known?.opening, known?.prompt, ...(known?.entries ?? []), ...(live?.queued ?? [])].flatMap(
          (one) => (one?.messageId === undefined ? [] : [one.messageId]),
        ),
      ),
    [known, live?.queued],
  );
  const onTheirWay = sending.filter((one) => !received.has(one.key));
  const isRoomy = useRoomy();
  const [keepsChanges, setKeepsChanges] = useState(() => localStorage.getItem(BESIDE) !== null);
  const hasPanel =
    showDesktop || showTerminal || showStarted || portal !== undefined || file !== undefined;
  const changes = useChanges(
    id,
    `${busy}:${agent?.updatedAt ?? 0}`,
    showChanges || (isRoomy && keepsChanges && !hasPanel),
  );
  const seesChanges =
    showChanges || (isRoomy && keepsChanges && !hasPanel && changedCount(changes.changes) > 0);
  const showWork = (shows: boolean) => {
    if (isRoomy) {
      setKeepsChanges(shows);
      if (shows) {
        localStorage.setItem(BESIDE, "changes");
      } else {
        localStorage.removeItem(BESIDE);
      }
    }
    const path = shows ? `/a/${id}/changes` : `/a/${id}`;
    if (location.pathname !== path) {
      go(path, isRoomy);
    }
  };

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const reached = useRef<string>(undefined);
  const scrolledTo = useRef(0);
  /** Where it was scrolled to before something covered it, such as a file on a phone. */
  const coveredAt = useRef<number>(undefined);
  const end = useRef<HTMLDivElement>(null);
  const displayed = settledEntry(known, live, false);
  const newest = fresh ? displayed : undefined;
  useEffect(() => {
    if (known) {
      liveCall.read(known.entries);
    }
  }, [known]);
  const [returnTo] = useState(() => kept(id)?.place);
  const [missing, setMissing] = useState<string>();
  const seeksEarlier =
    viewport.kind === "jumping" &&
    known !== undefined &&
    leadsTo(known, Number.parseInt(viewport.target));
  const isCovered =
    (listPending || live === undefined || (seeksEarlier && action.problem === undefined)) &&
    problem === undefined &&
    onTheirWay.length === 0;
  const { waiting: sizing, views } = useSizing(isCovered);
  const read = useEndSeen(end, isJumping || isCovered || sizing ? undefined : newest)
    ? newest
    : undefined;
  const [hasOpened, setHasOpened] = useState(false);
  const onOptimisticSeen = useCallback(() => markRead?.(id), [id, markRead]);
  useSeen(
    id,
    isMine && agent !== undefined ? read : undefined,
    agent?.unread === true,
    refresh,
    onOptimisticSeen,
  );
  const composer = useRef<ComposerActions<MessageChip>>(null);
  const [answers] = useState(() => new LiveAnswers());
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [choosingProfile, setChoosingProfile] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [showMore, setShowMore] = useState(false);
  if (showMore && !narrow) {
    setShowMore(false);
  }
  /** A press on it that the agent may not have heard of yet. */
  const [compacting, setCompacting] = useState(false);
  const laidOutFor = useRef<number | undefined>(undefined);
  const isPlaced = useRef(target !== undefined);
  /** When the chat was opened or the page came back to it, until its reader touches it. */
  const openedAt = useRef(0);
  useLayoutEffect(() => {
    openedAt.current = Date.now();
  }, []);
  useLayoutEffect(() => {
    answered.current = answersIn(rows, busy);
    const spoken = answered.current.keys.at(-1);
    const { current: was } = begun;
    // What is being written gets its own key once it is whole.
    if (
      spoken !== undefined &&
      was?.key.startsWith("live-") === true &&
      answerIn(scroller.current, was.key) === null
    ) {
      begun.current = { ...was, key: spoken };
    }
  }, [rows, busy]);
  const toEnd = useCallback(() => {
    const element = scroller.current;
    const mode = viewportRef.current;
    if (element === null || !isPinnedMode(mode)) {
      return;
    }
    if (isWrittenIn(element)) {
      return;
    }
    const top = element.getBoundingClientRect().top + underBar(element);
    const { keys, last: newest } = answered.current;
    const isNew =
      newest !== undefined && keys.indexOf(newest) > keys.indexOf(begun.current?.key ?? "");
    const within = (answer: Element) =>
      element.scrollTop + answer.getBoundingClientRect().top - top;
    const hold = (key: string, offset: number, answer: Element) => {
      begun.current = { key, offset, within: within(answer) };
      scrolledTo.current = element.scrollTop;
      setViewport(holdViewport(!nearEnd(element)));
    };
    if (isHoldingMode(mode)) {
      const { current: held } = begun;
      const answer = held === undefined ? null : answerIn(element, held.key);
      if (
        held !== undefined &&
        answer !== null &&
        !(isNew && Date.now() - openedAt.current < CATCHES_UP_MS)
      ) {
        // The reader scrolled, which the browser has not told of yet: nothing else moved the answer.
        const isScrolled =
          Math.abs(element.scrollTop - scrolledTo.current) > 1 &&
          held.within !== undefined &&
          Math.abs(within(answer) - held.within) <= 1;
        if (!isScrolled) {
          element.scrollTop = within(answer) - held.offset;
          hold(held.key, held.offset, answer);
        }
        return;
      }
    }
    const isAtAsk = isAtAskMode(mode);
    // The browser can run layout effects and ResizeObserver before delivering an upward scroll.
    if (isAtEndMode(mode) && element.scrollTop < scrolledTo.current && !nearEnd(element)) {
      return;
    }
    const answer = isNew && !isAtAsk && isPlaced.current ? answerIn(element, newest) : null;
    if (answer !== null && newest !== undefined) {
      const ask = answer.classList.contains("lead") ? askTop(element) : undefined;
      const from = ask === undefined ? startOfExchange(element, answer) : ask.top - ask.above;
      const start = element.scrollTop + from - top;
      if (start < element.scrollHeight - element.clientHeight - 1) {
        element.scrollTop = start;
        hold(newest, answer.getBoundingClientRect().top - top, answer);
        return;
      }
    }
    element.scrollTop = element.scrollHeight;
    if (!isAtAsk) {
      scrolledTo.current = element.scrollTop;
      setViewport(FOLLOWING_END);
      return;
    }
    const ask = askTop(element);
    if (ask !== undefined && ask.top < top + ask.above) {
      element.scrollTop += ask.top - top - ask.above;
    }
  }, [setViewport]);
  // It shows at the end, wherever the reader was.
  useEffect(() => {
    if (compacting) {
      setViewport(FOLLOWING_END);
      toEnd();
    }
  }, [compacting, setViewport, toEnd]);
  useEffect(() => {
    let hiddenAt: number | undefined;
    const look = () => {
      const now = Date.now();
      if (document.visibilityState === "hidden") {
        hiddenAt ??= now;
        return;
      }
      openedAt.current = now;
      const isOpenedAgain = hiddenAt !== undefined && now - hiddenAt > AWAY_MS;
      hiddenAt = undefined;
      if (isOpenedAgain && isAtEndMode(viewportRef.current)) {
        begun.current = undefined;
        toEnd();
      }
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [toEnd]);
  const wasOpen = useRef(isOpen);
  const answerAnchor = useRef<{ key: string; relTop: number } | undefined>(undefined);
  const skipNextToEnd = useRef(false);
  useLayoutEffect(() => {
    const element = scroller.current;
    const prevOpen = wasOpen.current;
    wasOpen.current = isOpen;
    if (element === null) {
      return;
    }
    const lastRow = rows.findLast((row) => row.kind !== "made");
    if (isOpen) {
      if (lastRow?.kind === "answer") {
        const node = element.querySelector<HTMLElement>(`#m${CSS.escape(lastRow.key)}`);
        if (node !== null) {
          const relTop =
            node.getBoundingClientRect().top -
            element.getBoundingClientRect().top +
            element.scrollTop;
          answerAnchor.current = { key: lastRow.key, relTop };
        }
      } else {
        answerAnchor.current = undefined;
      }
      return;
    }
    if (!prevOpen) {
      return;
    }
    const anchor = answerAnchor.current;
    answerAnchor.current = undefined;
    if (anchor === undefined) {
      return;
    }
    const node = element.querySelector<HTMLElement>(`#m${CSS.escape(anchor.key)}`);
    if (node === null) {
      return;
    }
    const nextRelTop =
      node.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    const delta = nextRelTop - anchor.relTop;
    if (Math.abs(delta) <= 2) {
      return;
    }
    const beforeScroll = element.scrollTop;
    const targetScroll = Math.max(0, beforeScroll + delta);
    element.scrollTop = targetScroll;
    const absorbed = element.scrollTop - beforeScroll;
    const remaining = delta - absorbed;
    if (Math.abs(remaining) > 2 && !prefersReducedMotion()) {
      const clamped = Math.max(-140, Math.min(140, -remaining));
      const nodes: Array<Element> = [];
      let cursor: Element | null = node;
      while (cursor !== null) {
        nodes.push(cursor);
        cursor = cursor.nextElementSibling;
      }
      for (const item of nodes) {
        item.animate([{ translate: `0 ${clamped}px` }, { translate: "0 0" }], {
          duration: 260,
          easing: "cubic-bezier(0.25, 1, 0.5, 1)",
          fill: "backwards",
        });
      }
    }
    const viewBottom = element.getBoundingClientRect().bottom;
    if (
      !isHoldingMode(viewportRef.current) &&
      node.getBoundingClientRect().bottom > viewBottom + AT_END
    ) {
      setViewport(detachViewport(isAwayMode(viewportRef.current)));
      skipNextToEnd.current = true;
    }
  }, [isOpen, rows, setViewport]);
  const leaveAsk = () => {
    openedAt.current = 0;
    const element = scroller.current;
    setViewport(onViewportLeaveAsk(viewportRef.current, element !== null && nearEnd(element)));
  };
  const leadingKey = leading?.key;
  useLayoutEffect(() => {
    const next = onViewportLeadingAsk(viewportRef.current, leadingKey !== undefined);
    setViewport(next);
    if (isAtAskMode(next)) {
      toEnd();
    }
  }, [leadingKey, setViewport, toEnd]);
  useLayoutEffect(() => {
    if (skipNextToEnd.current) {
      skipNextToEnd.current = false;
      return;
    }
    toEnd();
  }, [toEnd, rows, onTheirWay.length]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return undefined;
    }
    const save = () => {
      if (element.clientHeight === 0 || element.querySelector(".rows[data-cover]") !== null) {
        return;
      }
      if (isPinnedMode(viewportRef.current)) {
        const isAtEnd = isAtEndMode(viewportRef.current);
        setPlace(
          id,
          isAtEnd ? { row: undefined, top: element.scrollTop, endedAt: Date.now() } : undefined,
        );
        return;
      }
      const top = element.getBoundingClientRect().top + underBar(element);
      const anchor = [...element.querySelectorAll<HTMLElement>(".rows > [id^=m]")].find(
        (row) => row.getBoundingClientRect().bottom > top,
      );
      setPlace(id, {
        row: anchor?.id,
        top: anchor === undefined ? element.scrollTop : anchor.getBoundingClientRect().top - top,
      });
    };
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [id]);
  // The list, which knows what is unread, may be read after the chat.
  const [wasUnread, setWasUnread] = useState(agent && agent.unread === true);
  if (wasUnread === undefined && agent !== undefined) {
    setWasUnread(agent.unread === true);
  }
  useLayoutEffect(() => {
    const element = scroller.current;
    if (
      isPlaced.current ||
      known === undefined ||
      element === null ||
      element.clientHeight === 0 ||
      wasUnread === undefined ||
      isCovered ||
      views.hasPending()
    ) {
      return;
    }
    isPlaced.current = true;
    const top = element.getBoundingClientRect().top + underBar(element);
    const goTo = (start: number, above = ABOVE_ANSWER) => {
      setViewport(detachViewport());
      element.scrollTop += start - top - above;
    };
    const isSame =
      returnTo !== undefined && !wasUnread && returnTo.through === known.entries.at(-1)?.id;
    if (isSame && returnTo.endedAt !== undefined) {
      if (Date.now() - returnTo.endedAt < AWAY_MS) {
        passLast();
      }
    } else if (isSame) {
      const anchor =
        returnTo.row === undefined ? null : element.querySelector(`#${CSS.escape(returnTo.row)}`);
      if (returnTo.row === undefined || anchor !== null) {
        if (anchor === null) {
          element.scrollTop = returnTo.top;
        } else {
          goTo(anchor.getBoundingClientRect().top, returnTo.top);
        }
        setViewport(
          detachViewport(element.scrollHeight - element.scrollTop - element.clientHeight > AT_END),
        );
        return;
      }
    }
    const ask = askTop(element);
    if (isAtAskMode(viewportRef.current)) {
      toEnd();
      return;
    }
    if (ask !== undefined) {
      if (ask.top < top + ask.above) {
        goTo(ask.top, ask.above);
      }
      return;
    }
    toEnd();
  }, [
    known,
    passLast,
    returnTo,
    rows,
    setViewport,
    toEnd,
    wasUnread,
    isCovered,
    seesChanges,
    hasPanel,
    sizing,
    views,
  ]);
  const { run } = action;
  useLayoutEffect(() => {
    if (target === undefined || target === reached.current) {
      reached.current = target;
      return;
    }
    if (known === undefined || live === undefined || listPending || views.hasPending()) {
      return;
    }
    const { earlier: through } = known;
    const targetId = Number.parseInt(target);
    const element = scroller.current?.querySelector(`#m${CSS.escape(target)}`) ?? null;
    if (element === null && !fresh) {
      return;
    }
    if (element === null) {
      const gap = known.gaps?.find((one) => targetId > one.after && targetId <= one.through);
      if (gap !== undefined) {
        void run(() => earlierSteps(gap.through, gap));
        return;
      }
      const { beforePrompt } = known;
      if (known.prompt !== undefined && beforePrompt !== undefined && targetId < known.prompt.id) {
        void run(() => earlierBeforePrompt(beforePrompt));
        return;
      }
      if (
        known.prompt !== undefined &&
        through !== undefined &&
        targetId >= known.prompt.id &&
        targetId <= through
      ) {
        void run(() => earlierSteps(through));
        return;
      }
      if (through !== undefined && through >= targetId) {
        void run(() => earlier(through));
        return;
      }
    }
    reached.current = target;
    setArrived(target);
    setMissing(element === null ? target : undefined);
    setViewport(onViewportJumpSettled(element !== null));
    if (element === null) {
      toEnd();
    } else {
      element.scrollIntoView({ block: "center" });
    }
  }, [
    target,
    known,
    live,
    earlier,
    earlierBeforePrompt,
    earlierSteps,
    run,
    setViewport,
    toEnd,
    fresh,
    listPending,
    sizing,
    views,
  ]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (
      hasOpened ||
      views.hasPending() ||
      isCovered ||
      isJumping ||
      element === null ||
      element.clientHeight === 0
    ) {
      return;
    }
    setHasOpened(true);
  }, [hasOpened, isCovered, isJumping, seesChanges, hasPanel, sizing, views]);
  useEffect(() => {
    const resized = new ResizeObserver((changes) => {
      const view = scroller.current;
      const viewport = changes.find((change) => change.target === view);
      if (viewport !== undefined) {
        laidOutFor.current = viewport.target.clientHeight;
        if (isHoldingMode(viewportRef.current)) {
          scrolledTo.current = viewport.target.scrollTop;
        }
        setRoomForArrow(viewport.contentRect.height >= TO_END_SPACE);
      }
      if (view?.clientHeight === 0) {
        coveredAt.current ??= isAtEndMode(viewportRef.current) ? undefined : scrolledTo.current;
        return;
      }
      if (view !== null && coveredAt.current !== undefined) {
        view.scrollTop = coveredAt.current;
        coveredAt.current = undefined;
        return;
      }
      // What someone writes in moves its cursor down, not the page up.
      const isWritten =
        document.activeElement?.closest("[contenteditable], textarea") !== null &&
        content.current?.contains(document.activeElement) === true;
      if (!isWritten || viewport !== undefined) {
        toEnd();
      }
      const element = scroller.current;
      if (element !== null) {
        setViewport(onViewportResizeNearEnd(viewportRef.current, nearEnd(element)));
      }
    });
    for (const element of [scroller.current, content.current]) {
      if (element !== null) {
        resized.observe(element);
      }
    }
    return () => resized.disconnect();
  }, [setViewport, toEnd]);

  const whole = useCallback(
    (entries: ReadonlyArray<number>) => Promise.all(entries.map((entry) => api.entry(id, entry))),
    [id],
  );
  const loadKeepingScroll = (work: () => Promise<void>) => {
    const element = scroller.current;
    const fromEnd = element === null ? 0 : element.scrollHeight - element.scrollTop;
    void action.run(async () => {
      await work();
      requestAnimationFrame(() => {
        if (element !== null) {
          element.scrollTop = element.scrollHeight - fromEnd;
        }
      });
    });
  };
  const loadEarlier = () => {
    if (earlierAction === undefined) {
      return;
    }
    loadKeepingScroll(() =>
      earlierAction.kind === "beforePrompt"
        ? earlierBeforePrompt(earlierAction.through)
        : earlier(earlierAction.through),
    );
  };
  const loadEarlierSteps = (through: number, gap?: TimelineGap) => {
    loadKeepingScroll(() => earlierSteps(through, gap));
  };
  const stayAtPreview = () => {
    setViewport(detachViewport(isAwayMode(viewportRef.current)));
  };
  const act = (work: () => Promise<void>) => void action.run(work);

  /** Ends the run. What the agent had not read comes back to the box. */
  const abort = async (keys?: ReadonlyArray<string>) => {
    for (const unread of (await api.abort(id, keys)).toReversed()) {
      returnToDraft(id, toWrite(unread));
    }
  };
  const stop = async () => {
    await stopNow(id, abort, abort);
    void refresh();
  };

  const usual = models?.default;
  const model = live?.model ?? agent?.model ?? usual?.model ?? "";
  const thinking = live?.thinking ?? usual?.thinking ?? "";
  const current = { model, thinking, speed: live?.speed ?? "standard" } satisfies Choice;
  const [selection, setSelection] = useState<ChatChoice>(() => initialChoice(current));
  const observed = observedChoice(selection, current);
  if (observed !== selection) {
    setSelection(observed);
  }
  const choice = showingChoice(observed);
  const saving = isSavingChoice(observed);
  const failed = failedChoice(observed);
  const pin = usePin(id, agent?.pinned === true, writes, report);
  const saves = useRef(Promise.resolve());
  const configure = (next: Choice) => {
    setSelection((state) => queueChoice(state, next));
    saves.current = saves.current
      .then(async () => {
        setSelection((state) => sendingChoice(state, next));
        try {
          await api.settings(id, next);
        } catch (error) {
          const failure = problemOf(error);
          setSelection((state) => answeredChoice(state, next, failure));
          return;
        }
        setSelection((state) => answeredChoice(state, next));
        if (models !== undefined && next.model !== choice.model) {
          rememberChoice(models, next);
        }
      })
      .catch((error: unknown) => report(problemOf(error)));
  };
  const savingInDock = narrow && !showMore && saving;
  const modelNotice = failed !== undefined && (
    <Notice
      problem={{
        ...failed.problem,
        text: `Couldn’t save ${modelName(failed.choice.model)} · ${failed.choice.thinking} · ${failed.choice.speed}. ${failed.problem.text}`,
      }}
      retry={() => configure(failed.choice)}
    />
  );
  const picks = { agents, value: choice, onChange: configure, saving };
  // A summary starts the context over; its size is known with the next answer.
  const measured = useMemo(
    () =>
      known?.entries.findLast(
        (entry) =>
          entry.context !== undefined || entry.role === "summary" || entry.role === "reset",
      ),
    [known],
  );
  const quote = useCallback((text: string) => {
    const chip = {
      kind: "quote" as const,
      id: `quote:${crypto.randomUUID()}`,
      label: plainWords(text).slice(0, 80),
      text,
    };
    composer.current?.insert(chip, { space: true });
    composer.current?.focus();
  }, []);

  const change = useCallback(({ question, answer }: Answered) => {
    composer.current?.insert(`Not “${answer}” to “${question}”, but: `, { space: true });
    composer.current?.focus();
  }, []);

  const sayMore = ({ id: ask, question, option }: AboutAsk) => {
    answers.begin({ kind: "reply", id: `reply:${ask}`, label: option, question, option });
    composer.current?.focus();
  };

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

  const fileComments: FileComments = {
    message: answers,
    add: (chip) => composer.current?.insert(chip, { space: true }),
    toMessage: isRoomy
      ? undefined
      : () => {
          backTo(`/a/${id}`);
          composer.current?.focus();
        },
  };

  const files = useCallback(() => api.files(id), [id]);
  const archived = agent?.archivedAt !== undefined;
  const plan = useMemo(
    () => (agent === undefined ? undefined : archivePlan(agents, agent, busy)),
    [agent, agents, busy],
  );
  const putAway = useAskArchive();
  const bringBack = useBringBack(agents);
  const family = useMemo(() => familyIn(agents, id), [agents, id]);
  const leaveTo = (next: string) => {
    if (narrow) {
      toPlace();
    } else {
      go(next, true);
    }
  };
  const archive = async () => {
    const next = pathAfter(family.map((one) => one.id));
    const isInOtherOrder = narrow && ["scheduled", "archive"].includes(lastPlace());
    if (plan !== undefined) {
      putAway([plan], () => (isInOtherOrder || next === "/" ? leaveTo(next) : backTo(next)));
    }
  };
  const archiveLabel = archived ? "Restore" : "Archive";
  const isHideable = currentHead(agents, id) !== undefined;
  const isHidden = agent !== undefined && isPutOffIn(agents, agent);
  const laterItem = isHidden
    ? { name: "later", label: "Move back to Threads", run: () => bringBack.show(id) }
    : {
        name: "later",
        label: "Later…",
        run: async () => {
          const next = pathAfter();
          askLater({ id, name: agent?.name ?? "this agent" }, () => leaveTo(next));
        },
      };
  const usageItem = {
    name: "usage",
    label: "Tokens and cost",
    run: async () => setShowUsage(true),
  };
  const compact = async () => {
    setCompacting(true);
    try {
      await api.compact(id);
      void refresh();
    } finally {
      setCompacting(false);
    }
  };
  const ownItems = [
    { name: "rename", label: "Rename", run: async () => setRenaming(true) },
    ...(hasOthers(workspace) || agent?.sharing !== undefined
      ? [{ name: "share", label: sharingLabel(agent?.sharing), run: async () => setSharing(true) }]
      : []),
    {
      name: "move",
      label: agent?.project === undefined ? "Add to project" : "Move to another project",
      run: async () => setMoving(true),
    },
    ...(archived || agent?.target?.startsWith("runner:") === true
      ? []
      : [{ name: "profile", label: "Chrome profile", run: async () => setChoosingProfile(true) }]),
    ...(archived
      ? []
      : [
          {
            name: "pin",
            label: pin.pinned ? "Unpin" : "Pin",
            run: () => pin.set(!pin.pinned),
          },
        ]),
    ...(archived || busy || agent?.saidThrough === undefined
      ? []
      : [
          {
            name: "unread",
            label: "Mark as unread",
            run: async () => {
              const next = pathAfter();
              const from = location.href;
              await writes.seen(id, 0);
              if (location.href === from) {
                leaveTo(next);
              }
            },
          },
        ]),
    usageItem,
    ...(busy || archived
      ? []
      : [{ name: "compact", label: "Compact the conversation", run: compact }]),
    ...(plan?.busy && !archived
      ? [
          {
            name: "stop",
            label: stopLabel(plan.below),
            run: async () => {
              const { stopped, ends, warnings } = await stopNow(id, () => api.stopTree(id), abort);
              void refresh();
              const count = stopped?.length ?? plan.below + 1;
              const loss = lossOf(ends ?? plan.ends);
              const text = `${count === 1 ? "Stopped" : `Stopped ${count} agents`}${loss ? ` · Ended ${loss}` : ""}`;
              report(
                warnings?.length
                  ? { text: `${text}. ${warnings.join(" · ")}`, signedOut: false }
                  : text,
              );
            },
          },
        ]
      : []),
    ...(isHideable ? [laterItem] : []),
    ...(archived ? [{ name: "restore", label: "Restore", run: () => bringBack.restore(id) }] : []),
    ...(archived ? [] : [{ name: "archive", label: "Archive", run: archive }]),
  ];
  const items = isMine ? ownItems : [usageItem];
  // Work of its own is stopped from the message box.
  const stopItem =
    plan === undefined || plan.below === 0
      ? undefined
      : ownItems.find(({ name }) => name === "stop");
  const isRunnerAgent = agent?.target?.startsWith("runner:") === true;
  /** A sandbox of its own, with a desktop and a shell to open. */
  const hasDesktop = agent !== undefined && isMine && !archived && !isRunnerAgent;
  const commands = items.map((item) => ({
    ...item,
    run: item.name === "pin" ? pin.toggle : () => act(item.run),
  }));
  const asked = {
    ...approvals,
    waiting: approvals.waiting.filter((approval) => approval.agentId === id),
  };
  const project = isMine ? agent?.project : undefined;
  const nodes = useMemo(() => nodesOf(agents), [agents]);
  const ownNode = nodes.get(id);
  const started = useMemo(() => ownNode?.children.flatMap(familyOf) ?? [], [ownNode]);
  useOffered([
    ...commands,
    ...(agent === undefined || !isMine
      ? []
      : [
          {
            name: "new-here",
            label:
              project === undefined ? "New agent in no project" : `New agent in ${project.name}`,
            run: () => go(newIn(project?.id)),
          },
        ]),
    {
      name: "changes",
      label: seesChanges ? "Hide the files" : "Show the files",
      run: () => showWork(!seesChanges),
    },
    ...(access === "view"
      ? []
      : [{ name: "reply", label: "Write a message", run: () => composer.current?.focus() }]),
    ...(hasDesktop
      ? [
          { name: "desktop", label: "Show the desktop", run: () => go(`/a/${id}/desktop`) },
          { name: "terminal", label: "Open a terminal", run: () => go(`/a/${id}/terminal`) },
        ]
      : []),
    ...(started.length === 0
      ? []
      : [{ name: "started", label: "Show its agents", run: () => go(startedPath(id)) }]),
  ]);
  const parent = parentOf(agents, id);
  const tracked = useMemo(() => {
    const node = nodes.get(id);
    return node === undefined ? [] : trackedOf(landingsOf(familyOf(node)));
  }, [nodes, id]);
  const news = useMemo(() => withNews(agents, id), [agents, id]);
  const children = nodes.get(id)?.children;
  const isLanded = landedOf(landingsOf(family))?.over === true;
  const post = (
    { text, files, brings, key, ready, written }: Sent,
    steer: boolean,
    sendsDraft: boolean,
    suggestedFor?: number,
  ) => {
    setViewport(FOLLOWING_END);
    onLiveBusy?.(true);
    const reply = onReply?.(id);
    // A yes that could still be taken back counts before the words that follow it.
    const decided = Promise.all(
      asked.waiting
        .map(callOf)
        .filter((call) => presses.has(call))
        .map(sendNow),
    );
    const bodyWith = (ids: Array<string>) => ({
      text,
      files: ids,
      steer,
      id: key,
      sendsDraft,
      ...(sendsDraft && { draftRevision: draftRevision(id) }),
      ...(suggestedFor !== undefined && { suggestedFor }),
    });
    const holdNow = (message: Message) =>
      hold({
        kind: "message",
        key,
        agent: id,
        written: message,
        body: bodyWith(uploadedIn(message)),
      });
    const signal = written === undefined ? undefined : holdNow(written);
    const deliver = async (waits: HearWaits) => {
      const tell: HearWaits = (why) => {
        waits(why);
        if (why !== undefined) {
          reply?.failed();
          onLiveBusy?.(undefined);
        }
      };
      try {
        const [uploadedIds] = await Promise.all([
          files?.(tell),
          ready,
          decided,
          sendPicked(id, isAsked ? asks : []),
        ]);
        const ids = uploadedIds ?? [];
        const body = bodyWith(ids);
        const ask = (attempt?: AbortSignal) => api.send(id, body, attempt);
        if (written === undefined) {
          await ask();
        } else {
          signal?.throwIfAborted();
          holdNow(withArrived(written));
          await sendHeld(key, ask, tell);
        }
      } catch (error) {
        letGo(key, signal?.reason ?? error);
        reply?.failed();
        onLiveBusy?.(reportedBusy);
        throw error;
      }
      if (reply === undefined) {
        void refresh();
      } else {
        reply.delivered();
      }
    };
    return send({ key, text, brings }, deliver, signal);
  };
  const orReport = async (sent: Promise<void>) => {
    try {
      await sent;
    } catch (error) {
      if (scroller.current === null && !wasTakenBack(error)) {
        const { text, signedOut } = problemOf(error);
        report({
          text: `Your message to ${agent?.name ?? "an agent"} wasn’t sent: ${asSentence(text)} It’s back in that chat’s message box.`,
          signedOut,
          opens: `/a/${id}`,
        });
      }
      throw error;
    }
  };
  const retry = async () => {
    setViewport(FOLLOWING_END);
    onLiveBusy?.(true);
    const reply = onReply?.(id);
    try {
      await api.retry(id);
      reply?.delivered();
    } catch (error) {
      reply?.failed();
      onLiveBusy?.(reportedBusy);
      throw error;
    }
  };
  const chosen = models?.models.find((one) => one.id === choice.model);
  const measuredModel = models?.models.find((one) => one.id === (measured?.model ?? model));
  const figures = {
    context: measured?.context,
    cached: measured?.cached,
    size: measuredModel?.compactsAt ?? measuredModel?.contextWindow,
    spent: agent?.usageCost ?? 0,
    onUsage: () => {
      setShowMore(false);
      setShowUsage(true);
    },
  };
  const readPlan = usePlan(choice.model, busy);
  const subscription = isMine ? readPlan : undefined;
  const facts =
    models === undefined || live === undefined
      ? undefined
      : figureLine(chosen?.name ?? modelName(choice.model), choice.thinking, figures, choice.speed);
  const pickers =
    !narrow &&
    (models === undefined || live === undefined ? (
      <span aria-hidden="true" className="figures" />
    ) : (
      <>
        {isMine ? (
          <ModelPicker models={models.models} {...picks} />
        ) : (
          <span className="quiet">{modelName(choice.model)}</span>
        )}
        <Figures {...figures} />
      </>
    ));
  const move =
    agent === undefined
      ? undefined
      : moveOf(busy && agent.status !== "running" ? { ...agent, status: "running" } : agent);
  const { keeps, endSchedule, endWatch } = useEndings(id);
  const watches = (agent?.watches ?? []).filter(keeps);
  const once = (agent?.schedules ?? []).filter((row) => "once" in row.time && keeps(row.id));
  const awaited =
    busy || agent === undefined || agent.needsYou !== undefined
      ? { watches: [], schedules: [] }
      : awaitedBy({ watches, schedules: once });
  // On a phone the chat is one of them; beside it, on a wide screen, they are what else there is.
  const hasFiles = !isRunnerAgent || seesChanges;
  const tabs: Array<PanelTab> = [
    ...(isRoomy
      ? []
      : [
          {
            key: "chat",
            label: "Chat",
            icon: <ChatIcon />,
            isOpen: !seesChanges && !hasPanel,
            open: () => showInstead(`/a/${id}`),
          },
        ]),
    ...(hasFiles
      ? [
          {
            key: "changes",
            label: "Files",
            icon: isRoomy ? undefined : <FilesIcon />,
            isOpen: seesChanges,
            open: () => (isRoomy ? showWork(true) : showInstead(`/a/${id}/changes`)),
          },
        ]
      : []),
    ...(hasDesktop
      ? [
          {
            key: "desktop",
            label: "Desktop",
            icon: isRoomy ? undefined : <DesktopIcon />,
            isOpen: showDesktop,
            open: () => (isRoomy ? go : showInstead)(`/a/${id}/desktop`),
          },
          {
            key: "terminal",
            label: "Terminal",
            icon: isRoomy ? undefined : <TerminalIcon />,
            isOpen: showTerminal,
            open: () => (isRoomy ? go : showInstead)(`/a/${id}/terminal`),
          },
        ]
      : []),
    ...(isRoomy && started.length > 0
      ? [
          {
            key: "started",
            label: "Agents",
            isOpen: showStarted,
            open: () => go(startedPath(id)),
          },
        ]
      : []),
    ...(isMine && isRoomy ? (agent?.portals ?? []) : []).map(({ port, title }) => ({
      key: `portal-${port}`,
      label: title,
      isOpen: portal === port,
      open: () => go(`/a/${id}/portal/${port}`),
    })),
  ];
  const shownRows = useMemo(
    () =>
      rows.flatMap<(typeof rows)[number]>((row) => (row.kind === "made" ? previewRows(row) : row)),
    [rows],
  );
  const newestRow = shownRows.findLastIndex((row) => row.kind !== "made");
  const lastKind = shownRows[newestRow]?.kind;
  const isRetrying = busy && (live?.retry !== undefined || lastKind === "error");
  const waitsToRetry = busy && live?.retry !== undefined;
  const hasFailed = !busy && live?.failure !== undefined && live.failure.reason !== "aborted";
  const canRetry =
    access !== "view" &&
    onTheirWay.length === 0 &&
    (waitsToRetry || (hasFailed && live.failure?.reason !== "nothing_to_answer"));
  const isCompacting = compacting || live?.compacting === true;
  const stale = !fresh && live !== undefined;
  const [wasCovered] = useState(isCovered);
  const isBehind = useLasting(stale && problem === undefined, BEHIND_MS);
  const waitsForOwner = waitingForApproval && !isMine;
  const showsWorking =
    waitsForOwner ||
    isCompacting ||
    (busy &&
      !isRetrying &&
      (lastKind !== "steps" || (live?.tools.length === 0 && live.partial.length === 0)));
  const workingLabel = showsWorking
    ? isCompacting
      ? "Compacting the conversation…"
      : waitsForOwner
        ? `Waiting for ${ownerName} to decide`
        : "Working…"
    : undefined;
  const toEndPresence = usePresence(hasMore, TO_END_EXIT_MS);
  const hasAgent = agent !== undefined;
  const portalTitle =
    portal === undefined ? undefined : agent?.portals?.find(({ port }) => port === portal)?.title;
  const activePanel: ActivePanel | undefined = useMemo(
    () =>
      seesChanges
        ? { kind: "changes" }
        : showStarted && hasAgent
          ? { kind: "started" }
          : showDesktop && hasAgent
            ? { kind: "desktop" }
            : showTerminal && hasAgent
              ? { kind: "terminal" }
              : portal !== undefined && hasAgent
                ? { kind: "portal", port: portal, title: portalTitle }
                : file !== undefined && hasAgent
                  ? { kind: "file", file }
                  : hasPanel && listPending
                    ? { kind: "pending" }
                    : undefined,
    [
      seesChanges,
      showDesktop,
      showTerminal,
      showStarted,
      portal,
      file,
      hasAgent,
      portalTitle,
      hasPanel,
      listPending,
    ],
  );
  const seesPanel = activePanel !== undefined;
  const panelPresence = usePresence(seesPanel && isRoomy, PANEL_EXIT_MS);
  const renderedPanel = useRetained(activePanel, seesPanel || (isRoomy && panelPresence.mounted));
  const supersededViews = useMemo(() => supersededUiViews(settledRows), [settledRows]);
  const lastDesktop = useMemo(() => newestDesktop(settledRows), [settledRows]);
  // An open picture of it keeps the machine up, so a chat that rests holds none.
  const liveDesktop = hasDesktop && busy && !seesPanel ? lastDesktop : undefined;
  const goOn =
    access === "view"
      ? undefined
      : ({ title }: AgentTopic) => {
          setShowMore(false);
          composer.current?.insert(`Back to ${title}: `, { space: false });
          composer.current?.focus();
        };
  return (
    <div className="agent" data-beside={seesPanel ? "" : undefined}>
      <section className="chat" aria-label={agent?.name ?? "Agent"}>
        <header className="bar" data-pending={listPending ? "" : undefined}>
          <button
            type="button"
            className="icon only-narrow"
            aria-label={news.length === 0 ? "All agents" : `All agents, ${news.length} with news`}
            onClick={() => back(placePath())}
          >
            <BackIcon />
            {news.length > 0 && <span className="dot" />}
          </button>
          <div className="title">
            {!narrow && parent !== undefined && (
              <AgentLink agent={parent.id}>{parent.name}</AgentLink>
            )}
            <h1>{agent?.name ?? "Agent"}</h1>
            {!narrow && move !== undefined && (
              <p className="under move" data-state={move.state}>
                <span key={move.state} className="move-text">
                  {moveLine(move)}
                </span>
              </p>
            )}
          </div>
          {narrow && agent !== undefined && <Views tabs={tabs} />}
          <div className="tools">
            {isMine && !narrow && (
              <PlanRing
                plan={subscription}
                context={`${percentText(shareOf(figures))} full`}
                onUsage={figures.onUsage}
              />
            )}
            {!narrow && agent !== undefined && (
              <button
                type="button"
                className="icon"
                aria-label={seesChanges ? "Close files" : "Files"}
                title={seesChanges ? "Close files" : "Files"}
                onClick={() => showWork(!seesChanges)}
              >
                <FilesIcon />
              </button>
            )}
            {hasDesktop && !narrow && (
              <button
                type="button"
                className="icon"
                aria-label={showDesktop ? "Close desktop" : "Desktop"}
                title={showDesktop ? "Close desktop" : "Desktop"}
                onClick={() => (showDesktop ? backTo(`/a/${id}`) : go(`/a/${id}/desktop`))}
              >
                <DesktopIcon />
              </button>
            )}
            {hasDesktop && !narrow && (
              <button
                type="button"
                className="icon"
                aria-label={showTerminal ? "Close terminal" : "Terminal"}
                title={showTerminal ? "Close terminal" : "Terminal"}
                onClick={() => (showTerminal ? backTo(`/a/${id}`) : go(`/a/${id}/terminal`))}
              >
                <TerminalIcon />
              </button>
            )}
            {isMine && !narrow && !archived && agent !== undefined && (
              <button
                type="button"
                className="icon"
                data-pinned={pin.pinned ? "" : undefined}
                aria-label={pin.pinned ? "Unpin" : "Pin"}
                title={pin.pinned ? "Unpin" : "Pin"}
                onClick={pin.toggle}
              >
                {pin.pinned ? <PinnedIcon /> : <KeepIcon />}
              </button>
            )}
            {isMine && agent !== undefined && (
              <button
                type="button"
                className="icon"
                aria-label={archiveLabel}
                title={archiveLabel}
                disabled={action.pending}
                onClick={() => (archived ? act(() => bringBack.restore(id)) : void archive())}
              >
                {archived ? <UnarchiveIcon /> : <ArchiveIcon />}
              </button>
            )}
            {narrow ? (
              <button
                type="button"
                className={action.pending ? "icon" : "icon ring"}
                aria-busy={action.pending || undefined}
                data-low={subscription === undefined ? undefined : lowOf(subscription.left)}
                aria-label="More"
                aria-description={[agent?.name, move && moveLine(move), facts, subscription?.says]
                  .filter(Boolean)
                  .join(", ")}
                aria-haspopup="dialog"
                aria-expanded={showMore}
                onClick={() => setShowMore(true)}
              >
                {action.pending ? (
                  <LookingCloud />
                ) : (
                  <>
                    {subscription !== undefined && <Arc left={subscription.left} />}
                    <MoreIcon />
                  </>
                )}
              </button>
            ) : (
              <Menu pending={action.pending} items={items} act={act} />
            )}
          </div>
        </header>
        {!narrow && <Topics topics={agent?.topics} onGoOn={goOn} />}
        <div
          ref={scroller}
          className="scroll"
          onPointerDown={leaveAsk}
          onWheel={leaveAsk}
          onKeyDown={leaveAsk}
          onScroll={(event) => {
            const element = event.currentTarget;
            // Safari tells of a scroll to the top once the view is covered.
            if (element.clientHeight === 0 || coveredAt.current !== undefined) {
              return;
            }
            // iOS tells of the scroll that its own layout made for the keyboard before any observer hears of the new height.
            if (element.clientHeight !== laidOutFor.current && isPinnedMode(viewportRef.current)) {
              scrolledTo.current = element.scrollTop;
              // No observer hears of a height that is back to what it was before the next frame.
              toEnd();
              return;
            }
            if (isHoldingMode(viewportRef.current) && element.scrollTop === scrolledTo.current) {
              return;
            }
            // What loads can push the end away before the browser tells of an earlier scroll; only one upwards leaves it.
            const wentUp = element.scrollTop < scrolledTo.current;
            scrolledTo.current = element.scrollTop;
            setViewport(
              onViewportScroll(viewportRef.current, {
                nearEnd: nearEnd(element),
                wentUp,
                showsQuestionButtons: showsButtons(element.querySelector(".questions"), element),
              }),
            );
          }}
        >
          {needsDragStrip && <DragStrip />}
          <div
            ref={content}
            className="rows"
            data-cover={isCovered ? "" : undefined}
            data-sizing={sizing && !isCovered ? "" : undefined}
            inert={sizing && !isCovered}
            data-uncovered={wasCovered && !isCovered ? "" : undefined}
          >
            {openingRow !== undefined && (
              <div
                className="earlier-preview"
                data-kind="opening"
                data-agent={openingRow.agent !== undefined ? "" : undefined}
              >
                <span className="quiet earlier-label">Started this chat</span>
                <AgentsContext value={agents}>
                  <AgentIdsContext value={ids}>
                    <AskedContext value={askedContext}>
                      {openingRow.agent !== undefined ? (
                        <ChatRow
                          row={openingRow}
                          agent={id}
                          reader={reader}
                          onQuote={undefined}
                          onChange={undefined}
                          going={false}
                          whole={whole}
                          target={undefined}
                        />
                      ) : (
                        <Clipped compact onToggle={stayAtPreview}>
                          <ChatRow
                            row={openingRow}
                            agent={id}
                            reader={reader}
                            onQuote={undefined}
                            onChange={undefined}
                            going={false}
                            whole={whole}
                            target={undefined}
                          />
                        </Clipped>
                      )}
                    </AskedContext>
                  </AgentIdsContext>
                </AgentsContext>
              </div>
            )}
            {earlierAction !== undefined &&
              (openingRow !== undefined ? (
                <div className="earlier-divider">
                  <button
                    type="button"
                    className="plain"
                    disabled={action.pending}
                    onClick={loadEarlier}
                  >
                    Show earlier messages
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="plain"
                  disabled={action.pending}
                  onClick={loadEarlier}
                >
                  Show earlier messages
                </button>
              ))}
            {promptRow !== undefined && (
              <div
                className="earlier-preview"
                data-kind="prompt"
                data-agent={promptRow.agent !== undefined ? "" : undefined}
              >
                <AgentsContext value={agents}>
                  <AgentIdsContext value={ids}>
                    <AskedContext value={askedContext}>
                      {promptRow.agent !== undefined ? (
                        <ChatRow
                          row={promptRow}
                          agent={id}
                          reader={reader}
                          onQuote={undefined}
                          onChange={undefined}
                          going={false}
                          whole={whole}
                          target={undefined}
                        />
                      ) : (
                        <Clipped onToggle={stayAtPreview}>
                          <ChatRow
                            row={promptRow}
                            agent={id}
                            reader={reader}
                            onQuote={undefined}
                            onChange={undefined}
                            going={false}
                            whole={whole}
                            target={undefined}
                          />
                        </Clipped>
                      )}
                    </AskedContext>
                  </AgentIdsContext>
                </AgentsContext>
              </div>
            )}
            {hasTopStepGap && rows[0]?.kind !== "turn" && known?.earlier !== undefined && (
              <button
                type="button"
                className="plain earlier-steps"
                disabled={action.pending}
                onClick={() => known.earlier !== undefined && loadEarlierSteps(known.earlier)}
              >
                Show earlier steps
              </button>
            )}
            {isCovered &&
              (!listPending || narrow) &&
              (seeksEarlier ? (
                <div className="cover" role="status" aria-label="Finding the linked message">
                  <LookingCloud />
                </div>
              ) : (
                <ChatCover name={agent?.name} line={move && moveLine(move)} />
              ))}
            <Sizing value={hasOpened ? undefined : views.hold}>
              <LiveAnswersContext value={access === "view" ? undefined : answers}>
                <SharedAgentContext value={agent?.access !== undefined}>
                  <AgentsContext value={agents}>
                    <AgentIdsContext value={ids}>
                      <AskedContext value={askedContext}>
                        <NodesContext value={nodes}>
                          <LiveDesktopContext value={liveDesktop}>
                            <SupersededViewsContext value={supersededViews}>
                              {shownRows.map((row, index) => {
                                const promotedGap =
                                  row.kind === "turn" && row.key.startsWith("turn-")
                                    ? gapByAfter.get(Number(row.key.slice(5)))
                                    : undefined;
                                const stepLoader =
                                  index === 0 &&
                                  hasTopStepGap &&
                                  row.kind === "turn" &&
                                  known?.earlier !== undefined
                                    ? () =>
                                        known.earlier !== undefined &&
                                        loadEarlierSteps(known.earlier)
                                    : promotedGap !== undefined
                                      ? () => loadEarlierSteps(promotedGap.through, promotedGap)
                                      : undefined;
                                const trailingGap =
                                  row.kind === "message" && shownRows[index + 1]?.kind !== "turn"
                                    ? gapByAfter.get(row.entry)
                                    : undefined;
                                return (
                                  <Fragment key={row.key}>
                                    <ChatRow
                                      row={row}
                                      agent={id}
                                      reader={reader}
                                      onQuote={access === "view" ? undefined : quote}
                                      onChange={access === "view" ? undefined : change}
                                      going={busy && index === newestRow}
                                      whole={whole}
                                      target={target}
                                      part={row === leading ? "lead" : undefined}
                                      earlierSteps={stepLoader}
                                      earlierPending={action.pending}
                                      {...(index === newestRow && !busy && { landings: tracked })}
                                    />
                                    {trailingGap !== undefined && (
                                      <button
                                        type="button"
                                        className="plain earlier-steps"
                                        disabled={action.pending}
                                        onClick={() =>
                                          loadEarlierSteps(trailingGap.through, trailingGap)
                                        }
                                      >
                                        Show earlier steps
                                      </button>
                                    )}
                                  </Fragment>
                                );
                              })}
                            </SupersededViewsContext>
                          </LiveDesktopContext>
                        </NodesContext>
                      </AskedContext>
                    </AgentIdsContext>
                  </AgentsContext>
                </SharedAgentContext>
              </LiveAnswersContext>
              <ApprovalCards approvals={asked} />
              {agent !== undefined && !archived && (
                <Questions
                  agent={rawAsks === undefined ? agent : { ...agent, asks: rawAsks }}
                  onAnswered={async () => {
                    passLast();
                    setViewport(FOLLOWING_END);
                    toEnd();
                    await refresh();
                  }}
                  sent={guess}
                  onWords={sayMore}
                />
              )}
            </Sizing>
            {leading !== undefined && (
              <AgentsContext value={agents}>
                <ChatRow
                  key={`rest-${leading.key}`}
                  row={leading}
                  agent={id}
                  reader={reader}
                  onQuote={quote}
                  going={false}
                  whole={whole}
                  target={undefined}
                  part="rest"
                  {...(!busy && { landings: tracked })}
                />
              </AgentsContext>
            )}
            <AgentsContext value={agents}>
              {behind.length > 1 && (
                <Fold
                  title={
                    <>
                      {behind.length} wait for {isMine ? "your" : "the owner’s"} decision
                      <span className="waits"> · {kindsOf(behind.map(({ row }) => row))}</span>
                    </>
                  }
                >
                  {behind.map(({ row }) => (
                    <ChatRow
                      key={row.key}
                      row={row}
                      agent={id}
                      reader={reader}
                      onQuote={undefined}
                      going={false}
                      whole={whole}
                      target={undefined}
                    />
                  ))}
                </Fold>
              )}
              {waiting
                .filter((one) => behind.length <= 1 || !behind.includes(one))
                .map(({ row, steer, isByOwner }) => (
                  <ChatRow
                    key={row.key}
                    row={row}
                    agent={id}
                    reader={reader}
                    onQuote={undefined}
                    going={false}
                    whole={whole}
                    target={undefined}
                    waits={
                      !busy
                        ? "Waiting for the next message"
                        : waitingForApproval && !(steer && isByOwner)
                          ? isMine
                            ? "Queued until you approve or decline"
                            : "Queued until the owner decides"
                          : steer
                            ? "Sending to the running agent"
                            : "Queued"
                    }
                  />
                ))}
            </AgentsContext>
            {onTheirWay.map((one) => (
              <Leaving key={`sending-${one.key}`} agent={id} one={one} />
            ))}
            {isRetrying && (
              <Retrying
                retry={
                  live?.retry && {
                    at: live.retry.at,
                    why: lastKind === "error" ? undefined : errorText(live.retry.error),
                  }
                }
              />
            )}
            {!isCovered && (
              <Working
                label={workingLabel}
                pose={isCompacting ? "compacting" : waitsForOwner ? "waiting" : undefined}
                isReplaced={lastKind === "event"}
              />
            )}
            {!isCompacting && live?.compactionFailure !== undefined && (
              <p className="aside failed" role="alert">
                Couldn’t compact the conversation: {errorText(live.compactionFailure)}
              </p>
            )}
            {hasFailed && lastKind !== "error" && (
              <p className="aside failed">
                The run ended:{" "}
                {errorText(live.failure?.detail ?? live.failure?.reason.replaceAll("_", " ") ?? "")}
              </p>
            )}
            {canRetry && (
              <div className="again">
                <button
                  type="button"
                  className="step"
                  disabled={action.pending}
                  onClick={() => void action.run(retry)}
                >
                  {waitsToRetry ? "Try now" : "Try again"}
                </button>
                {isMine && models !== undefined && (
                  <ModelPicker models={models.models} {...picks} />
                )}
              </div>
            )}
            <Notice
              problem={
                missing !== undefined && missing === target
                  ? { text: "That message isn’t available.", signedOut: false }
                  : undefined
              }
            />
            <ul className="around" aria-label="Waits, schedules and agents">
              {isMine && (
                <>
                  <Waits
                    isAtRest={(item) =>
                      awaited.watches.includes(item) ||
                      awaited.schedules.some(({ id: one }) => one === item)
                    }
                    watches={watches}
                    schedules={once}
                    portals={agent?.portals ?? []}
                    disabled={action.pending}
                    onStop={endWatch}
                    onOpen={(port) => go(`/a/${id}/portal/${port}`)}
                    onClose={(port) => act(() => writes.closePortal(id, port))}
                    onEnd={endSchedule}
                  />
                  <Standing
                    agent={id}
                    schedules={(agent?.schedules ?? []).filter((row) => !("once" in row.time))}
                  />
                </>
              )}
              {children !== undefined && children.length > 0 && (
                <Below agent={id} started={children} />
              )}
            </ul>
            <div ref={end} className="end" />
            {isMine && !archived && !isCovered && (
              <NextSteps
                replies={repliesAt(displayed, agent, known?.entries)}
                about={displayed}
                ready={newest !== undefined}
                catchingUp={stale && problem === undefined}
                busy={busy || onTheirWay.length > 0}
                onArchive={
                  isLanded &&
                  displayed !== undefined &&
                  isInList(agent, known?.entries) &&
                  plan !== undefined &&
                  !plan.busy &&
                  plan.ends.length === 0 &&
                  !family.some(
                    (one) => one.needsYou !== undefined || one.asks?.length || one.replies?.length,
                  )
                    ? archive
                    : undefined
                }
                onEdit={(text) => {
                  composer.current?.insert(text, { space: true });
                  composer.current?.focus();
                }}
                send={(text, key) => post({ text, key }, true, false, agent?.saidThrough)}
              />
            )}
          </div>
        </div>
        <Notice
          problem={
            stale && problem !== undefined && !problem.signedOut
              ? stillShowing(problem, "Showing the saved chat")
              : problem
          }
        />
        {!showMore && modelNotice}
        <div className="dock">
          {(savingInDock || isBehind) && (
            <p className="updating" role="status">
              {savingInDock ? (
                "Saving model settings…"
              ) : (
                <>
                  <ReconnectingCloud />
                  Reconnecting…
                </>
              )}
            </p>
          )}
          {roomForArrow && toEndPresence.mounted && (
            <button
              type="button"
              className="to-end"
              data-visible={toEndPresence.shown ? "" : undefined}
              inert={!hasMore}
              aria-label="Scroll to the end"
              onClick={() => {
                setViewport(FOLLOWING_END);
                const element = scroller.current;
                if (element !== null) {
                  element.scrollTo({
                    top: element.scrollHeight,
                    behavior: prefersReducedMotion() ? "auto" : "smooth",
                  });
                }
              }}
            >
              <ArrowDownwardIcon />
            </button>
          )}
          {agent !== undefined && !archived && <PinnedPlan key={`plan-${id}`} agent={agent} />}
          {agent === undefined || problem?.text === "no such agent" ? null : access === "view" ? (
            <ReadOnly owner={ownerName} model={model ? modelName(model) : undefined} />
          ) : (
            <MessageBox
              key={id}
              draft={id}
              received={fresh ? received : null}
              model={saving ? undefined : choice.model}
              onTask={async (text, hear) => {
                const key = crypto.randomUUID();
                const forget = hear(key);
                try {
                  await post({ text, key }, true, false);
                } catch (error) {
                  forget();
                  throw error;
                }
              }}
              speech={{
                agentId: id,
                entries: known?.entries ?? [],
                live,
                send: (text, key) => post({ text, key }, waitingForApproval && isMine, false),
                stop: async () => {
                  await stop();
                },
              }}
              placeholder={
                archived && isMine
                  ? "Send to restore"
                  : waitingForApproval && !isMine
                    ? "After approval…"
                    : isMine
                      ? "Message this agent"
                      : narrow
                        ? `Message ${ownerName}’s agent`
                        : `Message ${ownerName}’s agent · Uses their sign-ins and budget`
              }
              uploadTo={isMine ? undefined : id}
              files={files}
              answers={answers}
              commands={commands}
              actionsRef={composer}
              send={(message) => orReport(post(message, true, true))}
              queue={
                busy || onTheirWay.length > 0
                  ? (message) => orReport(post(message, false, true))
                  : undefined
              }
              sendsAtOnce
              onStop={busy ? stop : undefined}
              footer={pickers}
            />
          )}
        </div>
        {narrow && (
          <ChatSheet
            isOpen={showMore}
            onOpenChange={setShowMore}
            name={agent?.name ?? "Agent"}
            about={
              <>
                {parent !== undefined && (
                  <p className="quiet">
                    Started by <AgentLink agent={parent.id}>{parent.name}</AgentLink>
                  </p>
                )}
                {!isMine && agent !== undefined && (
                  <p className="quiet">
                    {ownerName}’s agent, shared with the workspace to{" "}
                    {access === "prompt"
                      ? "prompt. It works with their sign-ins and at their cost."
                      : "read."}
                  </p>
                )}
              </>
            }
            picks={
              isMine && models !== undefined && live !== undefined
                ? { models: models.models, ...picks }
                : undefined
            }
            modelNotice={modelNotice}
            onRename={isMine && agent !== undefined ? () => setRenaming(true) : undefined}
            pin={
              isMine && !archived && agent !== undefined
                ? { pinned: pin.pinned, toggle: pin.toggle }
                : undefined
            }
            project={
              isMine && agent !== undefined
                ? { ...placeOf(agent), run: () => setMoving(true) }
                : undefined
            }
            sharing={
              isMine && (hasOthers(workspace) || agent?.sharing !== undefined)
                ? {
                    value:
                      SHARING_CHOICES.find(({ sharing: one }) => one === agent?.sharing)?.label ??
                      "Private",
                    run: () => setSharing(true),
                  }
                : undefined
            }
            figures={live === undefined ? undefined : figures}
            onCompact={
              isMine && !busy && !archived && !action.pending ? () => act(compact) : undefined
            }
            plan={subscription !== undefined && <PlanLine plan={subscription} />}
            topics={agent?.topics}
            onTopic={goOn}
            started={
              started.length === 0
                ? undefined
                : { ...startedSummary(started), run: () => go(startedPath(id)) }
            }
            stop={
              stopItem === undefined
                ? undefined
                : { label: stopItem.label, run: () => act(stopItem.run) }
            }
          />
        )}
        {showUsage && (
          <Suspense fallback={null}>
            <AgentUsageDialog
              id={id}
              agents={agents}
              measures={figures}
              onClose={() => setShowUsage(false)}
            />
          </Suspense>
        )}
      </section>
      {sharing && agent !== undefined && (
        <ShareDialog
          sharing={agent.sharing ?? "private"}
          onClose={() => setSharing(false)}
          onShare={(next) => writes.share(id, next)}
        />
      )}
      {moving && agent !== undefined && (
        <MoveDialog
          agent={id}
          current={agent.project?.id}
          workspace={workspace}
          onClose={() => setMoving(false)}
        />
      )}
      {renaming && agent !== undefined && (
        <Rename
          name={agent.name}
          onClose={() => setRenaming(false)}
          onRename={(name) => writes.rename(id, name)}
        />
      )}
      {choosingProfile && (
        <ProfileDialog
          agent={id}
          onChanged={(warning) => {
            if (warning !== undefined) {
              report({ text: warning, signedOut: false });
            }
          }}
          onClose={() => setChoosingProfile(false)}
        />
      )}
      <PictureViewer />
      <PanelContext
        value={{
          tabs,
          close: !isRoomy
            ? undefined
            : renderedPanel?.kind === "file"
              ? () => back(`/a/${id}`)
              : () => showWork(false),
        }}
      >
        <div className="beside-slot" inert={!seesPanel && isRoomy}>
          {renderedPanel?.kind === "changes" && (
            <Changes
              agent={id}
              shared={isMine ? undefined : id}
              read={changes}
              onComment={
                access === "view"
                  ? undefined
                  : (path, line) => {
                      comment(path, line);
                      if (!isRoomy) {
                        backTo(`/a/${id}`);
                      }
                    }
              }
            />
          )}
          {renderedPanel?.kind === "pending" && (
            <section className="started-page" role="status" aria-label="Loading…">
              <PanelHead title="" />
              <div className="scroll">
                <div className="part-cover" aria-hidden="true">
                  <RowsCover rows={4} hasTitle />
                </div>
              </div>
            </section>
          )}
          {renderedPanel?.kind === "file" && (
            <FileView
              key={renderedPanel.file}
              agent={id}
              id={renderedPanel.file}
              shared={isMine ? undefined : id}
              comments={access === "view" ? undefined : fileComments}
            />
          )}
          {renderedPanel?.kind === "started" && <StartedView key={id} of={id} agents={started} />}
          {renderedPanel?.kind === "desktop" &&
            (hasDesktop ? (
              <Suspense
                fallback={
                  <section className="desktop" aria-label="Desktop">
                    <PanelHead title="Desktop" />
                    <div className="pad">
                      <Loading what="desktop" />
                    </div>
                  </section>
                }
              >
                <Desktop key={id} id={id} onProfile={() => setChoosingProfile(true)} />
              </Suspense>
            ) : (
              <section className="portal" aria-label="Desktop">
                <PanelHead title="Desktop" />
                <p className="quiet pad">
                  {!isMine
                    ? "Only the owner can open this desktop."
                    : archived
                      ? "Restore this agent to use its desktop."
                      : "An agent on a runner has no cloud desktop."}
                </p>
              </section>
            ))}
          {renderedPanel?.kind === "terminal" &&
            (hasDesktop ? (
              <Suspense
                fallback={
                  <section className="shell-page" aria-label="Terminal">
                    <PanelHead title="Terminal" />
                  </section>
                }
              >
                <ShellView key={id} id={id} />
              </Suspense>
            ) : (
              <section className="portal" aria-label="Terminal">
                <PanelHead title="Terminal" />
                <p className="quiet pad">
                  {!isMine
                    ? "Only the owner can open a terminal here."
                    : archived
                      ? "Restore this agent to open a terminal."
                      : "An agent on a runner has no sandbox. Open a terminal on that machine."}
                </p>
              </section>
            ))}
          {renderedPanel?.kind === "portal" && (
            <Portal
              key={`${id}-${renderedPanel.port}`}
              id={id}
              port={renderedPanel.port}
              title={isMine ? renderedPanel.title : undefined}
              shared={!isMine}
            />
          )}
        </div>
      </PanelContext>
    </div>
  );
}

function Working({
  label,
  pose,
  isReplaced,
}: {
  label: string | undefined;
  /** Undefined while the agent is at work. */
  pose: Pose | undefined;
  /** The line that says who stopped it takes its place, just as high. */
  isReplaced: boolean;
}) {
  const { mounted, shown } = usePresence(label !== undefined, WORKING_EXIT_MS);
  const message = useMemo(() => (label === undefined ? undefined : { label, pose }), [label, pose]);
  const line = useRetained(message, mounted);
  if (!mounted || line === undefined || (label === undefined && isReplaced)) {
    return null;
  }
  return (
    <div className="reveal" data-open={shown ? "" : undefined}>
      <div className="reveal-inner">
        <p className="aside" role={line.pose === "compacting" ? "status" : undefined}>
          <span className="sign">
            {line.pose === undefined ? <BusyCloud /> : <PosingCloud pose={line.pose} />}
          </span>
          {line.label}
        </p>
      </div>
    </div>
  );
}

function Rename({
  name,
  onRename,
  onClose,
}: {
  name: string;
  onRename: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [next, setNext] = useState(name);
  const ready = !action.pending && next.trim() !== "" && next.trim() !== name;
  return (
    <dialog
      className="share"
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      aria-label="Rename"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) {
            void action.run(() => onRename(next.trim())).then((saved) => saved && onClose());
          }
        }}
      >
        <h2>Rename agent</h2>
        <Input
          name="name"
          aria-label="Name"
          value={next}
          onChange={(event) => setNext(event.target.value)}
          autoFocus
        />
        <Notice problem={action.problem} />
        <div className="share-acts">
          <Button type="submit" disabled={!ready}>
            Rename
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** The project it is in and its repository, unless the project is named after it. */
function placeOf({ project, repo }: Pick<AgentRow, "project" | "repo">) {
  const isNamedAfter = project !== undefined && repo?.split("/").at(-1) === project.name;
  return {
    value: project?.name ?? repo?.split("/").at(-1) ?? "No project",
    about: isNamedAfter ? undefined : repo,
  };
}

type MenuItem = { name: string; label: string; run: () => Promise<void> };

function usePin(
  id: string,
  actual: boolean,
  writes: Pick<ReturnType<typeof useListWrites>, "pin">,
  report: (problem: Problem) => void,
) {
  const [choice, setChoice] = useState<boolean>();
  const pinned = choice ?? actual;
  const saves = useRef(Promise.resolve());
  const set = useCallback(
    (next: boolean) => {
      setChoice(next);
      const done = saves.current.then(async () => {
        try {
          await writes.pin(id, next);
        } finally {
          setChoice((current) => (current === next ? undefined : current));
        }
      });
      saves.current = done.catch(() => {});
      return done;
    },
    [id, writes],
  );
  const toggle = () => {
    void set(!pinned).catch((error: unknown) => report(problemOf(error)));
  };
  return { pinned, set, toggle };
}

function useMenuItems(open: boolean, items: ReadonlyArray<MenuItem>) {
  const [before, setBefore] = useState<ReadonlyArray<MenuItem>>();
  if (open && before === undefined) {
    setBefore(items);
  }
  if (!open && before !== undefined) {
    setBefore(undefined);
  }
  return (open ? (before ?? items) : items).map((one) => {
    const now = items.find((item) => item.name === one.name && item.label === one.label);
    return { ...one, run: now?.run ?? one.run, disabled: now === undefined };
  });
}

function Menu({
  items,
  act,
  pending,
}: {
  items: Array<MenuItem>;
  act: (work: () => Promise<void>) => void;
  pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shown = useMenuItems(open, items);
  if (items.length === 0) {
    return null;
  }
  return (
    <>
      <button
        type="button"
        className="icon"
        aria-label="More"
        popoverTarget="more"
        aria-busy={pending || undefined}
      >
        {pending ? <LookingCloud /> : <MoreIcon />}
      </button>
      <div
        id="more"
        popover="auto"
        className="menu"
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        {shown.map((item) => (
          <button
            key={item.name}
            type="button"
            data-kind={item.name}
            disabled={item.disabled || pending}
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
