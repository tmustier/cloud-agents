import { useEffect, useMemo, useState } from "react";
import { Loading } from "./cloud.tsx";
import { PanelHead } from "./panel.tsx";
import type { AgentChanges, ChangedFile } from "../src/changes.ts";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { Diff } from "./diff.tsx";
import type { CommentDraft } from "./diff.tsx";
import { problemOf, useShown } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import type { LineComment } from "./line-comment.ts";
import { Notice } from "./notice.tsx";

// agent-default (not a user rule): 2026-12-22 — a longer diff starts closed.
const OPEN_CHARS = 8000;

const EMPTY = {
  live: "No changed files in this agent’s workspace.",
  saved: "No changed files in this agent’s workspace.",
  none: "No changes recorded from a sandbox yet.",
  runner: "This agent works on one of your own machines, so its files are there.",
};

// agent-default (not a user rule): 2026-12-27 — recent diffs kept in memory while a new reading arrives.
const MAX_CACHED_CHANGES = 20;
const changesCache = new Map<string, AgentChanges>();

/** Read once `isWanted`, and then again whenever `when` changes. */
export function useChanges(id: string, when: string, isWanted: boolean) {
  const [loaded, setLoaded] = useState(() => changesCache.get(id));
  const [settled, setSettled] = useState<{ request: object; problem?: Problem }>();
  const [drafts] = useState(() => new Map<string, CommentDraft>());
  const [attempt, retry] = useState(0);
  const request = useMemo(() => ({ id, when, isWanted, attempt }), [id, when, isWanted, attempt]);
  const refresh = () => retry((n) => n + 1);
  useShown(() => {
    if (isWanted) {
      refresh();
    }
  });
  useEffect(() => {
    if (!isWanted) {
      return undefined;
    }
    let active = true;
    void api.changes(id).then(
      (next) => {
        if (!active) {
          return;
        }
        changesCache.delete(id);
        changesCache.set(id, next);
        if (changesCache.size > MAX_CACHED_CHANGES) {
          const oldest = changesCache.keys().next().value;
          if (oldest !== undefined) {
            changesCache.delete(oldest);
          }
        }
        setLoaded(next);
        setSettled({ request });
      },
      (error: unknown) => {
        if (active) {
          setSettled({ request, problem: problemOf(error) });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [id, isWanted, request]);
  const pending = settled?.request !== request;
  return {
    changes: loaded,
    problem: pending ? undefined : settled?.problem,
    pending,
    refresh,
    drafts,
  };
}

function filesOf(changes: AgentChanges | undefined): Array<ChangedFile> {
  return changes !== undefined && "repos" in changes
    ? changes.repos.flatMap((repo) => repo.files)
    : [];
}

/** Lines added and removed, and whether any of it is in a repository. */
export function changedLines(changes: AgentChanges | undefined) {
  const files = filesOf(changes);
  return {
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    inRepository:
      changes !== undefined &&
      "repos" in changes &&
      changes.repos.some((repo) => repo.path !== "" && repo.files.length > 0),
  };
}

export function changedCount(changes: AgentChanges | undefined): number {
  return filesOf(changes).length + (changes !== undefined && "more" in changes ? changes.more : 0);
}

/** How much the agent changed, and the way to see it. */
export function Changes({
  id,
  name,
  read,
  onComment,
}: {
  id: string;
  name: string | undefined;
  read: ReturnType<typeof useChanges>;
  /** Told which file, seen from the agent's folder, and which of its lines. */
  onComment: ((path: string, comment: LineComment) => void) | undefined;
}) {
  const { changes, problem, pending, refresh, drafts } = read;
  const age = changes && "capturedAt" in changes ? ago(changes.capturedAt) : undefined;
  return (
    <section className="changes" aria-label="Changes">
      <PanelHead agent={id} title={name ? `Changes · ${name}` : "Changes"}>
        {age !== undefined && (
          <span className="quiet">
            {changes?.state === "saved" ? "Saved" : "Read"} {age}
            {age === "now" ? "" : " ago"}
          </span>
        )}
        <button type="button" className="plain" disabled={pending} onClick={refresh}>
          {pending ? "Reading…" : "Refresh"}
        </button>
      </PanelHead>
      <div className="scroll files">
        <Notice problem={problem} />
        {changes === undefined && problem === undefined && <Loading />}
        {changes !== undefined && changedCount(changes) === 0 && (
          <p className="quiet">{EMPTY[changes.state]}</p>
        )}
        {changes !== undefined &&
          "repos" in changes &&
          changes.repos.map((repo) => (
            <div key={repo.path}>
              <h2>
                {repo.path === ""
                  ? "Files outside a repository"
                  : repo.path.replace(/^\.$/, "Workspace")}
                {repo.branch !== undefined && ` · ${repo.branch}`}
              </h2>
              {repo.files.map((file) => (
                <File
                  key={file.path}
                  file={file}
                  drafts={drafts}
                  path={inFolder(repo.path, file.path)}
                  onComment={onComment}
                />
              ))}
            </div>
          ))}
        {changes !== undefined && "more" in changes && changes.more > 0 && (
          <p className="quiet">
            {changes.more} more changed {changes.more === 1 ? "file is" : "files are"} not shown.
          </p>
        )}
      </div>
    </section>
  );
}

const inFolder = (repo: string, path: string) =>
  repo === "" || repo === "." ? path : `${repo}/${path}`;

function noDiff(file: ChangedFile): string {
  if (file.binary === true) {
    return "Not a text file.";
  }
  return file.omitted === true ? "This diff is too long to show here." : "No change to its text.";
}

function File({
  file,
  drafts,
  path,
  onComment,
}: {
  file: ChangedFile;
  drafts: Map<string, CommentDraft>;
  path: string;
  onComment: ((path: string, comment: LineComment) => void) | undefined;
}) {
  const [open, setOpen] = useState(file.patch !== undefined && file.patch.length <= OPEN_CHARS);
  return (
    <details className="file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="path">
          {file.from !== undefined && `${file.from} → `}
          {file.path}
        </span>
        {file.status !== "modified" && (
          <span className="quiet">{file.status === "added" ? "new" : file.status}</span>
        )}
        <span className="added">{file.additions > 0 && `+${file.additions}`}</span>
        <span className="removed">{file.deletions > 0 && `−${file.deletions}`}</span>
      </summary>
      {open &&
        (file.patch === undefined ? (
          <p className="quiet pad">{noDiff(file)}</p>
        ) : (
          <Diff
            patch={file.patch}
            {...(onComment !== undefined && {
              onComment: (line: LineComment) => onComment(path, line),
              draft: drafts.get(path),
              onDraft: (draft: CommentDraft | undefined) => {
                if (draft === undefined) {
                  drafts.delete(path);
                } else {
                  drafts.set(path, draft);
                }
              },
            })}
          />
        ))}
    </details>
  );
}
