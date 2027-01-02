import { reveal } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { SearchDialog } from "@earendil-works/elanor-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { useMatching } from "./matching.ts";
import { useSwipedResults } from "./swipe-results.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { parentOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { compileWords, hasCompiledWords, plain } from "../src/search-words.ts";
import { ago } from "./agent-list.tsx";
import { CommandIcon } from "./command-icon.tsx";
import { go, MODELS_PATH, newIn, useClosedByBack, useNarrow } from "./hooks.ts";
import { SearchIcon } from "./icons.tsx";
import { note } from "./note.ts";
import { offeredNow, useOffers } from "./offered.ts";
import { AllKeys, KeysView, showKeys } from "./keys.tsx";
import { useSaidHere } from "./said-here.ts";
import { SETTINGS_PARTS } from "./settings-parts.ts";
import {
  focusOf,
  isPressed,
  mayAct,
  mayPress,
  maySearch,
  SINGLE,
  singleKeyOf,
} from "./shortcuts.ts";
import type { Keys } from "./shortcuts.ts";
import type { Command } from "./suggestions.tsx";

// agent-default (not a user rule): 2026-12-26 — agents offered before anything is typed.
const RECENT = 5;

// agent-default (not a user rule): 2027-01-02 — a prototype: with the field at the foot of a phone's screen, the best match is listed nearest it. An action in Search lists from the top instead, and the device keeps that.
const FROM_TOP = "search-from-top";
const ORDER = "order";

const TOUCH_ONLY = window.matchMedia("(hover: none)");

let paletteIsOpen = false;
let setPaletteOpen: ((open: boolean) => void) | undefined;
let returnFocusTo: HTMLElement | null = null;

export function closeSearch(): void {
  if (paletteIsOpen) {
    paletteIsOpen = false;
    setPaletteOpen?.(false);
    const restore = returnFocusTo;
    returnFocusTo = null;
    if (restore !== null && restore.isConnected) {
      restore.focus({ preventScroll: true });
    }
  }
}

const OPEN: Keys = { key: "k", mod: true };

// The same shortcuts as Amp's web app.
const KEYS = new Map<string, Keys>([
  ["new", { key: "Enter", alt: true }],
  ["new-here", { key: "Enter", alt: true, shift: true }],
  ["previous", { key: "ArrowUp", ctrl: true, alt: true }],
  ["next", { key: "ArrowDown", ctrl: true, alt: true }],
  ["archive", { key: "e", mod: true, shift: true }],
]);

let mountList: (() => void) | undefined;

export function useListNeeded(inView: boolean): boolean {
  const [mounted, setMounted] = useState(inView);
  if (inView && !mounted) {
    setMounted(true);
  }
  useLayoutEffect(() => {
    if (mounted) {
      return undefined;
    }
    mountList = () => flushSync(() => setMounted(true));
    return () => {
      mountList = undefined;
    };
  }, [mounted]);
  return mounted || inView;
}

function rowsNow() {
  mountList?.();
  reveal("threads");
  const rows = [...document.querySelectorAll<HTMLAnchorElement>(".list a[data-agent]")];
  return { rows, at: rows.findIndex((row) => row.getAttribute("aria-current") === "page") };
}

export function pathAfter(family: ReadonlyArray<string> = []): string {
  const { rows, at } = rowsNow();
  const stays = (row: HTMLAnchorElement) => !family.includes(row.dataset["agent"] ?? "");
  const next =
    at === -1 ? rows[0] : (rows.slice(at + 1).find(stays) ?? rows.slice(0, at).findLast(stays));
  return next?.getAttribute("href") ?? "/";
}

function step(by: 1 | -1): void {
  const { rows, at } = rowsNow();
  const row = rows[at === -1 ? (by === 1 ? 0 : rows.length - 1) : at + by];
  row?.click();
  row?.scrollIntoView({ block: "nearest" });
}

type Searched = Command & { readonly alsoFound?: string };

