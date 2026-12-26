import { KeyboardKey, KeyboardShortcut, SearchDialog } from "@earendil-works/elanor-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { matching } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Found } from "../src/said.ts";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { go, newIn, problemOf, useNarrow } from "./hooks.ts";
import { offeredNow, useOffers } from "./offered.ts";
import { focusOf, isPressed, keyNames, mayAct, maySearch } from "./shortcuts.ts";
import type { Keys } from "./shortcuts.ts";
import type { Command } from "./suggestions.tsx";

// agent-default (not a user rule): 2026-12-26 — agents offered before anything is typed.
const RECENT = 5;
// agent-default (not a user rule): 2026-12-26 — how long typing rests before what was said is searched.
const REST_MS = 150;

const palette = SearchDialog.createHandle();

const OPEN: Keys = { key: "k", mod: true };

/** The shortcuts of Amp's web app. */
const KEYS = new Map<string, Keys>([
  ["new", { key: "Enter", alt: true }],
  ["new-here", { key: "Enter", alt: true, shift: true }],
  ["previous", { key: "ArrowUp", ctrl: true, alt: true }],
  ["next", { key: "ArrowDown", ctrl: true, alt: true }],
  ["archive", { key: "e", mod: true, shift: true }],
]);

/** Opens the agent `by` rows further down the list, as the list shows them now. */
function step(by: 1 | -1): void {
  const rows = [...document.querySelectorAll<HTMLAnchorElement>(".list li > a")];
  const at = rows.findIndex((row) => row.getAttribute("aria-current") === "page");
  const row = rows[at === -1 ? (by === 1 ? 0 : rows.length - 1) : at + by];
  row?.click();
  row?.scrollIntoView({ block: "nearest" });
}

const ALWAYS: ReadonlyArray<Command> = [
  { name: "new", label: "New agent", run: () => go("/new") },
  { name: "next", label: "Next agent in the list", run: () => step(1) },
  { name: "previous", label: "Previous agent in the list", run: () => step(-1) },
  { name: "all-usage", label: "Usage of all agents", run: () => go("/usage") },
  {
    name: "settings",
    label: "Settings: sign-ins, keys, connections and secrets",
    run: () => go("/settings"),
  },
];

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
  const command = [...ALWAYS, ...offeredNow()].find(({ name }) => {
    const keys = KEYS.get(name);
    return keys !== undefined && isPressed(event, keys);
  });
  if (command === undefined) {
    return undefined;
  }
  return mayAct(focus) && (!event.repeat || REPEATED.has(command.name)) ? command.run : nothing;
}

function onKey(event: KeyboardEvent): void {
  const run = event.isComposing ? undefined : toRun(event);
  if (run !== undefined) {
    event.preventDefault();
    event.stopPropagation();
    run();
  }
}

export function SearchTrigger() {
  return (
    <SearchDialog.Trigger
      handle={palette}
      className="search only-wide"
      shortcut={<KeysView keys={OPEN} />}
    >
      Search
    </SearchDialog.Trigger>
  );
}

