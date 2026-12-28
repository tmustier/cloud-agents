import { expect, it } from "vite-plus/test";
import { mergedIn, pushesIn, receivedCommits } from "../src/pushes.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const NONE = "0".repeat(40);

const line = (text: string) => (text.length + 4).toString(16).padStart(4, "0") + text;

/** `text` in pieces of `size` characters, and whether reading stopped before its end. */
function inPieces(text: string, size: number) {
  const state = { isStopped: false };
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= text.length) {
        controller.close();
        return;
      }
      controller.enqueue(Buffer.from(text.slice(at, at + size), "latin1"));
      at += size;
    },
    cancel() {
      state.isStopped = true;
    },
  });
  return { body, state };
}

const PUSH = `${line(`${A} ${B} refs/heads/main\0 report-status agent=git/2.47`)}${line(`${B} ${NONE} refs/heads/gone\n`)}0000`;

it("reads the commits at the head of a push, however it arrives, and leaves the pack", async () => {
  for (const size of [1, 7, 4096]) {
    const { body, state } = inPieces(`${PUSH}PACK${"x".repeat(100_000)}`, size);
    expect(await receivedCommits(body)).toEqual([B]);
    expect(state.isStopped).toBe(true);
  }
  expect(await receivedCommits(inPieces("0000", 4).body)).toEqual([]);
  expect(await receivedCommits(inPieces("not a push", 3).body)).toEqual([]);
  expect(await receivedCommits(null)).toEqual([]);
});

const found = async (url: string, init: RequestInit, answer: unknown = {}) =>
  pushesIn(new Request(url, init))?.(Response.json(answer));

it("finds what is put on GitHub by git and by its API", async () => {
  expect(
    await found("https://github.com/Ada/App.git/git-receive-pack", { method: "POST", body: PUSH }),
  ).toEqual([{ repo: "ada/app", sha: B }]);
  expect(
    await found("https://api.github.com/repos/ada/app/git/refs/heads/release", {
      method: "PATCH",
      body: JSON.stringify({ sha: A, force: false }),
    }),
  ).toEqual([{ repo: "ada/app", sha: A }]);
  expect(
    await found(
      "https://api.github.com/repos/ada/app/pulls/12/merge",
      { method: "PUT", body: "{}" },
      { sha: A, merged: true },
    ),
  ).toEqual([{ repo: "ada/app", sha: A }]);
  expect(
    await found(
      "https://api.github.com/repos/ada/app/contents/README.md",
      { method: "PUT", body: "{}" },
      { content: { sha: A }, commit: { sha: B } },
    ),
  ).toEqual([{ repo: "ada/app", sha: B }]);
  expect(
    await found("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({
        query:
          "mutation PullRequestMerge($input:MergePullRequestInput!){mergePullRequest(input: $input){clientMutationId}}",
        variables: { input: { pullRequestId: "PR_1" } },
      }),
    }),
  ).toEqual([{ pullRequest: "PR_1" }]);
});

it("leaves reads and other sites alone", async () => {
  expect(pushesIn(new Request("https://api.github.com/repos/ada/app/git/refs"))).toBeUndefined();
  expect(
    pushesIn(
      new Request("https://github.com/ada/app.git/git-upload-pack", { method: "POST", body: "x" }),
    ),
  ).toBeUndefined();
  expect(
    pushesIn(
      new Request("https://example.com/ada/app.git/git-receive-pack", {
        method: "POST",
        body: "x",
      }),
    ),
  ).toBeUndefined();
  expect(
    await found("https://api.github.com/graphql", {
      method: "POST",
      body: '{"query":"{viewer{login}}"}',
    }),
  ).toEqual([]);
});

const answer = (mergeCommit: { oid: string } | null) =>
  JSON.stringify({ data: { node: { mergeCommit, repository: { nameWithOwner: "Ada/App" } } } });

it("reads the commit of a merged pull request", () => {
  expect(mergedIn(answer({ oid: A }))).toEqual({ repo: "ada/app", sha: A });
  expect(mergedIn(answer(null))).toBeUndefined();
  expect(mergedIn("<html>")).toBeUndefined();
});