const ALWAYS: ReadonlyArray<Searched> = [
  { name: "new", label: "New thread", run: () => go("/new") },
  { name: "next", label: "Next thread in the list", run: () => step(1) },
  { name: "previous", label: "Previous thread in the list", run: () => step(-1) },
  { name: "keys", label: "Keyboard shortcuts", run: () => showKeys(true) },
  { name: "focus", label: "Focus", alsoFound: "needs you", run: () => go("/focus") },
  {
    name: "scheduled",
    label: "Scheduled",
    alsoFound: "upcoming recurring jobs",
    run: () => go("/scheduled"),
  },
  { name: "archived", label: "Archive", run: () => go("/archive") },
  {
    name: "models",
    label: "Models",
    alsoFound: "providers limits usage",
    run: () => go(MODELS_PATH),
  },
  { name: "cost", label: "Cost", alsoFound: "charged charges bill", run: () => go("/cost") },
  {
    name: "settings",
    label: "Settings",
    run: () => go("/settings"),
  },
];

type IndexedCommand = { readonly command: Command; readonly search: string };

const indexCommand = (command: Searched): IndexedCommand => ({
  command,
  search: plain(`${command.label} ${command.name} ${command.alsoFound ?? ""}`),
});

const ALWAYS_INDEXED: ReadonlyArray<IndexedCommand> = ALWAYS.map(indexCommand);

const SETTINGS: ReadonlyArray<Command> = Object.entries(SETTINGS_PARTS).map(([part, title]) => ({
  name: `settings ${part}`,
  label: `Settings: ${title}`,
  run: () => go(`/settings/${part}`),
}));

const SETTINGS_INDEXED: ReadonlyArray<IndexedCommand> = SETTINGS.map(indexCommand);

const eachByAgents = new WeakMap<ReadonlyArray<AgentRow>, Array<IndexedCommand>>();

function newInEach(agents: ReadonlyArray<AgentRow>): Array<IndexedCommand> {
  const cached = eachByAgents.get(agents);
  if (cached !== undefined) {
    return cached;
  }
  const projects = new Map<string, { name: string; latest: number }>();
  for (const { project, access, archivedAt, askedAt, createdAt } of agents) {
    if (project !== undefined && access === undefined && archivedAt === undefined) {
      const at = askedAt ?? createdAt;
      const existing = projects.get(project.id);
      if (existing === undefined || at > existing.latest) {
        projects.set(project.id, { name: project.name, latest: at });
      }
    }
  }
  const result = [...projects]
    .sort((a, b) => b[1].latest - a[1].latest)
    .map(([id, { name }]) =>
      indexCommand({
        name: `new-in ${id}`,
        label: `New thread in ${name}`,
        run: () => go(newIn(id)),
      }),
    );
  eachByAgents.set(agents, result);
  return result;
}

const knownByAgents = new WeakMap<ReadonlyArray<AgentRow>, Map<string, AgentRow>>();

function knownOf(agents: ReadonlyArray<AgentRow>): Map<string, AgentRow> {
  const cached = knownByAgents.get(agents);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map<string, AgentRow>();
  for (const agent of agents) {
    map.set(agent.id, agent);
  }
  knownByAgents.set(agents, map);
  return map;
}

const topRecentByAgents = new WeakMap<ReadonlyArray<AgentRow>, Array<AgentRow>>();

function recentOf(agents: ReadonlyArray<AgentRow>, selected: string | undefined): Array<AgentRow> {
  let top = topRecentByAgents.get(agents);
  if (top === undefined) {
    const cap = RECENT + 1;
    top = [];
    for (const agent of agents) {
      if (agent.archivedAt !== undefined || agent.parentId !== undefined) {
        continue;
      }
      const tail = top[cap - 1];
      if (top.length < cap || (tail !== undefined && agent.updatedAt > tail.updatedAt)) {
        let pos = top.length === cap ? cap - 1 : top.length;
        while (pos > 0) {
          const prev = top[pos - 1];
          if (prev === undefined || agent.updatedAt <= prev.updatedAt) {
            break;
          }
          top[pos] = prev;
          pos -= 1;
        }
        top[pos] = agent;
      }
    }
    topRecentByAgents.set(agents, top);
  }
  return selected === undefined
    ? top.slice(0, RECENT)
    : top.filter((agent) => agent.id !== selected).slice(0, RECENT);
}

