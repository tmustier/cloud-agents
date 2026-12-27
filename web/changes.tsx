import { useCallback, useEffect, useState } from "react";
import { PanelHead } from "./panel.tsx";
import type { AgentChanges, ChangedFile } from "../src/changes.ts";
import { ago } from "./agent-list.tsx";
import { api } from "./api.ts";
import { Diff } from "./diff.tsx";
import { useAction } from "./hooks.ts";
import type { LineComment } from "./line-comment.ts";
import { Notice } from "./notice.tsx";

// agent-default (not a user rule): 2026-12-22 — a longer diff starts closed.
const OPEN_CHARS = 8000;

const EMPTY = {
  live: "It hasn't changed any files.",
  saved: "It hasn't changed any files.",
  none: "Nothing recorded yet. Changes are recorded after its next run.",
  runner: "This agent works on one of your own machines, so its files are there.",
};

// agent-default (not a user rule): 2026-12-27 — recent diffs cached in memory so revisiting a chat doesn't re-run sandbox diff scripts.
const MAX_CACHED_CHANGES = 20;
const changesCache = new Map<string, { when: string; changes: AgentChanges }>();

/** Read again whenever `when` changes. */
export function useChanges(id: string, when: string) {
  const [loaded, setLoaded] = useState<{ id: string; changes: AgentChanges }>();
  const { problem, run } = useAction();
  const refresh = useCallback(
    () =>
      run(async () => {
        const next = await api.changes(id);
        changesCache.delete(id);
        changesCache.set(id, { when, changes: next });
        if (changesCache.size > MAX_CACHED_CHANGES) {
          const oldest = changesCache.keys().next().value;
          if (oldest !== undefined) {
            changesCache.delete(oldest);
          }
        }
        setLoaded({ id, changes: next });
      }),
    [id, when, run],
  );
  useEffect(() => {
    const entry = changesCache.get(id);
    if (entry !== undefined && entry.when === when) {
      return;
    }
    void refresh();
  }, [id, when, refresh]);
  const changes = loaded?.id === id ? loaded.changes : changesCache.get(id)?.changes;
  return { changes, problem };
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
export function ChangesStat({
  changes,
  onOpen,
}: {
  changes: AgentChanges | undefined;
  onOpen: () => void;
}) {
  const count = changedCount(changes);
  if (count === 0) {
    return null;
  }
  const files = count === 1 ? "1 file" : `${count} files`;
  const { additions, deletions } = changedLines(changes);
  return (
    <button type="button" className="stat" aria-label={`Changes: ${files}`} onClick={onOpen}>
      {additions + deletions === 0 ? (
        files
      ) : (
        <>
          <span className="added">+{additions}</span> <span className="removed">−{deletions}</span>
        </>
      )}
    </button>
  );
}

export function Changes({
  id,
  read,
  onComment,
}: {
  id: string;
  read: ReturnType<typeof useChanges>;
  /** Told which file, seen from the agent's folder, and which of its lines. */
  onComment: (path: string, comment: LineComment) => void;
}) {
  const { changes, problem } = read;
  return (
    <section className="changes" aria-label="Changes">
      <PanelHead agent={id} title="Changes">
        {changes?.state === "saved" && (
          <span className="quiet">as of {ago(changes.capturedAt)} ago</span>
        )}
      </PanelHead>
      <div className="scroll files">
        <Notice problem={problem} />
        {changes === undefined && problem === undefined && <p className="quiet">Loading…</p>}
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
                  onComment={(comment) => onComment(inFolder(repo.path, file.path), comment)}
                />
              ))}
            </div>
          ))}
        {changes !== undefined && "more" in changes && changes.more > 0 && (
          <p className="quiet">{changes.more} more changed files are not shown.</p>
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
  onComment,
}: {
  file: ChangedFile;
  onComment: (comment: LineComment) => void;
}) {
  const [open, setOpen] = useState(file.patch !== undefined && file.patch.length <= OPEN_CHARS);
  return (
    <details className="file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="path">{file.path}</span>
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
          <Diff patch={file.patch} onComment={onComment} />
        ))}
    </details>
  );
}
