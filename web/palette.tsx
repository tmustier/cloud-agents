import { reveal } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { SearchDialog } from "@earendil-works/elanor-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useMatching } from "./matching.ts";
import { useSwipedResults } from "./swipe-results.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { parentOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { hasWords, plain } from "../src/search-words.ts";
import { ago } from "./agent-list.tsx";
import { go, MODELS_PATH, newIn, useClosedByBack, useNarrow } from "./hooks.ts";
import { holdKeyboard } from "./keyboard.ts";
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

const palette = SearchDialog.createHandle();

export function closeSearch(): void {
  if (palette.isOpen) {
    palette.close();
  }
}

const OPEN: Keys = { key: "k", mod: true };

/** The shortcuts of Amp's web app. */
const KEYS = new Map<string, Keys>([
  ["new", { key: "Enter", alt: true }],
  ["new-here", { key: "Enter", alt: true, shift: true }],
  ["previous", { key: "ArrowUp", ctrl: true, alt: true }],
  ["next", { key: "ArrowDown", ctrl: true, alt: true }],
  ["archive", { key: "e", mod: true, shift: true }],
]);

let mountList: (() => void) | undefined;

/** Keeps Threads mounted once seen, or once a shortcut has asked for its rows. */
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

/** The rows of the list as it shows them now, and which of them is open. */
function rowsNow() {
  mountList?.();
  reveal("threads");
  const rows = [...document.querySelectorAll<HTMLAnchorElement>(".list a[data-agent]")];
  return { rows, at: rows.findIndex((row) => row.getAttribute("aria-current") === "page") };
}

/** Where to go once the agent on screen and `family`, those it started, are out of the way: the one after them in the list, else the one before, or the first when it stands in a folded group. */
export function pathAfter(family: ReadonlyArray<string> = []): string {
  const { rows, at } = rowsNow();
  const stays = (row: HTMLAnchorElement) => !family.includes(row.dataset["agent"] ?? "");
  const next =
    at === -1 ? rows[0] : (rows.slice(at + 1).find(stays) ?? rows.slice(0, at).findLast(stays));
  return next?.getAttribute("href") ?? "/";
}

/** Opens the agent `by` rows further down the list, as the list shows them now. */
function step(by: 1 | -1): void {
  const { rows, at } = rowsNow();
  const row = rows[at === -1 ? (by === 1 ? 0 : rows.length - 1) : at + by];
  row?.click();
  row?.scrollIntoView({ block: "nearest" });
}

const ALWAYS: ReadonlyArray<Command> = [
  { name: "new", label: "New agent", run: () => go("/new") },
  { name: "next", label: "Next agent in the list", run: () => step(1) },
  { name: "previous", label: "Previous agent in the list", run: () => step(-1) },
  { name: "keys", label: "Show keyboard shortcuts", run: () => showKeys(true) },
  { name: "focus", label: "Focus: what needs you, one at a time", run: () => go("/focus") },
  {
    name: "scheduled",
    label: "Scheduled: upcoming and recurring jobs",
    run: () => go("/scheduled"),
  },
  { name: "archived", label: "Archive: threads you’ve archived", run: () => go("/archive") },
  {
    name: "models",
    label: "Models: providers, limits and usage",
    run: () => go(MODELS_PATH),
  },
  { name: "cost", label: "Cost: what you’re charged", run: () => go("/cost") },
  {
    name: "settings",
    label: "Settings",
    run: () => go("/settings"),
  },
];

/** Each part of the settings, once something is typed. */
const SETTINGS: ReadonlyArray<Command> = Object.entries(SETTINGS_PARTS).map(([part, title]) => ({
  name: `settings ${part}`,
  label: `Settings: ${title}`,
  run: () => go(`/settings/${part}`),
}));

/** A new agent in each project of the list, by the project it was last asked something in. */
function newInEach(agents: ReadonlyArray<AgentRow>): Array<Command> {
  const projects = new Map<string, string>();
  for (const { project, access, archivedAt } of agents.toSorted(
    (a, b) => (b.askedAt ?? b.createdAt) - (a.askedAt ?? a.createdAt),
  )) {
    if (project !== undefined && access === undefined && archivedAt === undefined) {
      projects.set(project.id, project.name);
    }
  }
  return [...projects].map(([id, name]) => ({
    name: `new-in ${id}`,
    label: `New agent in ${name}`,
    run: () => go(newIn(id)),
  }));
}

