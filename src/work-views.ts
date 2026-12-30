/** What `ui` keeps of an agent's own machine for its conversation: its desktop, and a file of its workspace. */

import type { ChangedFile, WorkspaceChanges } from "./changes.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { head, shortened } from "./clip.ts";
import { isJsonObject } from "./parse.ts";

export const DESKTOP_VIEW_TYPE = "application/vnd.cloud-agents.desktop+json";
export const FILE_VIEW_TYPE = "application/vnd.cloud-agents.file+json";

/** `picture` is the fileId of what the screen showed at `at`. */
export type DesktopView = { note?: string; picture: string; at: number };

export type FileView = {
  path: string;
  note?: string;
  at: number;
} & (
  | {
      kind: "text";
      text: string;
      /** The number of its first line, from 1. */
      from: number;
      /** How many lines the whole file has. */
      lines: number;
      /** A long selection was clipped, even if it has just one line. */
      isCut?: boolean;
    }
  | (Pick<ChangedFile, "status" | "additions" | "deletions"> & { kind: "changes"; patch: string })
);

// agent-default (not a user rule): 2026-12-29 — what one view of a file holds at most, as one diff does in src/changes.py.
const MAX_TEXT = 60_000;
// agent-default (not a user rule): 2026-12-29 — a note is one or two sentences beside what it is about.
const MAX_NOTE = 400;

export type FileRequest = {
  path: string;
  changes: boolean;
  lines: { from: number; to: number } | undefined;
  note: string | undefined;
};

/** What the agent says about what it shows. */
export const noteIn = (raw: JsonObject): string | undefined =>
  typeof raw["note"] === "string" && raw["note"].trim() !== ""
    ? shortened(raw["note"].trim(), MAX_NOTE)
    : undefined;

export function readFileRequest(raw: JsonObject): FileRequest | { error: string } {
  const path = typeof raw["path"] === "string" ? raw["path"].trim() : "";
  if (path === "") {
    return { error: "path is required." };
  }
  const changes = raw["changes"] === true;
  const asked = raw["lines"];
  if (asked === undefined) {
    return { path, changes, lines: undefined, note: noteIn(raw) };
  }
  const found = typeof asked === "string" ? /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(asked) : null;
  const from = Number(found?.[1]);
  const to = Number(found?.[2] ?? found?.[1]);
  if (found === null || from < 1 || to < from) {
    return { error: 'lines must look like "40-80".' };
  }
  return { path, changes, lines: { from, to }, note: noteIn(raw) };
}

/** The part of a file that was asked for, and whether less of it fits than that. */
export function excerptOf(
  bytes: Uint8Array,
  asked: FileRequest["lines"],
): { text: string; from: number; lines: number; isCut: boolean } | { error: string } {
  let whole: string;
  try {
    whole = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return { error: "It is not a text file. send_file shows a picture, a recording or a page." };
  }
  if (whole.includes("\0")) {
    return { error: "It is not a text file. send_file shows a picture, a recording or a page." };
  }
  const all = whole.replaceAll(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const from = asked?.from ?? 1;
  if (from > all.length) {
    return { error: `It has only ${all.length} lines.` };
  }
  const wanted = all.slice(from - 1, asked?.to).join("\n");
  const isCut = wanted.length > MAX_TEXT;
  const lastBreak = isCut ? wanted.lastIndexOf("\n", MAX_TEXT) : -1;
  const text = lastBreak < 0 ? head(wanted, MAX_TEXT) : wanted.slice(0, lastBreak);
  return { text, from, lines: all.length, isCut };
}

const absolute = (folder: string, path: string): string => {
  const parts: Array<string> = [];
  for (const part of (path.startsWith("/") ? path : `${folder}/${path}`).split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== "" && part !== ".") {
      parts.push(part);
    }
  }
  return `/${parts.join("/")}`;
};

/** `path` as seen from the agent's `folder`, or the whole of it for a file elsewhere. */
export function shownPath(folder: string, path: string): string {
  const full = absolute(folder, path);
  const inside = absolute(folder, ".").replace(/\/?$/, "/");
  return full.startsWith(inside) ? full.slice(inside.length) : full;
}

/** What changed in the file at `path`. */
export function changedAt(
  { repos }: WorkspaceChanges,
  folder: string,
  path: string,
): (ChangedFile & { patch: string }) | { error: string } {
  const full = absolute(folder, path);
  const file = repos
    .flatMap((repo) =>
      repo.files.map((one) => ({ one, at: absolute(folder, `${repo.path || "."}/${one.path}`) })),
    )
    .find(({ at }) => at === full)?.one;
  if (file === undefined) {
    return { error: `Nothing changed in ${path}. Leave out changes to show what it says.` };
  }
  const { patch } = file;
  return patch === undefined
    ? { error: `There is no diff of ${path} to show: it is too long, or not text.` }
    : { ...file, patch };
}

const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number";
const isStatus = (value: unknown): value is ChangedFile["status"] =>
  value === "added" || value === "modified" || value === "deleted" || value === "renamed";

/** Reads a kept `DesktopView`. */
export function parseDesktopView(raw: unknown): DesktopView | undefined {
  if (!isJsonObject(raw) || !isText(raw["picture"]) || !isCount(raw["at"])) {
    return undefined;
  }
  const note = noteIn(raw);
  return { picture: raw["picture"], at: raw["at"], ...(note !== undefined && { note }) };
}

/** Reads a kept `FileView`. */
export function parseFileView(raw: unknown): FileView | undefined {
  if (!isJsonObject(raw) || !isText(raw["path"]) || !isCount(raw["at"])) {
    return undefined;
  }
  const note = noteIn(raw);
  const same = { path: raw["path"], at: raw["at"], ...(note !== undefined && { note }) };
  const { kind, text, from, lines, status, additions, deletions, patch } = raw;
  if (kind === "text" && isText(text) && isCount(from) && isCount(lines)) {
    return {
      ...same,
      kind,
      text,
      from,
      lines,
      ...(typeof raw["isCut"] === "boolean" && { isCut: raw["isCut"] }),
    };
  }
  return kind === "changes" &&
    isStatus(status) &&
    isCount(additions) &&
    isCount(deletions) &&
    isText(patch)
    ? { ...same, kind, status, additions, deletions, patch }
    : undefined;
}