const REPEATED = new Set(["next", "previous"]);

const nothing = () => {};

function toRun(event: KeyboardEvent): (() => void) | undefined {
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    document.activeElement?.matches('input, textarea, select, [contenteditable="true"]') === true
  ) {
    return undefined;
  }
  const focus = focusOf(document);
  if (focus === "desktop") {
    return undefined;
  }
  if (isPressed(event, OPEN)) {
    if (event.repeat) {
      return nothing;
    }
    return paletteIsOpen ? closeSearch : maySearch(focus) ? openSearch : nothing;
  }
  const commands = [...offeredNow(), ...ALWAYS];
  const held = commands.find(({ name }) => {
    const keys = KEYS.get(name);
    return keys !== undefined && isPressed(event, keys);
  });
  if (
    held?.name === "new" &&
    (focus === "dialog" ||
      (focus === "message" && document.querySelector(".box .send[data-queue]") !== null))
  ) {
    return undefined;
  }
  const single = mayPress(focus)
    ? singleKeyOf(
        event,
        commands.map(({ name }) => name),
      )
    : undefined;
  const isForButton = event.key === "Enter" && document.activeElement !== document.body;
  const command = held ?? (isForButton ? undefined : commands.find(({ name }) => name === single));
  if (command === undefined) {
    return undefined;
  }
  if (!mayAct(focus) || (event.repeat && !REPEATED.has(command.name))) {
    return nothing;
  }
  return () => {
    note("key", { command: command.name });
    command.run();
  };
}

function onKey(event: KeyboardEvent): void {
  const run = event.isComposing ? undefined : toRun(event);
  if (run !== undefined) {
    event.preventDefault();
    event.stopPropagation();
    run();
  }
}

function onEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) {
    return;
  }
  if (paletteIsOpen) {
    event.preventDefault();
    closeSearch();
    return;
  }
  const focus = focusOf(document);
  if (focus === "message" || focus === "empty message") {
    document.querySelector<HTMLElement>(":focus")?.blur();
  }
}

export function SearchTrigger() {
  return (
    <button type="button" className="search only-wide palette-trigger" onClick={openSearch}>
      <span className="palette-trigger-icon" aria-hidden="true">
        <SearchIcon />
      </span>
      <span className="palette-trigger-label">Search</span>
      <span className="palette-trigger-shortcut" aria-hidden="true">
        <KeysView keys={OPEN} />
      </span>
    </button>
  );
}

export function FindButton() {
  return (
    <button type="button" className="find" aria-label="Search" onClick={openSearch}>
      <SearchIcon />
    </button>
  );
}

// A phone opens its keyboard only for a field focused during the press's event handler.
export function openSearch(): void {
  if (!paletteIsOpen) {
    returnFocusTo = document.querySelector<HTMLElement>(":focus");
    paletteIsOpen = true;
    flushSync(() => setPaletteOpen?.(true));
  }
  document.querySelector<HTMLElement>(".palette input")?.focus({ preventScroll: true });
}

export const Palette = memo(function Palette({
  agents,
  selected,
}: {
  agents: ReadonlyArray<AgentRow>;
  selected: string | undefined;
}) {
  const [isOpen, setIsOpen] = useState(false);
  useClosedByBack(closeSearch);
  useLayoutEffect(() => {
    setPaletteOpen = setIsOpen;
    return () => {
      if (setPaletteOpen === setIsOpen) {
        setPaletteOpen = undefined;
      }
      paletteIsOpen = false;
    };
  }, []);
  useEffect(() => {
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("keydown", onEscape);
    };
  }, []);
  return (
    <>
      <AllKeys />
      {isOpen && createPortal(<OpenPalette agents={agents} selected={selected} />, document.body)}
    </>
  );
});

type VisibleEntry =
  | { readonly kind: "agent"; readonly id: string; readonly path: string; readonly other: Other }
  | { readonly kind: "action"; readonly id: string; readonly action: Command };