/** The commands that a held key runs again. */
const REPEATED = new Set(["next", "previous"]);

const nothing = () => {};

/** What a press does; undefined when it is for whatever has the keyboard, which gets no shortcut that is refused. */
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
    return palette.isOpen
      ? () => palette.close()
      : maySearch(focus)
        ? () => palette.open(null)
        : nothing;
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
  // Enter on a button is for the button.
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

/** Esc leaves the message box, so that single keys work; one that closes a list of suggestions does only that. */
function onEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) {
    return;
  }
  const focus = focusOf(document);
  if (focus === "message" || focus === "empty message") {
    document.querySelector<HTMLElement>(":focus")?.blur();
  }
}

export function SearchTrigger() {
  return (
    <SearchDialog.Trigger
      handle={palette}
      className="search only-wide"
      shortcut={<KeysView keys={OPEN} />}
      onClick={holdKeyboard}
    >
      Search
    </SearchDialog.Trigger>
  );
}

/** A phone opens its keyboard only for a field that takes the focus during the press. */
export function openSearch(): void {
  flushSync(() => palette.open(null));
  document.querySelector<HTMLElement>(".palette input")?.focus({ preventScroll: true });
}

/** Finds any agent, action or thing said, from a press of ⌘K or the list's search. */
export function Palette({
  agents,
  selected,
}: {
  agents: ReadonlyArray<AgentRow>;
  selected: string | undefined;
}) {
  const [text, setText] = useState("");
  const narrow = useNarrow();
  useClosedByBack(closeSearch);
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
      <SearchDialog.Root
        handle={palette}
        onOpenChangeComplete={(isOpen) => {
          if (!isOpen) {
            setText("");
          }
        }}
      >
        <SearchDialog.Popup
          aria-label="Search"
          className="palette"
          value={text}
          onValueChange={setText}
        >
          <SearchDialog.Form onSubmit={(event) => event.preventDefault()}>
            <SearchDialog.Input
              placeholder={narrow ? "Search" : "Search agents, actions and what was said"}
            />
            <SearchDialog.Close aria-label="Close search" />
          </SearchDialog.Form>
          <Results agents={agents} selected={selected} query={text.trim()} />
        </SearchDialog.Popup>
      </SearchDialog.Root>
    </>
  );
}

