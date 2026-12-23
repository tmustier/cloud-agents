/** What agents watch on GitHub and what a webhook delivery means for them. Pure, so tests can use it. */
import type { JsonObject } from "@earendil-works/pi-durable";
import { timingSafeEqualStrings } from "./auth";
import { isJsonObject } from "./parse";

/** An issue or pull request by number, or a commit by any name git knows it under. */
export type WatchTarget = { repo: string; number: number } | { repo: string; ref: string };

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
    }
  | { kind: "checks"; sha: string; numbers: Array<number> };

export type CheckRun = { id: number; name: string; status: string; conclusion: string | null };

/** Agents write as their owner, so the author can't tell their comments from the owner's; this can. */
export const AGENT_MARK = "<!-- cloud-agent -->";

export const WEBHOOK_EVENTS = [
  "check_suite",
  "issue_comment",
  "issues",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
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
    return { repo: repo.toLowerCase(), number: Number(number) };
  }
  const [, linked, named, ref] = COMMIT.exec(text.trim()) ?? [];
  const commitRepo = linked ?? named;
  if (commitRepo === undefined || ref === undefined || ref.split("/").includes("..")) {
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
      return action === "completed" ? checksOf(objectOf(payload["check_suite"])) : undefined;
    case "issue_comment": {
      const comment = objectOf(payload["comment"]);
      return action === "created" && isHeard(comment)
        ? message(payload["issue"], `${loginOf(comment)} commented`, `comment:${idOf(comment)}`)
        : undefined;
    }
    case "pull_request_review_comment": {
      const comment = objectOf(payload["comment"]);
      const review = String(comment["pull_request_review_id"]);
      return action === "created" && isHeard(comment)
        ? message(
            payload["pull_request"],
            `${loginOf(comment)} commented on the code`,
            `review:${review}`,
          )
        : undefined;
    }
    case "pull_request_review": {
      const review = objectOf(payload["review"]);
      // GitHub also sends one of these, empty, around every comment on the code.
      const isEmpty = review["state"] === "commented" && !review["body"];
      return action === "submitted" && !isEmpty && isHeard(review)
        ? message(
            payload["pull_request"],
            `${loginOf(review)} ${verdict(review["state"])}`,
            `review:${idOf(review)}`,
          )
        : undefined;
    }
    case "pull_request": {
      const pull = objectOf(payload["pull_request"]);
      return action === "closed"
        ? message(
            pull,
            pull["merged"] === true ? "It was merged" : "It was closed without merging",
            "closed",
            true,
          )
        : undefined;
    }
    case "issues":
      return action === "closed"
        ? message(payload["issue"], "It was closed", "closed", true)
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Which checks finished how, once all of them have; undefined while some still run or none exist.
 * `silent` are apps GitHub asked for checks that have not reported any. Some never do.
 */
export function checksResult(
  runs: ReadonlyArray<CheckRun>,
  silent: ReadonlyArray<string>,
): { text: string; key: string } | undefined {
  if (runs.length === 0 || runs.some(({ status }) => status !== "completed")) {
    return undefined;
  }
  const failed = runs.filter(({ conclusion }) => !PASSING.has(conclusion ?? ""));
  const result =
    failed.length === 0
      ? `All ${runs.length} checks passed`
      : `${failed.length} of ${runs.length} checks did not pass: ${failed
          .map(({ name, conclusion }) => `${name} (${conclusion ?? "unknown"})`)
          .join(", ")}`;
  const text =
    silent.length === 0 ? result : `${result}. No checks from ${silent.join(", ")} so far`;
  // A check that runs again gets a new id.
  return { text, key: `checks:${Math.max(...runs.map(({ id }) => id))}` };
}

export function watchMessage(url: string, news: string, final: boolean): string {
  return `${url}: ${news}.${final ? " You are no longer watching it." : ""}`;
}

export function targetUrl(
  repo: string,
  target: { number: number; isPull: boolean } | { sha: string },
) {
  const path =
    "sha" in target
      ? `commit/${target.sha}`
      : `${target.isPull ? "pull" : "issues"}/${target.number}`;
  return `https://github.com/${repo}/${path}`;
}

function checksOf(suite: JsonObject): GitHubNews | undefined {
  const sha = suite["head_sha"];
  if (typeof sha !== "string") {
    return undefined;
  }
  const pulls = Array.isArray(suite["pull_requests"])
    ? suite["pull_requests"].filter(isJsonObject)
    : [];
  return {
    kind: "checks",
    sha,
    numbers: pulls
      .filter((pull) => objectOf(pull["head"])["sha"] === sha)
      .map((pull) => Number(pull["number"])),
  };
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

function loginOf(comment: JsonObject): string {
  return String(objectOf(comment["user"])["login"]);
}

function idOf(comment: JsonObject): string {
  return String(comment["id"]);
}

function objectOf(value: unknown): JsonObject {
  return isJsonObject(value) ? value : {};
}