function OpenPalette({
  agents,
  selected,
}: {
  agents: ReadonlyArray<AgentRow>;
  selected: string | undefined;
}) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const [text, setText] = useState("");
  const query = text.trim();
  const narrow = useNarrow();
  const [fromTop, setFromTop] = useState(() => localStorage.getItem(FROM_TOP) !== null);
  const upwards = narrow && !fromTop;
  const now = useMinute();
  const offers = useOffers();
  const {
    matches,
    pending: isSearching,
    problem,
    found,
    corrected,
  } = useMatching(agents, query, true);
  const here = useSaidHere(query);
  const words = corrected ?? query;
  const compiled = useMemo(() => (words === "" ? [] : compileWords(words)), [words]);
  const indexedOffers = useMemo(() => offers.map(indexCommand), [offers]);
  const order = useMemo(
    () =>
      narrow
        ? [
            indexCommand({
              name: ORDER,
              label: fromTop ? "List results from the bottom" : "List results from the top",
              run: () => {
                if (fromTop) {
                  localStorage.removeItem(FROM_TOP);
                } else {
                  localStorage.setItem(FROM_TOP, "1");
                }
                setFromTop(!fromTop);
                document
                  .querySelector<HTMLElement>(".palette input")
                  ?.focus({ preventScroll: true });
              },
            }),
          ]
        : [],
    [narrow, fromTop],
  );
  const actions = useMemo(() => {
    const offered = new Set(offers.map(({ label }) => label));
    const pool =
      query === ""
        ? [...indexedOffers, ...ALWAYS_INDEXED, ...order]
        : [
            ...indexedOffers,
            ...ALWAYS_INDEXED,
            ...order,
            ...SETTINGS_INDEXED,
            ...newInEach(agents).filter(({ command: { label } }) => !offered.has(label)),
          ];
    const result: Array<Command> = [];
    for (const entry of pool) {
      const { name } = entry.command;
      if ((narrow && REPEATED.has(name)) || (name === "keys" && TOUCH_ONLY.matches)) {
        continue;
      }
      if (query === "" || hasCompiledWords(entry.search, compiled)) {
        result.push(entry.command);
      }
    }
    return result;
  }, [agents, offers, indexedOffers, order, query, narrow, compiled]);
  const recent = useMemo(() => recentOf(agents, selected), [agents, selected]);
  const named = useMemo(() => {
    if (query === "") {
      return recent;
    }
    if (compiled.length === 0) {
      return [];
    }
    const matched: Array<AgentRow> = [];
    for (const agent of agents) {
      if (hasCompiledWords(plainName(agent), compiled)) {
        matched.push(agent);
      }
    }
    matched.sort((a, b) => Number(isHelper(a)) - Number(isHelper(b)) || b.updatedAt - a.updatedAt);
    return matched;
  }, [agents, recent, query, compiled]);
  const known = knownOf(agents);
  const [said, helpers] = useMemo(() => {
    const shown = new Set(named);
    const others: Array<Other> = [];
    const appendFound = (
      list: ReadonlyArray<{ agentId: string; row?: string; at: number; excerpt?: Array<string> }>,
    ) => {
      for (const one of list) {
        const agent = known.get(one.agentId);
        if (agent !== undefined && !shown.has(agent)) {
          shown.add(agent);
          others.push({ agent, ...one });
        }
      }
    };
    appendFound(here);
    appendFound(found);
    if (!isSearching) {
      for (const agent of matches) {
        if (!shown.has(agent)) {
          others.push({ agent, at: agent.updatedAt });
        }
      }
    }
    const ownList: Array<Other> = [];
    const helperList: Array<Other> = [];
    for (const item of others) {
      if (isHelper(item.agent)) {
        helperList.push(item);
      } else {
        ownList.push(item);
      }
    }
    return [ownList, helperList] as const;
  }, [known, named, here, found, matches, isSearching]);

  const count = named.length + actions.length + said.length + helpers.length;
  const list = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  useSwipedResults(list);
  const [shown, show] = useState({ query, rows: BATCH });
  const visibleRows = shown.query === query ? shown.rows : BATCH;
  const hasMore = count > visibleRows;
  const [highlight, setHighlight] = useState({ query, index: 0 });

  const drawn = <T,>(rows: ReadonlyArray<T>, before: number) =>
    rows.slice(0, Math.max(0, visibleRows - before));

  const namedDrawn = drawn(named, 0);
  const actionsDrawn = drawn(actions, named.length);
  const saidDrawn = drawn(said, named.length + actions.length);
  const helpersDrawn = drawn(helpers, named.length + actions.length + said.length);

  const entries: Array<VisibleEntry> = [];
  for (const agent of namedDrawn) {
    entries.push({
      kind: "agent",
      id: `${baseId}-o${entries.length}`,
      path: `/a/${agent.id}`,
      other: { agent, at: agent.updatedAt },
    });
  }
  for (const action of actionsDrawn) {
    entries.push({ kind: "action", id: `${baseId}-o${entries.length}`, action });
  }
  for (const other of saidDrawn) {
    entries.push({
      kind: "agent",
      id: `${baseId}-o${entries.length}`,
      path: `/a/${other.agent.id}${other.row === undefined ? "" : `#m${other.row}`}`,
      other,
    });
  }
  for (const other of helpersDrawn) {
    entries.push({
      kind: "agent",
      id: `${baseId}-o${entries.length}`,
      path: `/a/${other.agent.id}${other.row === undefined ? "" : `#m${other.row}`}`,
      other,
    });
  }

  const activeIndex =
    entries.length === 0
      ? -1
      : highlight.query === query
        ? Math.min(Math.max(0, highlight.index), entries.length - 1)
        : 0;
  const activeId = activeIndex >= 0 ? entries[activeIndex]?.id : undefined;

  const pagingRef = useRef({ query, count, visibleRows });
  const highlightRef = useRef({ query, activeIndex });
  useLayoutEffect(() => {
    pagingRef.current = { query, count, visibleRows };
    highlightRef.current = { query, activeIndex };
  }, [query, count, visibleRows, activeIndex]);

  useEffect(() => {
    const sentinel = moreRef.current;
    if (!hasMore || sentinel === null) {
      return undefined;
    }
    const next = new IntersectionObserver(
      (observed) => {
        if (observed.some((entry) => entry.isIntersecting)) {
          const current = pagingRef.current;
          show({ query: current.query, rows: current.visibleRows + BATCH });
        }
      },
      { rootMargin: "240px 0px" },
    );
    next.observe(sentinel);
    return () => next.disconnect();
  }, [hasMore]);

  const scrollOptionIntoView = (optionIndex: number) => {
    const el = document.getElementById(`${baseId}-o${optionIndex}`);
    el?.scrollIntoView({ block: "nearest" });
  };

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const towardsNext = upwards ? "ArrowUp" : "ArrowDown";
    const towardsPrevious = upwards ? "ArrowDown" : "ArrowUp";
    if (event.key === towardsNext) {
      event.preventDefault();
      if (count === 0) {
        return;
      }
      const next = activeIndex + 1 >= entries.length ? 0 : activeIndex + 1;
      setHighlight({ query, index: next });
      scrollOptionIntoView(next);
      return;
    }
    if (event.key === towardsPrevious) {
      event.preventDefault();
      if (count === 0) {
        return;
      }
      if (activeIndex <= 0) {
        if (count > visibleRows) {
          flushSync(() => show({ query, rows: count }));
        }
        const last = count - 1;
        setHighlight({ query, index: last });
        scrollOptionIntoView(last);
      } else {
        const prev = activeIndex - 1;
        setHighlight({ query, index: prev });
        scrollOptionIntoView(prev);
      }
      return;
    }
    if (event.key === "Home") {
      if (entries.length > 0) {
        event.preventDefault();
        setHighlight({ query, index: 0 });
        scrollOptionIntoView(0);
      }
      return;
    }
    if (event.key === "End") {
      if (count > 0) {
        event.preventDefault();
        if (count > visibleRows) {
          flushSync(() => show({ query, rows: count }));
        }
        const last = count - 1;
        setHighlight({ query, index: last });
        scrollOptionIntoView(last);
      }
      return;
    }
    if (event.key === "Enter" && activeIndex >= 0) {
      const selectedEntry = entries[activeIndex];
      if (selectedEntry === undefined) {
        return;
      }
      event.preventDefault();
      if (selectedEntry.kind === "agent") {
        if (event.metaKey || event.ctrlKey || event.altKey) {
          window.open(selectedEntry.path, "_blank", "noopener,noreferrer");
        } else {
          closeSearch();
          go(selectedEntry.path);
        }
      } else {
        if (selectedEntry.action.name !== ORDER) {
          closeSearch();
        }
        selectedEntry.action.run();
      }
    }
  };

  const handleHighlight = useCallback((at: number) => {
    const current = highlightRef.current;
    if (at !== current.activeIndex) {
      setHighlight({ query: current.query, index: at });
    }
  }, []);

  const renderAgent = (other: Other, idx: number) => (
    <AgentResult
      key={other.agent.id}
      id={`${baseId}-o${idx}`}
      index={idx}
      highlighted={idx === activeIndex}
      onHighlight={handleHighlight}
      agent={other.agent}
      row={other.row}
      at={other.at}
      now={now}
      starter={
        other.agent.parentId === undefined ? undefined : parentOf(agents, other.agent.id)?.name
      }
      excerpt={other.excerpt}
    />
  );
  const renderAction = (action: Command, idx: number) => (
    <ActionResult
      key={action.name}
      id={`${baseId}-o${idx}`}
      index={idx}
      highlighted={idx === activeIndex}
      onHighlight={handleHighlight}
      action={action}
    />
  );

  const actionsOffset = namedDrawn.length;
  const saidOffset = actionsOffset + actionsDrawn.length;
  const helpersOffset = saidOffset + saidDrawn.length;

  const layerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const saved: Array<{ el: Element; ariaHidden: string | null }> = [];
    for (const child of document.body.children) {
      if (child === layer || child.localName === "script" || child.localName === "style") {
        continue;
      }
      saved.push({
        el: child,
        ariaHidden: child.getAttribute("aria-hidden"),
      });
      child.setAttribute("aria-hidden", "true");
    }
    return () => {
      for (const { el, ariaHidden } of saved) {
        if (ariaHidden === null) {
          el.removeAttribute("aria-hidden");
        } else {
          el.setAttribute("aria-hidden", ariaHidden);
        }
      }
    };
  }, []);

  return (
    <div ref={layerRef}>
      <SearchDialog.StaticRoot id={baseId}>
        <div role="presentation" className="palette-backdrop" onClick={closeSearch} />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search"
          className="palette palette-popup"
          data-upwards={upwards ? "" : undefined}
          onKeyDown={(event) => {
            if (event.key !== "Tab") {
              return;
            }
            const controls = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                "input, button:not([tabindex='-1'])",
              ),
            ];
            const first = controls[0];
            const last = controls.at(-1);
            if (first === undefined || last === undefined) {
              return;
            }
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          <SearchDialog.Form onSubmit={(event) => event.preventDefault()}>
            <SearchDialog.StaticInput
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              onKeyDown={onInputKeyDown}
              aria-expanded={count > 0}
              aria-controls={listId}
              aria-activedescendant={activeId}
              placeholder={narrow ? "Search" : "Search agents, actions and what was said"}
            />
            <SearchDialog.StaticClose aria-label="Close search" onClick={closeSearch} />
          </SearchDialog.Form>
          <div className="palette-results">
            <SearchDialog.StaticStatus>
              {isSearching ? "Searching" : `${count} ${count === 1 ? "result" : "results"}`}
            </SearchDialog.StaticStatus>
            {corrected !== undefined && count > 0 && (
              <p className="corrected">
                Nothing has “{query}”. These have “{corrected}”.
              </p>
            )}
            <div
              ref={list}
              id={listId}
              role="listbox"
              aria-label="Results"
              className="palette-list"
            >
              <Section title={query === "" ? "Recent" : "Threads"}>
                {namedDrawn.map((agent, idx) => renderAgent({ agent, at: agent.updatedAt }, idx))}
              </Section>
              <Section title="Actions">
                {actionsDrawn.map((action, idx) => renderAction(action, actionsOffset + idx))}
              </Section>
              <Section title="Said in">
                {saidDrawn.map((other, idx) => renderAgent(other, saidOffset + idx))}
              </Section>
              <Section title="Started by agents">
                {helpersDrawn.map((other, idx) => renderAgent(other, helpersOffset + idx))}
              </Section>
              {hasMore && <div ref={moreRef} aria-hidden="true" />}
            </div>
            {problem !== undefined && <SearchDialog.Message>{problem}</SearchDialog.Message>}
            {count === 0 && problem === undefined && (
              <SearchDialog.Message>
                {isSearching ? "Searching…" : "Nothing found."}
              </SearchDialog.Message>
            )}
          </div>
        </div>
      </SearchDialog.StaticRoot>
    </div>
  );
}

