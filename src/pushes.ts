import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse";

/** A commit an agent put on GitHub, by its repository's `owner/name` in lower case. */
export type Push = { repo: string; sha: string };

/** A pull request merged through GraphQL, whose answer doesn't name the commit. */
export type Merge = { pullRequest: string };

const REPO = String.raw`([\w.-]+\/[\w.-]+?)`;
const RECEIVE = new RegExp(String.raw`^\/${REPO}(?:\.git)?\/git-receive-pack$`);
const REFS = new RegExp(String.raw`^\/repos\/${REPO}\/git\/refs(?:\/.+)?$`);
const COMMITS = new RegExp(
  String.raw`^\/repos\/${REPO}\/(?:pulls\/\d+\/merge|merges|contents\/.+)$`,
);
const SHA = /^[\da-f]{40}$/;
const NONE = "0".repeat(40);

const isCommit = (sha: JsonObject[string] | undefined): sha is string =>
  typeof sha === "string" && SHA.test(sha) && sha !== NONE;

/**
 * What the agent puts on GitHub with `request`, once its answer is there; undefined for a request that puts nothing.
 * Reads copies of both, so call this before the request is sent, and what it returns before the answer is passed on.
 */
export function pushesIn(
  request: Request,
): ((response: Response) => Promise<Array<Push | Merge>>) | undefined {
  const { hostname, pathname } = new URL(request.url);
  const { method } = request;
  if (hostname === "github.com" && method === "POST") {
    const repo = RECEIVE.exec(pathname)?.[1]?.toLowerCase();
    if (repo === undefined) {
      return undefined;
    }
    const pushed = receivedCommits(request.clone().body);
    return async () => (await pushed).map((sha) => ({ repo, sha }));
  }
  if (hostname !== "api.github.com" || !["POST", "PATCH", "PUT"].includes(method)) {
    return undefined;
  }
  if (pathname === "/graphql") {
    const asked = request.clone().text();
    return async () => mergeIn(await asked);
  }
  const moved = REFS.exec(pathname)?.[1]?.toLowerCase();
  if (moved !== undefined) {
    const asked = request.clone().text();
    return async () => {
      const { sha } = jsonOf(await asked);
      return isCommit(sha) ? [{ repo: moved, sha }] : [];
    };
  }
  const repo = COMMITS.exec(pathname)?.[1]?.toLowerCase();
  return repo === undefined
    ? undefined
    : async (response) => {
        const { sha, commit } = jsonOf(await response.clone().text());
        const made = isJsonObject(commit) && isCommit(commit["sha"]) ? commit["sha"] : sha;
        return isCommit(made) ? [{ repo, sha: made }] : [];
      };
}

function jsonOf(text: string): JsonObject {
  try {
    return parseJsonObject(text);
  } catch {
    return {};
  }
}

function mergeIn(asked: string): Array<Merge> {
  const { query, variables } = jsonOf(asked);
  const input = isJsonObject(variables) ? variables["input"] : undefined;
  const id = isJsonObject(input) ? input["pullRequestId"] : undefined;
  return typeof query === "string" &&
    /\bmergePullRequest\s*\(/.test(query) &&
    typeof id === "string"
    ? [{ pullRequest: id }]
    : [];
}

/** GitHub's answer about a pull request, as the commit it was merged as. */
export function mergedIn(answer: string): Push | undefined {
  const { data } = jsonOf(answer);
  const node = isJsonObject(data) ? data["node"] : undefined;
  const commit = isJsonObject(node) ? node["mergeCommit"] : undefined;
  const repository = isJsonObject(node) ? node["repository"] : undefined;
  const sha = isJsonObject(commit) ? commit["oid"] : undefined;
  const repo = isJsonObject(repository) ? repository["nameWithOwner"] : undefined;
  return isCommit(sha) && typeof repo === "string" ? { repo: repo.toLowerCase(), sha } : undefined;
}

/** Git's push begins with a line for each branch, `<old> <new> <name>`, up to a `0000`; what is pushed follows. */
export async function receivedCommits(
  body: ReadableStream<Uint8Array> | null,
): Promise<Array<string>> {
  if (body === null) {
    return [];
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("latin1");
  const commits = new Set<string>();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      text += value === undefined ? "" : decoder.decode(value, { stream: true });
      for (;;) {
        const size = Number.parseInt(text.slice(0, 4), 16);
        if (text.length >= 4 && !(size >= 4)) {
          return [...commits];
        }
        if (text.length < 4 || text.length < size) {
          break;
        }
        const sha = /^[\da-f]{40} ([\da-f]{40}) /.exec(text.slice(4, size))?.[1];
        if (isCommit(sha)) {
          commits.add(sha);
        }
        text = text.slice(size);
      }
      if (done) {
        return [...commits];
      }
    }
  } finally {
    // The rest is the pack, which only GitHub needs. A copy's cancelling only settles once the original is cancelled too.
    reader.cancel().catch(() => undefined);
  }
}
