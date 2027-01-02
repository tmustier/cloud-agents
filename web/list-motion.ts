import { footOf, isAtFoot } from "./foot.ts";
import { Component } from "react";
import type { ReactNode, RefObject } from "react";
import type { Mark } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import { SECTIONS } from "./sections.ts";
import type { SectionName } from "./sections.ts";

export const SECTION_RANK: Readonly<Record<SectionName, number>> = {
  sent: 0,
  pinned: 1,
  needsYou: 2,
  ready: 3,
  working: 4,
  done: 5,
  shared: 6,
};

export type ArrivalKind = "needsYou" | "failed" | "ready" | "working";

export type AgentMeta = {
  readonly section: SectionName;
  readonly mark: Mark;
  readonly folded: boolean;
};

export type LiveBusy = {
  readonly id: string;
  readonly busy: boolean;
};

export type PendingAnswer = {
  readonly agentId: string;
  readonly ids: ReadonlyArray<string>;
  readonly at: number;
};

export type HeldFor = { readonly ms: number; readonly until: number };

export class InteractionGate<T> {
  private pressed = false;
  private swiping = false;
  private pending = false;
  private shown: T;
  private latest: T;
  private readonly isEqual: (a: T, b: T) => boolean;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T, isEqual: (a: T, b: T) => boolean) {
    this.shown = initial;
    this.latest = initial;
    this.isEqual = isEqual;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): T => this.shown;

  showing(next: T): T {
    return this.pressed || this.swiping ? this.shown : next;
  }

  receive(next: T): void {
    this.latest = next;
    if (this.isEqual(this.shown, next)) {
      this.pending = false;
      return;
    }
    if (this.pressed || this.swiping) {
      this.pending = true;
      return;
    }
    this.pending = false;
    this.shown = next;
    this.notify();
  }

  setPressed(value: boolean): void {
    if (this.pressed === value) {
      return;
    }
    this.pressed = value;
    this.flush();
  }

  setSwiping(value: boolean): void {
    if (this.swiping === value) {
      return;
    }
    this.swiping = value;
    this.flush();
  }

  private flush(): void {
    if (!this.pressed && !this.swiping && this.pending) {
      this.pending = false;
      this.shown = this.latest;
      this.notify();
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export type MeasuredItem = {
  readonly id: string;
  readonly relTop: number;
  readonly shift: number;
  readonly viewportTop: number;
  readonly section: SectionName | undefined;
};

export type RowMotion =
  | { readonly kind: "none" }
  | { readonly kind: "glide"; readonly dy: number; readonly elevated: boolean }
  | { readonly kind: "enter"; readonly fromY: number };

const MAX_TRAVEL_PX = 600;
const MAX_GHOSTS = 6;
// agent-default (not a user rule): 2026-12-30 — how a row that goes into a folded section gets there: slow enough to follow, one after the other, before the rest closes up.
const INTO_MS = 420;
const INTO_EACH_MS = 60;
const EASE_IN_OUT = "cubic-bezier(0.5, 0, 0.2, 1)";
const EASE_OUT_QUART = "cubic-bezier(0.25, 1, 0.5, 1)";
const EASE_OUT_CUBIC = "cubic-bezier(0.33, 1, 0.68, 1)";
const EASE_OUT_BACK = "cubic-bezier(0.2, 1.37, 0.4, 1)";
const ARRIVAL_CLEAR_MS = 1150;

export function asWorking(agent: AgentRow, at?: number): AgentRow {
  const isAlreadyBusy = agent.status === "running" || agent.status === "waiting_approval";
  const hasApproval = agent.pendingApprovals > 0 || agent.needsYou === "approval";
  const {
    asks: _asks,
    replies: _replies,
    needsYou: _needsYou,
    unread: _unread,
    archivedAt: _archivedAt,
    later: _later,
    retry: _retry,
    activity,
    ...rest
  } = agent;
  const askedAt = at === undefined ? agent.askedAt : Math.max(agent.askedAt ?? 0, at);
  return {
    ...rest,
    status: hasApproval ? "waiting_approval" : "running",
    ...(isAlreadyBusy && activity !== undefined && { activity }),
    ...(isAlreadyBusy && agent.retry !== undefined && { retry: agent.retry }),
    ...(hasApproval && { needsYou: "approval" as const }),
    ...(askedAt !== undefined && { askedAt }),
  };
}

export function applyPendingAnswers(
  agents: ReadonlyArray<AgentRow>,
  answers: ReadonlyArray<PendingAnswer>,
): ReadonlyArray<AgentRow> {
  if (answers.length === 0) {
    return agents;
  }
  const byAgent = new Map<string, Map<string, number>>();
  for (const one of answers) {
    const times = byAgent.get(one.agentId) ?? new Map<string, number>();
    for (const id of one.ids) {
      times.set(id, Math.max(times.get(id) ?? one.at, one.at));
    }
    byAgent.set(one.agentId, times);
  }
  let changed = false;
  const next = agents.map((agent) => {
    const pending = byAgent.get(agent.id);
    if (
      pending === undefined ||
      agent.archivedAt !== undefined ||
      agent.asks === undefined ||
      agent.asks.length === 0
    ) {
      return agent;
    }
    let at: number | undefined;
    const remaining = agent.asks.filter(({ id }) => {
      const pressed = pending.get(id);
      if (pressed === undefined) {
        return true;
      }
      at = Math.max(at ?? pressed, pressed);
      return false;
    });
    if (at === undefined) {
      return agent;
    }
    changed = true;
    return remaining.length === 0
      ? asWorking(agent, at)
      : { ...agent, asks: remaining, askedAt: Math.max(agent.askedAt ?? 0, at) };
  });
  return changed ? next : agents;
}

export function applyDecisions(
  agents: ReadonlyArray<AgentRow>,
  waiting: ReadonlyArray<Approval>,
  held: Pick<ReadonlyMap<string, HeldFor>, "get">,
  sent: Pick<ReadonlySet<string>, "has">,
): ReadonlyArray<AgentRow> {
  const decided = new Map<string, { calls: number; heldAt: number | undefined }>();
  for (const approval of waiting) {
    const key = callOf(approval);
    const press = held.get(key);
    if (press === undefined && !sent.has(key)) {
      continue;
    }
    const before = decided.get(approval.agentId);
    const pressedAt = press && press.until - press.ms;
    decided.set(approval.agentId, {
      calls: (before?.calls ?? 0) + 1,
      heldAt:
        pressedAt === undefined ? before?.heldAt : Math.max(pressedAt, before?.heldAt ?? pressedAt),
    });
  }
  if (decided.size === 0) {
    return agents;
  }
  return agents.map((agent) => {
    const one = decided.get(agent.id);
    if (one === undefined || agent.pendingApprovals === 0) {
      return agent;
    }
    const pendingApprovals = Math.max(0, agent.pendingApprovals - one.calls);
    if (pendingApprovals > 0) {
      return { ...agent, pendingApprovals };
    }
    const { needsYou: _needsYou, ...rest } = agent;
    return {
      ...rest,
      pendingApprovals,
      ...((agent.asks?.length ?? 0) > 0 && { needsYou: "question" as const }),
      ...(one.heldAt === undefined
        ? agent.status === "waiting_approval" && { status: "running" as const }
        : { updatedAt: Math.max(agent.updatedAt, one.heldAt) }),
    };
  });
}

export function applyLiveBusy(
  agents: ReadonlyArray<AgentRow>,
  live: LiveBusy | undefined,
): ReadonlyArray<AgentRow> {
  if (live === undefined) {
    return agents;
  }
  let changed = false;
  const next = agents.map((agent) => {
    if (agent.id !== live.id) {
      return agent;
    }
    if (live.busy) {
      const canRun =
        agent.status === "idle" ||
        agent.status === "running" ||
        agent.status === "failed" ||
        agent.status === "stopped";
      if (!canRun) {
        return agent;
      }
      const hasOpenAsks = (agent.asks?.length ?? 0) > 0;
      const clearsAsk =
        agent.pendingApprovals === 0 &&
        !(agent.status === "running" && hasOpenAsks) &&
        (agent.needsYou === "question" || agent.needsYou === "failure");
      if (agent.status === "running" && !clearsAsk) {
        return agent;
      }
      changed = true;
      const { activity, ...rest } = agent;
      return {
        ...rest,
        ...(agent.status === "running" && activity !== undefined && { activity }),
        status: "running",
        ...(clearsAsk && { needsYou: undefined }),
      };
    }
    if (agent.status !== "running") {
      return agent;
    }
    changed = true;
    const { retry: _retry, ...rest } = agent;
    return { ...rest, status: "idle" };
  });
  return changed ? next : agents;
}

export function classifyArrival(
  prevSection: SectionName | undefined,
  nextSection: SectionName,
  prevMark: Mark | undefined,
  nextMark: Mark,
  isKeptRelease: boolean,
): ArrivalKind | undefined {
  if (isKeptRelease) {
    return undefined;
  }
  if (nextMark === "failed" && prevMark !== "failed") {
    return "failed";
  }
  if (
    (nextSection === "needsYou" && prevSection !== "needsYou") ||
    (nextMark === "needsYou" && prevMark !== "needsYou")
  ) {
    return "needsYou";
  }
  if (
    (nextSection === "ready" && prevSection !== "ready") ||
    (nextMark === "unread" && prevMark !== "unread")
  ) {
    return "ready";
  }
  if (nextSection === "working" && prevSection !== "working") {
    return "working";
  }
  return undefined;
}

export function computeScrollCompensation(
  scrollerTop: number,
  scrollTop: number,
  prevItems: ReadonlyMap<string, MeasuredItem>,
  nextItems: ReadonlyMap<string, MeasuredItem>,
  turned?: { readonly scrollerBottom: number; readonly foot: number; readonly atFoot: boolean },
): number {
  if (turned?.atFoot === true) {
    return turned.foot - scrollTop;
  }
  if (turned === undefined && scrollTop <= 4) {
    return 0;
  }
  let anchor: { readonly prev: MeasuredItem; readonly next: MeasuredItem } | undefined;
  for (const [id, prev] of prevItems) {
    if (
      turned === undefined
        ? prev.viewportTop < scrollerTop - 8
        : prev.viewportTop > turned.scrollerBottom - 8
    ) {
      continue;
    }
    const next = nextItems.get(id);
    if (next === undefined || prev.section !== next.section) {
      continue;
    }
    if (
      anchor === undefined ||
      (turned === undefined
        ? prev.viewportTop < anchor.prev.viewportTop
        : prev.viewportTop > anchor.prev.viewportTop)
    ) {
      anchor = { prev, next };
    }
  }
  return anchor === undefined ? 0 : anchor.next.relTop - anchor.prev.relTop;
}

export function computeRowMotion(
  prevRelTop: number | undefined,
  nextRelTop: number,
  sectionChanged: boolean,
  prevSection?: SectionName,
  nextSection?: SectionName,
  isTurned = false,
  maxTravel = MAX_TRAVEL_PX,
): RowMotion {
  if (prevRelTop === undefined) {
    const movedUp =
      prevSection !== undefined &&
      nextSection !== undefined &&
      SECTION_RANK[nextSection] < SECTION_RANK[prevSection];
    const movedDown =
      prevSection !== undefined &&
      nextSection !== undefined &&
      SECTION_RANK[nextSection] > SECTION_RANK[prevSection];
    const fromY = movedUp ? 20 : movedDown ? -20 : -6;
    return { kind: "enter", fromY: isTurned ? -fromY : fromY };
  }
  const dy = prevRelTop - nextRelTop;
  if (Math.abs(dy) < 1) {
    return { kind: "none" };
  }
  if (Math.abs(dy) > maxTravel) {
    return { kind: "enter", fromY: dy > 0 ? 20 : -20 };
  }
  return { kind: "glide", dy, elevated: sectionChanged };
}

type GhostSpec = {
  readonly clone: HTMLElement;
  readonly relTop: number;
  readonly relLeft: number;
  readonly width: number;
  readonly height: number;
  readonly into: SectionName | undefined;
};

type Snapshot =
  | { readonly kind: "filter"; readonly width: number }
  | {
      readonly kind: "layout";
      readonly width: number;
      readonly scrollerTop: number;
      readonly scrollerBottom: number;
      readonly scrollTop: number;
      readonly atFoot: boolean;
      readonly items: ReadonlyMap<string, MeasuredItem>;
      readonly ghosts: ReadonlyArray<GhostSpec>;
    };

export type FlipScopeProps = {
  readonly isInSight: boolean;
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly meta: ReadonlyMap<string, AgentMeta>;
  readonly sectionCounts: ReadonlyMap<SectionName, number>;
  readonly filterKey: string;
  readonly selected: string | undefined;
  readonly reducedMotion: boolean;
  readonly isTurned: boolean;
  readonly layoutVersion: number;
  readonly children: ReactNode;
};

function asSection(value: string | undefined): SectionName | undefined {
  return SECTIONS.find(({ name }) => name === value)?.name;
}

function isHtmlElement(node: Node): node is HTMLElement {
  return node.nodeType === Node.ELEMENT_NODE && "inert" in node;
}

function makeGhost(element: HTMLElement, id: string): HTMLElement | undefined {
  const cloned = element.cloneNode(true);
  if (!isHtmlElement(cloned)) {
    return undefined;
  }
  const section = element.dataset["flipSection"];
  cloned.removeAttribute("id");
  cloned.removeAttribute("data-flip-id");
  cloned.removeAttribute("data-moving");
  cloned.removeAttribute("data-gliding");
  cloned.removeAttribute("data-arrived");
  for (const node of cloned.querySelectorAll(
    "[data-agent], [aria-current], [id], [data-flip-id]",
  )) {
    node.removeAttribute("data-agent");
    node.removeAttribute("aria-current");
    node.removeAttribute("id");
    node.removeAttribute("data-flip-id");
  }
  let ghost = cloned;
  if (id.startsWith("head:")) {
    const wrapper = document.createElement("div");
    wrapper.className = "group";
    if (section !== undefined) {
      wrapper.dataset["section"] = section;
    }
    wrapper.append(cloned);
    ghost = wrapper;
  }
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("data-flip-ghost", "");
  ghost.inert = true;
  return ghost;
}

function isSwipingRow(element: HTMLElement): boolean {
  const link = element.querySelector<HTMLElement>("a[data-agent]");
  return link !== null && link.style.translate !== "";
}

const VIEW_BUFFER_PX = 650;

const isHead = (element: HTMLElement): boolean => element.classList.contains("head");

function shiftOf(element: HTMLElement): number {
  const { transform, translate } = getComputedStyle(element);
  const moved = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
  return moved + Number.parseFloat(translate.split(" ")[1] ?? "0");
}

// A heading that sticks to the top of the list is measured where it would be without that.
const topOf = (
  element: HTMLElement,
  shift = shiftOf(element),
  rect = element.getBoundingClientRect(),
): number =>
  isHead(element)
    ? (element.parentElement?.getBoundingClientRect().top ?? rect.top - shift)
    : rect.top - shift;

const isStuck = (element: HTMLElement): boolean =>
  isHead(element) && element.getBoundingClientRect().top - topOf(element) > 1;

function visibleRange(
  elements: ReadonlyArray<HTMLElement>,
  minTop: number,
  maxBottom: number,
): [number, number] {
  const count = elements.length;
  if (count === 0) {
    return [0, 0];
  }
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const el = elements[mid];
    if (el !== undefined && el.getBoundingClientRect().bottom < minTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let end = lo;
  while (end < count) {
    const el = elements[end];
    if (el !== undefined && el.getBoundingClientRect().top > maxBottom) {
      break;
    }
    end += 1;
  }
  return [lo, end];
}

export class FlipScope extends Component<FlipScopeProps> {
  private readonly animations = new Set<Animation>();
  private readonly spatialAnimations = new Map<Animation, HTMLElement>();
  private readonly movingAnimations = new WeakMap<HTMLElement, Animation>();
  private readonly glidingAnimations = new WeakMap<HTMLElement, Animation>();
  private readonly ghostLayers = new Set<HTMLElement>();
  private readonly arrivalTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

  override componentWillUnmount(): void {
    this.clearEffects();
  }

  private cancelSpatialAnimations(): void {
    for (const [animation, target] of this.spatialAnimations) {
      animation.cancel();
      if (this.movingAnimations.get(target) === animation) {
        this.movingAnimations.delete(target);
        delete target.dataset["moving"];
      }
      if (this.glidingAnimations.get(target) === animation) {
        this.glidingAnimations.delete(target);
        delete target.dataset["gliding"];
      }
    }
    this.spatialAnimations.clear();
  }

  private clearSpatialAndGhosts(): void {
    this.cancelSpatialAnimations();
    for (const layer of this.ghostLayers) {
      layer.remove();
    }
    this.ghostLayers.clear();
  }

  private clearEffects(): void {
    this.clearSpatialAndGhosts();
    for (const animation of this.animations) {
      animation.cancel();
    }
    this.animations.clear();
    for (const [element, timer] of this.arrivalTimers) {
      clearTimeout(timer);
      delete element.dataset["arrived"];
    }
    this.arrivalTimers.clear();
  }

  private track(animation: Animation, onDone?: () => void, spatialTarget?: HTMLElement): void {
    this.animations.add(animation);
    if (spatialTarget !== undefined) {
      this.spatialAnimations.set(animation, spatialTarget);
    }
    const finish = () => {
      this.animations.delete(animation);
      this.spatialAnimations.delete(animation);
      onDone?.();
    };
    animation.addEventListener("finish", finish, { once: true });
    animation.addEventListener("cancel", finish, { once: true });
  }

  private markArrival(element: HTMLElement, arrival: ArrivalKind): void {
    const existing = this.arrivalTimers.get(element);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    if (element.dataset["arrived"] === arrival) {
      delete element.dataset["arrived"];
      void element.offsetWidth;
    }
    element.dataset["arrived"] = arrival;
    const timer = setTimeout(() => {
      this.arrivalTimers.delete(element);
      delete element.dataset["arrived"];
    }, ARRIVAL_CLEAR_MS);
    this.arrivalTimers.set(element, timer);
  }

  override getSnapshotBeforeUpdate(prevProps: FlipScopeProps): Snapshot | null {
    if (!prevProps.isInSight || !this.props.isInSight || prevProps.meta.size === 0) {
      return null;
    }
    if (
      prevProps.meta === this.props.meta &&
      prevProps.sectionCounts === this.props.sectionCounts &&
      prevProps.filterKey === this.props.filterKey &&
      prevProps.layoutVersion === this.props.layoutVersion &&
      prevProps.selected === this.props.selected
    ) {
      return null;
    }
    const scroller = this.props.scroller.current;
    if (
      scroller === null ||
      scroller.offsetParent === null ||
      scroller.clientHeight === 0 ||
      getComputedStyle(scroller).visibility === "hidden"
    ) {
      return null;
    }
    if (
      document.documentElement.dataset["nav"] !== undefined ||
      scroller.closest("main")?.dataset["peek"] !== undefined
    ) {
      return null;
    }
    const width = scroller.clientWidth;
    if (prevProps.filterKey !== this.props.filterKey) {
      return { kind: "filter", width };
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const scrollTop = scroller.scrollTop;
    const scrollLeft = scroller.scrollLeft;
    const items = new Map<string, MeasuredItem>();
    const ghosts: Array<GhostSpec> = [];

    const allElements = [...scroller.querySelectorAll<HTMLElement>("[data-flip-id]")].filter(
      (element) => !element.hasAttribute("data-flip-ghost"),
    );
    const minY = scrollerRect.top - VIEW_BUFFER_PX;
    const maxY = scrollerRect.bottom + VIEW_BUFFER_PX;
    const inFlow = allElements.filter((element) => !isHead(element));
    const [startIdx, endIdx] = visibleRange(inFlow, minY, maxY);
    const measuredSet = new Set<HTMLElement>();
    for (let i = startIdx; i < endIdx; i += 1) {
      const el = inFlow[i];
      if (el !== undefined) {
        measuredSet.add(el);
      }
    }
    for (const el of allElements) {
      if (el.dataset["flipId"]?.startsWith("head:")) {
        measuredSet.add(el);
      }
    }

    for (const element of measuredSet) {
      const id = element.dataset["flipId"];
      if (id === undefined) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      const shift = shiftOf(element);
      const top = topOf(element, shift, rect);
      const relTop = top - scrollerRect.top + scrollTop - scroller.clientTop;
      const section = asSection(element.dataset["flipSection"]);
      items.set(id, { id, relTop, shift, viewportTop: top, section });

      if (this.props.reducedMotion || ghosts.length >= MAX_GHOSTS) {
        continue;
      }
      const isVisible = rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom;
      if (!isVisible) {
        continue;
      }
      const exitingAgent =
        id.startsWith("agent:") &&
        (() => {
          const agentId = id.slice("agent:".length);
          const next = this.props.meta.get(agentId);
          return next === undefined || next.folded;
        })();
      const exitingHead =
        id.startsWith("head:") &&
        (() => {
          const name = asSection(id.slice("head:".length));
          return name !== undefined && !this.props.sectionCounts.has(name);
        })();
      const nextMeta = this.props.meta.get(id.slice("agent:".length));
      const into =
        exitingAgent && nextMeta?.folded === true && nextMeta.section !== section
          ? nextMeta.section
          : undefined;
      if (exitingAgent || exitingHead) {
        const clone = makeGhost(element, id);
        if (clone !== undefined) {
          ghosts.push({
            clone,
            relTop: relTop + shift,
            relLeft: rect.left - scrollerRect.left + scrollLeft - scroller.clientLeft,
            width: rect.width,
            height: rect.height,
            into,
          });
        }
      }
    }

    return {
      kind: "layout",
      width,
      scrollerTop: scrollerRect.top,
      scrollerBottom: scrollerRect.bottom,
      scrollTop,
      atFoot: isAtFoot(scroller),
      items,
      ghosts,
    };
  }

  override componentDidUpdate(
    prevProps: FlipScopeProps,
    _prevState: Readonly<object>,
    snapshot: Snapshot | null,
  ): void {
    if (snapshot === null) {
      return;
    }
    const scroller = this.props.scroller.current;
    if (scroller === null || scroller.clientWidth !== snapshot.width) {
      return;
    }
    if (snapshot.kind === "filter") {
      this.clearSpatialAndGhosts();
      if (!this.props.reducedMotion) {
        for (const group of scroller.querySelectorAll<HTMLElement>(".group")) {
          const animation = group.animate([{ opacity: 0.45 }, { opacity: 1 }], {
            duration: 150,
            easing: EASE_OUT_CUBIC,
          });
          this.track(animation);
        }
      }
      return;
    }

    const allNextElements = [...scroller.querySelectorAll<HTMLElement>("[data-flip-id]")].filter(
      (element) => !element.hasAttribute("data-flip-ghost"),
    );
    const scrollerRectBefore = scroller.getBoundingClientRect();
    const inFlow = allNextElements.filter((element) => !isHead(element));
    const [nextStart, nextEnd] = visibleRange(
      inFlow,
      scrollerRectBefore.top - VIEW_BUFFER_PX,
      scrollerRectBefore.bottom + VIEW_BUFFER_PX,
    );
    const elements = new Map<string, HTMLElement>();
    for (let i = nextStart; i < nextEnd; i += 1) {
      const element = inFlow[i];
      const id = element?.dataset["flipId"];
      if (element !== undefined && id !== undefined) {
        elements.set(id, element);
      }
    }
    for (const element of allNextElements) {
      const id = element.dataset["flipId"];
      if (id !== undefined && (id.startsWith("head:") || snapshot.items.has(id))) {
        elements.set(id, element);
      }
    }

    for (const [id, nextMeta] of this.props.meta) {
      const element = elements.get(`agent:${id}`);
      if (element === undefined) {
        continue;
      }
      const prevMeta = prevProps.meta.get(id);
      const isKeptRelease = prevProps.selected === id && this.props.selected !== id;
      const arrival = classifyArrival(
        prevMeta?.section,
        nextMeta.section,
        prevMeta?.mark,
        nextMeta.mark,
        isKeptRelease,
      );
      if (arrival !== undefined) {
        this.markArrival(element, arrival);
      }
      if (!this.props.reducedMotion && prevMeta !== undefined && prevMeta.mark !== nextMeta.mark) {
        const sign = element.querySelector<HTMLElement>(".sign");
        if (sign !== null) {
          this.track(
            sign.animate(
              [
                { transform: "scale(0.65)", opacity: 0.5 },
                { transform: "scale(1.12)", opacity: 1, offset: 0.65 },
                { transform: "none", opacity: 1 },
              ],
              { duration: 240, easing: EASE_OUT_BACK },
            ),
          );
        }
      }
    }

    if (!this.props.reducedMotion) {
      for (const [section, count] of this.props.sectionCounts) {
        if (count <= (prevProps.sectionCounts.get(section) ?? 0)) {
          continue;
        }
        const head = elements.get(`head:${section}`);
        const button = head?.querySelector<HTMLButtonElement>("button[aria-expanded='false']");
        const badge = button?.querySelector<HTMLElement>(".count");
        if (badge !== null && badge !== undefined) {
          const isJoined = snapshot.ghosts.some(({ into }) => into === section);
          this.track(
            badge.animate(
              [{ transform: "scale(1)" }, { transform: "scale(1.22)" }, { transform: "scale(1)" }],
              { duration: 240, easing: EASE_OUT_CUBIC, delay: isJoined ? INTO_MS : 0 },
            ),
          );
        }
      }
    }

    if (this.props.reducedMotion) {
      return;
    }

    this.cancelSpatialAnimations();

    const scrollerRect = scroller.getBoundingClientRect();
    const scrollTop = scroller.scrollTop;
    const nextItems = new Map<string, MeasuredItem>();
    for (const [id, element] of elements) {
      const shift = shiftOf(element);
      const top = topOf(element, shift);
      nextItems.set(id, {
        id,
        shift,
        relTop: top - scrollerRect.top + scrollTop - scroller.clientTop,
        viewportTop: top,
        section: asSection(element.dataset["flipSection"]),
      });
    }

    const compensation = computeScrollCompensation(
      snapshot.scrollerTop,
      snapshot.scrollTop,
      snapshot.items,
      nextItems,
      this.props.isTurned
        ? {
            scrollerBottom: snapshot.scrollerBottom,
            foot: footOf(scroller),
            atFoot: snapshot.atFoot,
          }
        : undefined,
    );
    if (Math.abs(compensation) >= 1) {
      scroller.scrollTop = snapshot.scrollTop + compensation;
    }
    const actualScrollDelta = scroller.scrollTop - snapshot.scrollTop;

    const layerOf = (specs: ReadonlyArray<GhostSpec>) => {
      const layer = document.createElement("div");
      layer.className = "ghosts";
      if (specs.length > 0) {
        layer.style.height = `${scroller.scrollHeight}px`;
        scroller.prepend(layer);
        this.ghostLayers.add(layer);
      }
      return layer;
    };
    const going = snapshot.ghosts.flatMap((spec) => {
      const id = `head:${spec.into}`;
      const element = elements.get(id);
      const stood = snapshot.items.get(id);
      const next = nextItems.get(id);
      return element === undefined || next === undefined
        ? []
        : [{ spec, element, top: stood ? stood.relTop + actualScrollDelta : next.relTop }];
    });
    const closesAfter = going.length === 0 ? 0 : INTO_MS + (going.length - 1) * INTO_EACH_MS;
    const fading = snapshot.ghosts.filter((spec) => !going.some((one) => one.spec === spec));
    const over = layerOf(going.map(({ spec }) => spec));
    over.dataset["into"] = "";
    const layer = layerOf(fading);
    for (const [index, { spec, element: head, top: headTop }] of going.entries()) {
      const { clone } = spec;
      const top = spec.relTop + actualScrollDelta;
      const end = Math.min(headTop, scroller.scrollTop + scroller.clientHeight);
      const dy = Math.max(end, scroller.scrollTop - spec.height) - top;
      clone.style.top = `${top}px`;
      clone.style.left = `${spec.relLeft}px`;
      clone.style.width = `${spec.width}px`;
      clone.style.height = `${spec.height}px`;
      over.append(clone);
      const animation = clone.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 1, transform: `translateY(${dy * 0.8}px)`, offset: 0.7 },
          { opacity: 0, transform: `translateY(${dy}px)` },
        ],
        {
          duration: INTO_MS,
          delay: (going.length - 1 - index) * INTO_EACH_MS,
          easing: EASE_IN_OUT,
          fill: "forwards",
        },
      );
      head.dataset["receives"] = "";
      this.track(animation, () => {
        clone.remove();
        if (over.childElementCount === 0) {
          delete head.dataset["receives"];
          this.ghostLayers.delete(over);
          over.remove();
        }
      });
    }
    for (const spec of fading) {
      const { clone } = spec;
      clone.style.top = `${spec.relTop + actualScrollDelta}px`;
      clone.style.left = `${spec.relLeft}px`;
      clone.style.width = `${spec.width}px`;
      clone.style.height = `${spec.height}px`;
      layer.append(clone);
      const animation = clone.animate(
        [
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0, transform: "scale(0.985)" },
        ],
        { duration: 180, easing: EASE_OUT_CUBIC, fill: "forwards" },
      );
      this.track(animation, () => {
        clone.remove();
        if (layer.childElementCount === 0) {
          this.ghostLayers.delete(layer);
          layer.remove();
        }
      });
    }

    for (const [id, element] of elements) {
      const next = nextItems.get(id);
      if (next === undefined) {
        continue;
      }
      if (isStuck(element) || (id.startsWith("agent:") && isSwipingRow(element))) {
        continue;
      }
      const prev = snapshot.items.get(id);
      const agentId = id.startsWith("agent:") ? id.slice("agent:".length) : undefined;
      const prevMeta = agentId === undefined ? undefined : prevProps.meta.get(agentId);
      const nextMeta = agentId === undefined ? undefined : this.props.meta.get(agentId);
      const sectionChanged =
        agentId !== undefined &&
        prevMeta !== undefined &&
        nextMeta !== undefined &&
        prevMeta.section !== nextMeta.section;
      const motion = computeRowMotion(
        prev === undefined ? undefined : prev.relTop + prev.shift + actualScrollDelta,
        next.relTop + next.shift,
        sectionChanged,
        prevMeta?.section,
        nextMeta?.section,
        this.props.isTurned,
      );
      if (motion.kind === "none") {
        continue;
      }
      if (motion.kind === "enter") {
        const animation = element.animate(
          [
            { opacity: 0, transform: `translateY(${motion.fromY}px)` },
            { opacity: 1, transform: "none" },
          ],
          { duration: 230, easing: EASE_OUT_CUBIC, delay: closesAfter, fill: "backwards" },
        );
        this.track(animation, undefined, element);
        continue;
      }
      const animation = element.animate(
        [{ transform: `translateY(${motion.dy}px)` }, { transform: "none" }],
        {
          duration: motion.elevated ? 310 : 260,
          easing: motion.elevated ? EASE_OUT_QUART : EASE_OUT_CUBIC,
          delay: closesAfter,
          fill: "backwards",
        },
      );
      element.dataset["gliding"] = "";
      this.glidingAnimations.set(element, animation);
      if (motion.elevated) {
        element.dataset["moving"] = "";
        this.movingAnimations.set(element, animation);
      }
      this.track(
        animation,
        () => {
          if (this.glidingAnimations.get(element) === animation) {
            this.glidingAnimations.delete(element);
            delete element.dataset["gliding"];
          }
          if (motion.elevated && this.movingAnimations.get(element) === animation) {
            this.movingAnimations.delete(element);
            delete element.dataset["moving"];
          }
        },
        element,
      );
    }
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
