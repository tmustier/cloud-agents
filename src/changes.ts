import type { BranchHead } from "./landing.ts";
import { isJsonObject } from "./parse.ts";
import type { FileRecord } from "./protocol.ts";

export type ChangedFile = {
  path: string;
  /** Its path before a rename. */
  from?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  /** Unified diff hunks, without file headers. */
  patch?: string;
  binary?: boolean;
  /** Its diff is too long to include. */
  omitted?: boolean;
};

/** `path` is relative to the workspace, or empty for files outside any repository. */
export type ChangedRepo = { path: string; branch?: string; files: Array<ChangedFile> };

export type WorkspaceChanges = {
  repos: Array<ChangedRepo>;
  /** Changed files left out of `repos`. */
  more: number;
  capturedAt: number;
  /** The branches that end in a commit made here; missing when they could not be read, and from what a release before this field saved. */
  branches?: Array<BranchHead>;
};

/** `live` was read from the running sandbox, `saved` after its last run. */
export type AgentChanges =
  | ({ state: "live" | "saved" } & WorkspaceChanges)
  | { state: "none" | "runner" };

/** A file the agent sent its owner. */
export type SentFile = Pick<
  FileRecord,
  "id" | "name" | "contentType" | "size" | "note" | "createdAt"
>;

/** `GET /agents/:id/changes`: what it changed, and what it sent, the newest first. */
export type AgentFiles = AgentChanges & { sent: ReadonlyArray<SentFile> };

/** Reads the output of `src/changes.py`, which a sandbox could have tampered with. */
export function parseWorkspaceChanges(text: string, capturedAt: number): WorkspaceChanges {
  const value: unknown = JSON.parse(text);
  if (!isJsonObject(value) || !Array.isArray(value["repos"])) {
    throw new Error("The sandbox reported its changes in an unknown form");
  }
  return { repos: value["repos"].map(parseRepo), more: count(value["more"]), capturedAt };
}

function parseRepo(value: unknown): ChangedRepo {
  if (!isJsonObject(value) || typeof value["path"] !== "string" || !Array.isArray(value["files"])) {
    throw new Error("The sandbox reported an unknown repository");
  }
  const repo: ChangedRepo = { path: value["path"], files: value["files"].map(parseFile) };
  if (typeof value["branch"] === "string") {
    repo.branch = value["branch"];
  }
  return repo;
}

function parseFile(value: unknown): ChangedFile {
  if (!isJsonObject(value) || typeof value["path"] !== "string") {
    throw new Error("The sandbox reported an unknown file");
  }
  const status = value["status"];
  if (status !== "added" && status !== "modified" && status !== "deleted" && status !== "renamed") {
    throw new Error("The sandbox reported an unknown file status");
  }
  const file: ChangedFile = {
    path: value["path"],
    status,
    additions: count(value["additions"]),
    deletions: count(value["deletions"]),
  };
  if (typeof value["from"] === "string") {
    file.from = value["from"];
  }
  if (typeof value["patch"] === "string") {
    file.patch = value["patch"];
  }
  if (value["binary"] === true) {
    file.binary = true;
  }
  if (value["omitted"] === true) {
    file.omitted = true;
  }
  return file;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