// agent-default (not a user rule): 2026-12-30 — about two screens of matches before drawing the next screens as the list scrolls.
const BATCH = 20;

type Other = {
  agent: AgentRow;
  row?: string;
  at: number;
  excerpt?: Array<string>;
};

const isHelper = (agent: AgentRow): boolean => agent.parentId !== undefined;

const plainNames = new WeakMap<AgentRow, string>();

function plainName(agent: AgentRow): string {
  const known = plainNames.get(agent);
  if (known !== undefined) {
    return known;
  }
  const name = plain(agent.name);
  plainNames.set(agent, name);
  return name;
}

function Section({ title, children }: { title: string; children: ReadonlyArray<ReactNode> }) {
  return children.length === 0 ? null : (
    <div role="group" aria-label={title} className="found">
      <div className="quiet" aria-hidden="true">
        {title}
      </div>
      {children}
    </div>
  );
}

const AgentResult = memo(function AgentResult({
  id,
  index,
  highlighted,
  onHighlight,
  agent,
  row,
  at,
  now,
  starter,
  excerpt,
}: {
  id: string;
  index: number;
  highlighted: boolean;
  onHighlight: (index: number) => void;
  agent: AgentRow;
  row: string | undefined;
  at: number;
  now: number;
  starter: string | undefined;
  excerpt: Array<string> | undefined;
}) {
  const path = `/a/${agent.id}${row === undefined ? "" : `#m${row}`}`;
  return (
    <a
      id={id}
      role="option"
      tabIndex={-1}
      href={path}
      aria-selected={highlighted}
      data-highlighted={highlighted ? "" : undefined}
      className="palette-option"
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") {
          onHighlight(index);
        }
      }}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          closeSearch();
          go(path);
        }
      }}
    >
      <span className="result">
        <SearchDialog.ResultTitle>{agent.name}</SearchDialog.ResultTitle>
        <span className="quiet">
          {agent.archivedAt !== undefined && "Archived · "}
          {ago(at, now)}
        </span>
      </span>
      {starter !== undefined && <span className="quiet starter">Started by {starter}</span>}
      {excerpt !== undefined && (
        <SearchDialog.ResultExcerpt>
          {excerpt
            .map(withoutMarks)
            .map((piece, pieceIndex) =>
              pieceIndex % 2 === 1 ? <mark key={pieceIndex}>{piece}</mark> : piece,
            )}
        </SearchDialog.ResultExcerpt>
      )}
    </a>
  );
});

const ActionResult = memo(function ActionResult({
  id,
  index,
  highlighted,
  onHighlight,
  action,
}: {
  id: string;
  index: number;
  highlighted: boolean;
  onHighlight: (index: number) => void;
  action: Command;
}) {
  const single = SINGLE.get(action.name);
  const keys = single === undefined ? KEYS.get(action.name) : { key: single };
  return (
    <button
      id={id}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={highlighted}
      data-highlighted={highlighted ? "" : undefined}
      className="palette-option"
      data-command=""
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") {
          onHighlight(index);
        }
      }}
      onClick={(event) => {
        event.preventDefault();
        if (action.name !== ORDER) {
          closeSearch();
        }
        action.run();
      }}
    >
      <CommandIcon name={action.name} />
      <span className="result">
        <SearchDialog.ResultTitle>{action.label}</SearchDialog.ResultTitle>
        {keys !== undefined && <KeysView keys={keys} />}
      </span>
    </button>
  );
});

const withoutMarks = (piece: string): string => piece.replaceAll(/\*\*|`/g, "");
