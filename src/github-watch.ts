/** What agents watch on GitHub and what a webhook delivery means for them. Pure, so tests can use it. */
import type { JsonObject } from "@earendil-works/pi-durable";
import { timingSafeEqualStrings } from "./auth";
import { isJsonObject } from "./parse";

/** An issue or pull request by number, or a commit by any name git knows it under. */
export type WatchTarget = { repo: string; number: number } | { repo: string; ref: string };

/** A resolved GitHub watch target: one of three explicit subject kinds. */
export type WatchSubject =
  | { readonly kind: "issue"; readonly repo: string; readonly number: number }
  | { readonly kind: "pull"; readonly repo: string; readonly number: number }
  | { readonly kind: "commit"; readonly repo: string; readonly sha: string };

export type PullClosure = { at: number; merged: boolean };

/** What a delivery says, for the watches it concerns. */
export type GitHubNews =
  | {
      kind: "message";
      number: number;
      text: string;
      /** The same for deliveries that are one piece of news, so an agent hears it once. */
      key: string;
      /** Nothing more is expected from the issue or pull request. */
      final: boolean;
      closure?: PullClosure;
    }
  | { kind: "checks"; sha: string };

/** A check run, or a commit status, which is how older integrations report. */
export type Check = {
  id: number;
  name: string;
  /** Undefined while it runs. */
  conclusion?: string;
};

// agent-default (not a user rule): 2026-12-27 — checks start within seconds, a Cloudflare build within a minute or two.
export const NO_CHECKS_MS = 10 * 60_000;

export type ChecksNews = {
  text: string;
  key: string;
  /** Whether all of them have finished. */
  isOver: boolean;
};

/** Agents write as their owner, so the author can't tell their comments from the owner's; this can. */
export const AGENT_MARK = "<!-- cloud-agent -->";

export const WEBHOOK_EVENTS = [
  "check_run",
  "check_suite",
  "issue_comment",
  "issues",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "status",
];

const REPO = String.raw`([\w-]+\/[\w.-]+)`;
const NUMBERED = new RegExp(
  String.raw`^(?:https:\/\/github\.com\/)?${REPO}(?:#|\/(?:pull|issues)\/)(\d+)(?:[/?#].*)?$`,
);
const COMMIT = new RegExp(
  String.raw`^(?:https:\/\/github\.com\/${REPO}\/commit\/|${REPO}@)([\w./-]+)$`,
);
const PASSING = new Set(["success", "neutral", "skipped"]);

/** Reads a GitHub URL, `owner/repo#12` or `owner/repo@<commit or branch>`. */
export function parseWatchTarget(text: string): WatchTarget | undefined {
  const [, repo, number] = NUMBERED.exec(text.trim()) ?? [];
  if (repo !== undefined && number !== undefined) {
    const [, name] = repo.split("/");
    if (name === "." || name === "..") {
      return undefined;
    }
    return { repo: repo.toLowerCase(), number: Number(number) };
  }
  const [, linked, named, ref] = COMMIT.exec(text.trim()) ?? [];
  const commitRepo = linked ?? named;
  if (commitRepo === undefined || ref === undefined || ref.split("/").includes("..")) {
    return undefined;
  }
  const [, commitRepoName] = commitRepo.split("/");
  if (commitRepoName === "." || commitRepoName === "..") {
    return undefined;
  }
  return { repo: commitRepo.toLowerCase(), ref };
}

