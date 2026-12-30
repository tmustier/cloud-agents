import { useMinute } from "./minute.ts";
import { RefreshIcon } from "@earendil-works/elanor-icons-react/refresh";
import { useEffect, useMemo, useState } from "react";
import { Loading } from "./cloud.tsx";
import { PanelHead } from "./panel.tsx";
import type { AgentChanges, AgentFiles, ChangedFile, SentFile } from "../src/changes.ts";
import { ago } from "./agent-list.tsx";
import { api, fileUrl } from "./api.ts";
import { Diff } from "./diff.tsx";
import type { CommentDraft } from "./diff.tsx";
import { problemOf, useShown } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { FilesIcon } from "./icons.tsx";
import type { LineComment } from "./line-comment.ts";
import { Notice } from "./notice.tsx";
import { PictureStrip } from "./pictures.tsx";

// agent-default (not a user rule): 2026-12-22 — a longer diff starts closed.
const OPEN_CHARS = 8000;

const NOTHING = "No files yet. What the agent changes or sends you is here.";
const EMPTY = {
  live: NOTHING,
  saved: NOTHING,
  none: NOTHING,
  runner: "This agent works on one of your own machines, so the files it changes are there.",
};

// agent-default (not a user rule): 2026-12-27 — recent diffs kept in memory while a new reading arrives.
const MAX_CACHED_CHANGES = 20;
const changesCache = new Map<string, AgentFiles>();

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

/** What the agent sent, and what it changed. */
export function Changes({
  shared,
  read,
  onComment,
}: {
  /** Another member's agent, through whom its files are read. */
  shared: string | undefined;
  read: ReturnType<typeof useChanges>;
  /** Told which file, seen from the agent's folder, and which of its lines. */
  onComment: ((path: string, comment: LineComment) => void) | undefined;
}) {
  const { changes, problem, pending, refresh, drafts } = read;
  const age = changes && "capturedAt" in changes ? ago(changes.capturedAt) : undefined;
  const readAt =
    age === undefined
      ? ""
      : ` (${changes?.state === "saved" ? "saved" : "read"} ${age}${age === "now" ? "" : " ago"})`;
  return (
    <section className="changes" aria-label="Files">
      <PanelHead title="Files">
        <button
          type="button"
          className="icon"
          aria-label="Read again"
          title={`Read again${readAt}`}
          disabled={pending}
          onClick={refresh}
        >
          <RefreshIcon />
        </button>
      </PanelHead>
      <div className="scroll files">
        <Notice problem={problem} />
        {changes === undefined && problem === undefined && <Loading />}
        {changes !== undefined && changes.sent.length > 0 && (
          <SentFiles files={changes.sent} shared={shared} />
        )}
        {changes !== undefined && changes.sent.length === 0 && changedCount(changes) === 0 && (
          <p className="quiet">{EMPTY[changes.state]}</p>
        )}
        {changes !== undefined &&
          "repos" in changes &&
          changes.repos.map((repo) => (
            <div key={repo.path}>
              <h2>
                {repo.path === ""
                  ? changes.repos.length === 1
                    ? "Changed"
                    : "Outside a repository"
                  : repo.path.replace(/^\.$/, "Changed")}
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

const EXTENSION = /\.([a-z0-9]{1,5})$/i;

const sizeText = (bytes: number): string =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** What the agent sent, the newest first: its pictures, then a line for each other file. */
function SentFiles({
  files,
  shared,
}: {
  files: ReadonlyArray<SentFile>;
  shared: string | undefined;
}) {
  const now = useMinute();
  const pictures = files.filter(({ contentType }) => contentType.startsWith("image/"));
  const others = files.filter(({ contentType }) => !contentType.startsWith("image/"));
  return (
    <div className="sent">
      <h2>Sent</h2>
      <PictureStrip
        shots={pictures.map(({ id, name }) => ({ src: fileUrl(id, shared), alt: name }))}
      />
      {others.map(({ id, name, size, createdAt }) => (
        <a key={id} href={fileUrl(id, shared)} download={name}>
          <FilesIcon />
          <span className="name">{name.replace(EXTENSION, "")}</span>
          <span className="quiet">
            {[EXTENSION.exec(name)?.[1]?.toUpperCase(), sizeText(size), ago(createdAt, now)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </a>
      ))}
    </div>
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
