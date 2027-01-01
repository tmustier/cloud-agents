import { Composer } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { RefObject } from "react";
import type { MessageChip } from "./draft.ts";

export type Command = { name: string; label: string; run: () => void };

type Item =
  | { kind: "file"; key: string; path: string }
  | { kind: "command"; key: string; command: Command };

const TRIGGERS = [{ character: "@" }, { character: "/", position: "start" as const }];

// agent-default (not a user rule): 2026-12-22
const MOST_SHOWN = 30;

/** Files whose path has every part of `query`, those with it in their name first. */
function filesFor(files: ReadonlyArray<string>, query: string): Array<Item> {
  const wanted = query.toLowerCase();
  const inName: Array<string> = [];
  const inPath: Array<string> = [];
  for (const path of files) {
    const low = path.toLowerCase();
    if (low.slice(low.lastIndexOf("/") + 1).includes(wanted)) {
      inName.push(path);
    } else if (low.includes(wanted)) {
      inPath.push(path);
    }
  }
  return [...inName, ...inPath]
    .slice(0, MOST_SHOWN)
    .map((path) => ({ kind: "file", key: path, path }));
}

export type FileSuggestionsPhase =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly files: ReadonlyArray<string> }
  | { readonly state: "failed"; readonly error: string };

const IDLE_FILES: FileSuggestionsPhase = { state: "idle" };
const LOADING_FILES: FileSuggestionsPhase = { state: "loading" };

/** What `@` and `/` offer while a message is written. */
export const Suggestions = memo(function Suggestions({
  listFiles,
  commands,
  actionsRef,
}: {
  listFiles: (() => Promise<Array<string>>) | undefined;
  commands: ReadonlyArray<Command>;
  actionsRef: RefObject<ComposerActions<MessageChip> | null>;
}) {
  const match = Composer.useSuggestionMatch(TRIGGERS);
  const wantsFiles = match?.character === "@" && listFiles !== undefined;
  const [outcome, setOutcome] = useState<{
    readonly listFiles: () => Promise<Array<string>>;
    readonly phase: Extract<FileSuggestionsPhase, { state: "ready" | "failed" }>;
  }>();
  const [wasWantingFiles, setWasWantingFiles] = useState(wantsFiles);
  if (wasWantingFiles !== wantsFiles) {
    setWasWantingFiles(wantsFiles);
    if (outcome !== undefined) {
      setOutcome(undefined);
    }
  }
  useEffect(() => {
    if (!wantsFiles) {
      return undefined;
    }
    let current = true;
    listFiles().then(
      (found) => {
        if (current) {
          setOutcome({ listFiles, phase: { state: "ready", files: found } });
        }
      },
      (error: unknown) => {
        if (current) {
          setOutcome({ listFiles, phase: { state: "failed", error: problemOf(error).text } });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [wantsFiles, listFiles]);

  const filePhase: FileSuggestionsPhase = useMemo(
    () =>
      !wantsFiles ? IDLE_FILES : outcome?.listFiles === listFiles ? outcome.phase : LOADING_FILES,
    [wantsFiles, outcome, listFiles],
  );

  const results = useMemo(() => {
    if (match === null || (match.character === "@" && listFiles === undefined)) {
      return undefined;
    }
    const items: Array<Item> =
      match.character === "@"
        ? filePhase.state === "ready"
          ? filesFor(filePhase.files, match.query)
          : []
        : commands
            .filter(({ name }) => name.startsWith(match.query.toLowerCase()))
            .map((command) => ({ kind: "command", key: command.name, command }));
    return { match, items };
  }, [match, filePhase, commands, listFiles]);

  return (
    <Composer.Suggestions
      match={match}
      results={results}
      onItemPick={(item, { range }) => {
        if (item.kind === "command") {
          actionsRef.current?.insert("", { at: range });
          item.command.run();
          return;
        }
        const { path } = item;
        const label = path.slice(path.lastIndexOf("/") + 1);
        const chip = { kind: "path" as const, id: `path:${crypto.randomUUID()}`, label, path };
        actionsRef.current?.insert(chip, { at: range, space: true });
      }}
    >
      <Composer.SuggestionStatus />
      <Composer.SuggestionPortal>
        <Composer.SuggestionPositioner>
          <Composer.SuggestionPopup>
            <Composer.SuggestionList aria-label={wantsFiles ? "Files" : "Commands"}>
              {results?.items.map((item, index) => (
                <Composer.SuggestionItem key={item.key} index={index} className="suggestion">
                  {item.kind === "file" ? (
                    <bdi>{item.path}</bdi>
                  ) : (
                    <>
                      /{item.command.name} <span className="quiet">{item.command.label}</span>
                    </>
                  )}
                </Composer.SuggestionItem>
              ))}
            </Composer.SuggestionList>
            {wantsFiles && (
              <Composer.SuggestionEmpty>
                {filePhase.state === "failed"
                  ? filePhase.error
                  : filePhase.state === "ready"
                    ? "No matching files"
                    : "Opening the agent's machine…"}
              </Composer.SuggestionEmpty>
            )}
          </Composer.SuggestionPopup>
        </Composer.SuggestionPositioner>
      </Composer.SuggestionPortal>
    </Composer.Suggestions>
  );
});