function Results({
  agents,
  selected,
  query,
}: {
  agents: ReadonlyArray<AgentRow>;
  selected: string | undefined;
  query: string;
}) {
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
  const narrow = useNarrow();
  const each = useMemo(() => newInEach(agents), [agents]);
  const offered = new Set(offers.map(({ label }) => label));
  const actions = [
    ...offers,
    ...ALWAYS,
    ...(query === "" ? [] : [...SETTINGS, ...each.filter(({ label }) => !offered.has(label))]),
  ].filter(
    ({ label, name }) =>
      !(narrow && REPEATED.has(name)) &&
      (query === "" || hasWords(plain(`${label} ${name}`), words)),
  );
  const named = useMemo(
    () =>
      query === ""
        ? agents
            .filter(
              (agent) =>
                agent.archivedAt === undefined &&
                agent.parentId === undefined &&
                agent.id !== selected,
            )
            .toSorted((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, RECENT)
        : agents
            .filter((agent) => hasWords(plainName(agent), words))
            .toSorted(
              (a, b) => Number(isHelper(a)) - Number(isHelper(b)) || b.updatedAt - a.updatedAt,
            ),
    [agents, selected, query, words],
  );
  const known = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const [said, helpers] = useMemo(() => {
    const shown = new Set(named);
    const others: Array<Other> = [...here, ...found].flatMap((one) => {
      const agent = known.get(one.agentId);
      if (agent === undefined || shown.has(agent)) {
        return [];
      }
      shown.add(agent);
      return [{ agent, ...one }];
    });
    // The answer puts them in another order, which would move what a finger is on its way to.
    if (!isSearching) {
      for (const agent of matches) {
        if (!shown.has(agent)) {
          others.push({ agent, at: agent.updatedAt });
        }
      }
    }
    return [
      others.filter(({ agent }) => !isHelper(agent)),
      others.filter(({ agent }) => isHelper(agent)),
    ];
  }, [known, named, here, found, matches, isSearching]);
  const count = named.length + actions.length + said.length + helpers.length;
  const list = useRef<HTMLDivElement>(null);
  useSwipedResults(list);
  const [shown, show] = useState({ query, rows: BATCH });
  if (shown.query !== query) {
    show({ query, rows: BATCH });
  }
  useEffect(() => {
    const root = list.current;
    if (count <= shown.rows || root === null) {
      return undefined;
    }
    const next = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        show({ query, rows: shown.rows + BATCH });
      }
    });
    for (const row of [...root.querySelectorAll("[role=option]")].slice(-BATCH / 2)) {
      next.observe(row);
    }
    // Base UI navigates to the last mounted option on End or a wrap from the first.
    const jump = (event: KeyboardEvent) => {
      if (
        event.key === "End" ||
        (event.key === "ArrowUp" &&
          root.querySelector("[role=option][data-highlighted]") ===
            root.querySelector("[role=option]"))
      ) {
        flushSync(() => show({ query, rows: count }));
      }
    };
    window.addEventListener("keydown", jump, { capture: true });
    return () => {
      next.disconnect();
      window.removeEventListener("keydown", jump, { capture: true });
    };
  }, [query, shown.rows, count, named, actions.length, said, helpers]);
  /** The first `shown.rows` of all sections, of which `before` stand above. */
  const drawn = <T,>(rows: ReadonlyArray<T>, before: number) =>
    rows.slice(0, Math.max(0, shown.rows - before));
  const result = ({ agent, row, at, excerpt }: Other) => (
    <AgentResult
      key={agent.id}
      agent={agent}
      row={row}
      at={at}
      starter={parentOf(agents, agent.id)?.name}
      excerpt={excerpt}
    />
  );
  return (
    <SearchDialog.Results>
      <SearchDialog.Status>
        {isSearching ? "Searching" : `${count} ${count === 1 ? "result" : "results"}`}
      </SearchDialog.Status>
      {corrected !== undefined && count > 0 && (
        <p className="corrected">
          Nothing has “{query}”. These have “{corrected}”.
        </p>
      )}
      <SearchDialog.List ref={list} aria-label="Results">
        <Section title={query === "" ? "Recent" : "Threads"}>
          {drawn(named, 0).map((agent) => result({ agent, at: agent.updatedAt }))}
        </Section>
        <Section title="Actions">
          {drawn(actions, named.length).map((action) => (
            <ActionResult key={action.name} action={action} />
          ))}
        </Section>
        <Section title="Said in">{drawn(said, named.length + actions.length).map(result)}</Section>
        <Section title="Started by agents">
          {drawn(helpers, named.length + actions.length + said.length).map(result)}
        </Section>
      </SearchDialog.List>
      {problem !== undefined && <SearchDialog.Message>{problem}</SearchDialog.Message>}
      {count === 0 && problem === undefined && (
        <SearchDialog.Message>{isSearching ? "Searching…" : "Nothing found."}</SearchDialog.Message>
      )}
    </SearchDialog.Results>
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
  agent,
  row,
  at,
  starter,
  excerpt,
}: {
  agent: AgentRow;
  /** The row of its chat to show. */
  row: string | undefined;
  at: number;
  /** The name of the agent that started it. */
  starter: string | undefined;
  excerpt: Array<string> | undefined;
}) {
  const now = useMinute();
  const path = `/a/${agent.id}${row === undefined ? "" : `#m${row}`}`;
  return (
    <SearchDialog.Result
      href={path}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          palette.close();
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
            .map((piece, index) => (index % 2 === 1 ? <mark key={index}>{piece}</mark> : piece))}
        </SearchDialog.ResultExcerpt>
      )}
    </SearchDialog.Result>
  );
});

function ActionResult({ action }: { action: Command }) {
  const single = SINGLE.get(action.name);
  const keys = single === undefined ? KEYS.get(action.name) : { key: single };
  return (
    <SearchDialog.Result
      href=""
      value={`action:${action.name}`}
      render={<button type="button" />}
      nativeButton
      onClick={(event) => {
        event.preventDefault();
        palette.close();
        action.run();
      }}
    >
      <span className="result">
        <SearchDialog.ResultTitle>{action.label}</SearchDialog.ResultTitle>
        {keys !== undefined && <KeysView keys={keys} />}
      </span>
    </SearchDialog.Result>
  );
}

/** What was said without Markdown's signs for bold and code, which an excerpt doesn't draw. */
const withoutMarks = (piece: string): string => piece.replaceAll(/\*\*|`/g, "");