export const openSearch = (): void => palette.open(null);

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
  useEffect(() => {
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);
  return (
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
  const { found, problem, isSearching } = useSaid(query);
  const words = query.toLowerCase().split(/\s+/);
  const narrow = useNarrow();
  const each = useMemo(() => newInEach(agents), [agents]);
  const offered = new Set(offers.map(({ label }) => label));
  const actions = [
    ...offers,
    ...ALWAYS,
    ...(query === "" ? [] : each.filter(({ label }) => !offered.has(label))),
  ].filter(
    ({ label, name }) =>
      !(narrow && REPEATED.has(name)) &&
      words.every((word) => `${label} ${name}`.toLowerCase().includes(word)),
  );
  const named = useMemo(
    () =>
      query === ""
        ? agents
            .filter((agent) => agent.archivedAt === undefined && agent.id !== selected)
            .toSorted((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, RECENT)
        : matching(agents, query),
    [agents, selected, query],
  );
  const known = new Map(agents.map((agent) => [agent.id, agent]));
  const said = found.flatMap((one) => {
    const agent = known.get(one.agentId);
    return agent === undefined ? [] : [{ agent, ...one }];
  });
  const count = named.length + actions.length + said.length;
  return (
    <SearchDialog.Results>
      <SearchDialog.Status>
        {isSearching ? "Searching" : `${count} ${count === 1 ? "result" : "results"}`}
      </SearchDialog.Status>
      <SearchDialog.List aria-label="Results">
        <Section title={query === "" ? "Recent agents" : "Agents"} count={named.length}>
          {named.map((agent) => (
            <AgentResult key={agent.id} agent={agent} at={agent.updatedAt} />
          ))}
        </Section>
        <Section title="Actions" count={actions.length}>
          {actions.map((action) => (
            <ActionResult key={action.name} action={action} />
          ))}
        </Section>
        <Section title="Said in" count={said.length}>
          {said.map(({ agent, row, at, excerpt }) => (
            <AgentResult key={agent.id} agent={agent} row={row} at={at}>
              <SearchDialog.ResultExcerpt>
                {excerpt
                  .map(withoutMarks)
                  .map((piece, index) =>
                    index % 2 === 1 ? <mark key={index}>{piece}</mark> : piece,
                  )}
              </SearchDialog.ResultExcerpt>
            </AgentResult>
          ))}
        </Section>
      </SearchDialog.List>
      {problem !== undefined && <SearchDialog.Message>{problem}</SearchDialog.Message>}
      {count === 0 && problem === undefined && (
        <SearchDialog.Message>{isSearching ? "Searching…" : "Nothing found."}</SearchDialog.Message>
      )}
    </SearchDialog.Results>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return count === 0 ? null : (
    <div role="group" aria-label={title} className="found">
      <div className="quiet" aria-hidden="true">
        {title}
      </div>
      {children}
    </div>
  );
}

function AgentResult({
  agent,
  row,
  at,
  children,
}: {
  agent: AgentRow;
  /** The row of its chat to show. */
  row?: string;
  at: number;
  children?: ReactNode;
}) {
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
          {ago(at)}
        </span>
      </span>
      {children}
    </SearchDialog.Result>
  );
}

function ActionResult({ action }: { action: Command }) {
  const keys = KEYS.get(action.name);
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

function KeysView({ keys }: { keys: Keys }) {
  return (
    <KeyboardShortcut className="only-keys">
      {keyNames(keys).map((name) => (
        <KeyboardKey key={name}>{name}</KeyboardKey>
      ))}
    </KeyboardShortcut>
  );
}

/** What was said without Markdown's signs for bold and code, which an excerpt doesn't draw. */
const withoutMarks = (piece: string): string => piece.replaceAll(/\*\*|`/g, "");

const NOTHING: Array<Found> = [];

/** What was said that has every word of `query`; the last answer stays while the next one is found. */
function useSaid(query: string) {
  const [answer, setAnswer] = useState<{ query: string; found: Array<Found>; problem?: string }>({
    query: "",
    found: NOTHING,
  });
  useEffect(() => {
    if (query === "") {
      return undefined;
    }
    let isCurrent = true;
    const settle = (found: Array<Found>, problem?: string) => {
      if (isCurrent) {
        setAnswer(problem === undefined ? { query, found } : { query, found, problem });
      }
    };
    const rest = setTimeout(() => {
      api.search(query).then(settle, (error: unknown) => settle(NOTHING, problemOf(error).text));
    }, REST_MS);
    return () => {
      isCurrent = false;
      clearTimeout(rest);
    };
  }, [query]);
  return query === ""
    ? { found: NOTHING, problem: undefined, isSearching: false }
    : { found: answer.found, problem: answer.problem, isSearching: answer.query !== query };
}