export async function verifyGitHubSignature(
  secret: string,
  body: string,
  signature: string | null,
): Promise<boolean> {
  if (signature === null) {
    return false;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  const hex = [...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return timingSafeEqualStrings(`sha256=${hex}`, signature);
}

/** What a delivery means for watchers; undefined when it is nothing they should wake for. */
export function readGitHubDelivery(event: string, payload: JsonObject): GitHubNews | undefined {
  const { action } = payload;
  switch (event) {
    case "check_suite":
      return action === "completed"
        ? checksOf(objectOf(payload["check_suite"])["head_sha"])
        : undefined;
    case "check_run": {
      // One that passed is news only once its suite is complete.
      const { conclusion, head_sha: sha } = objectOf(payload["check_run"]);
      return action === "completed" && !isPassing(conclusion) ? checksOf(sha) : undefined;
    }
    case "status":
      return payload["state"] === "pending" ? undefined : checksOf(payload["sha"]);
    case "issue_comment":
    case "pull_request_review_comment":
    case "pull_request_review": {
      const isReview = event === "pull_request_review";
      const onIssue = event === "issue_comment";
      const comment = objectOf(payload[isReview ? "review" : "comment"]);
      // GitHub also sends an empty review around every comment on the code.
      const isEmpty = isReview && comment["state"] === "commented" && !comment["body"];
      const login = objectOf(comment["user"])["login"];
      const id = comment[onIssue || isReview ? "id" : "pull_request_review_id"];
      if (
        action !== (isReview ? "submitted" : "created") ||
        isEmpty ||
        !isHeard(comment) ||
        typeof login !== "string" ||
        (typeof id !== "number" && typeof id !== "string")
      ) {
        return undefined;
      }
      const did = isReview
        ? verdict(comment["state"])
        : onIssue
          ? "commented"
          : "commented on the code";
      return message(
        payload[onIssue ? "issue" : "pull_request"],
        `${login} ${did}`,
        `${onIssue ? "comment" : "review"}:${id}`,
      );
    }
    case "pull_request": {
      const pull = objectOf(payload["pull_request"]);
      if (
        action !== "closed" ||
        typeof pull["number"] !== "number" ||
        typeof pull["closed_at"] !== "string"
      ) {
        return undefined;
      }
      const merged = pull["merged"] === true;
      const at = Date.parse(pull["closed_at"]);
      return {
        kind: "message",
        number: pull["number"],
        text: merged ? "It was merged" : "It was closed without merging",
        key: `closed:${pull["closed_at"]}`,
        final: true,
        ...(Number.isFinite(at) && { closure: { at, merged } }),
      };
    }
    case "issues": {
      const issue = objectOf(payload["issue"]);
      return action === "closed" && typeof issue["closed_at"] === "string"
        ? message(issue, "It was closed", `closed:${issue["closed_at"]}`, true)
        : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * How a commit's checks stand; undefined while there is nothing to tell. The first failure is told at once, and then
 * how all of them ended. `silent` are apps GitHub asked for checks that have not reported any. Some never do.
 */
export function checksNews(
  sha: string,
  checks: ReadonlyArray<Check>,
  silent: ReadonlyArray<string>,
): ChecksNews | undefined {
  const running = checks.filter(({ conclusion }) => conclusion === undefined).length;
  const failed = checks.filter(
    ({ conclusion }) => conclusion !== undefined && !isPassing(conclusion),
  );
  const names = failed.map(({ name, conclusion }) => `${name} (${conclusion})`).join(", ");
  const commit = sha.slice(0, 7);
  if (running > 0) {
    return failed.length === 0
      ? undefined
      : {
          text: `Did not pass on ${commit}: ${names}. ${running} of ${checks.length} checks still running`,
          key: `failing:${sha}`,
          isOver: false,
        };
  }
  if (checks.every(({ conclusion }) => conclusion === "skipped")) {
    return undefined;
  }
  const skipped = checks.filter(({ conclusion }) => conclusion === "skipped").length;
  const neutral = checks.filter(({ conclusion }) => conclusion === "neutral").length;
  const passed = checks.length - skipped - neutral - failed.length;
  const parts = [
    passed && `${passed} passed`,
    skipped && `${skipped} skipped`,
    neutral && `${neutral} neutral`,
    failed.length && `${failed.length} failed: ${names}`,
  ].filter(Boolean);
  const result =
    passed === checks.length
      ? `All checks passed on ${commit} (${checks.length})`
      : `Checks on ${commit}: ${parts.join(", ")}`;
  return {
    text: silent.length === 0 ? result : `${result}. No checks from ${silent.join(", ")} so far`,
    // A check that reports again gets a higher id.
    key: `checks:${sha}:${checks.reduce((sum, { id }) => sum + id, 0)}`,
    isOver: true,
  };
}

/** What GitHub says of one app's checks of a commit. */
export type Suite = { app: string; slug: string; isOver: boolean; runs: number };

/** Apps GitHub asked for checks that have not reported any. */
export function silentApps(suites: ReadonlyArray<Suite>): Array<string> {
  return suites.flatMap(({ app, isOver, runs }) => (!isOver && runs === 0 ? [app] : []));
}

/**
 * That no check of a commit is to be expected; undefined while one may yet come. GitHub opens a suite for every app
 * that may check a repository, and it stays queued when the app has nothing to say. Actions opens its own only for a
 * workflow that runs, which can wait for another without showing a check.
 */
export function noChecksNews(
  sha: string,
  suites: ReadonlyArray<Suite>,
  waitedMs: number,
  skipped = 0,
): ChecksNews | undefined {
  const isWorkflowWaiting = suites.some(({ slug, isOver }) => slug === "github-actions" && !isOver);
  if (waitedMs < NO_CHECKS_MS || isWorkflowWaiting) {
    return undefined;
  }
  return {
    text: `No check has started on ${sha.slice(0, 7)} in ${NO_CHECKS_MS / 60_000} minutes${skipped ? ` (${skipped} skipped)` : ""}, so there seem to be none to wait for`,
    key: `none:${sha}`,
    isOver: true,
  };
}

export function watchMessage(url: string, news: string, final: boolean): string {
  return `${url}: ${news}.${final ? " You are no longer watching it." : ""}`;
}

export function watchSubjectUrl(subject: WatchSubject): string {
  switch (subject.kind) {
    case "commit":
      return `https://github.com/${subject.repo}/commit/${subject.sha}`;
    case "pull":
      return `https://github.com/${subject.repo}/pull/${subject.number}`;
    case "issue":
      return `https://github.com/${subject.repo}/issues/${subject.number}`;
  }
}

export function targetUrl(
  repo: string,
  target: { number: number; isPull: boolean } | { sha: string },
) {
  return watchSubjectUrl(
    "sha" in target
      ? { kind: "commit", repo, sha: target.sha }
      : { kind: target.isPull ? "pull" : "issue", repo, number: target.number },
  );
}

function checksOf(sha: unknown): GitHubNews | undefined {
  return typeof sha === "string" ? { kind: "checks", sha } : undefined;
}

function isPassing(conclusion: unknown): boolean {
  return typeof conclusion === "string" && PASSING.has(conclusion);
}

function message(
  thread: unknown,
  text: string,
  key: string,
  final = false,
): GitHubNews | undefined {
  const number = objectOf(thread)["number"];
  return typeof number === "number" ? { kind: "message", number, text, key, final } : undefined;
}

/** Whether a comment may wake an agent: from the repository's own people and installed apps, not strangers or agents. */
function isHeard(comment: JsonObject): boolean {
  const { author_association: role, body } = comment;
  const isOurs = role === "OWNER" || role === "MEMBER" || role === "COLLABORATOR";
  const isApp = objectOf(comment["user"])["type"] === "Bot";
  return (isOurs || isApp) && !(typeof body === "string" && body.includes(AGENT_MARK));
}

function verdict(state: unknown): string {
  return state === "approved"
    ? "approved it"
    : state === "changes_requested"
      ? "asked for changes"
      : "reviewed it";
}

function objectOf(value: unknown): JsonObject {
  return isJsonObject(value) ? value : {};
}
