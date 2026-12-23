import { describe, expect, it } from "vite-plus/test";
import {
  AGENT_MARK,
  checksResult,
  parseWatchTarget,
  readGitHubDelivery,
  verifyGitHubSignature,
} from "../src/github-watch";

const comment = (
  over: { body?: string; author_association?: string; user?: { login: string; type: string } } = {},
) => ({
  action: "created",
  issue: { number: 7 },
  comment: {
    id: 1,
    body: "Please rename this",
    author_association: "OWNER",
    user: { login: "ada", type: "User" },
    ...over,
  },
});

const run = (id: number, status: string, conclusion: string | null) => ({
  id,
  name: `c${id}`,
  status,
  conclusion,
});

describe("what to watch", () => {
  it("reads links and short names", () => {
    const seven = { repo: "ada/tools", number: 7 };
    for (const text of [
      "Ada/Tools#7",
      "https://github.com/ada/tools/pull/7",
      "https://github.com/ada/tools/issues/7#issuecomment-1",
      "https://github.com/ada/tools/pull/7/files",
    ]) {
      expect(parseWatchTarget(text)).toEqual(seven);
    }
    expect(parseWatchTarget("ada/tools@feat/x")).toEqual({ repo: "ada/tools", ref: "feat/x" });
    expect(parseWatchTarget("https://github.com/ada/tools/commit/abc123")).toEqual({
      repo: "ada/tools",
      ref: "abc123",
    });
  });

  it("refuses anything else", () => {
    for (const text of [
      "",
      "7",
      "ada/tools",
      "https://evil.example/ada/tools/pull/7",
      "ada/tools@../../user",
    ]) {
      expect(parseWatchTarget(text)).toBeUndefined();
    }
  });
});

describe("deliveries", () => {
  it("checks the signature", async () => {
    // From https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
    const signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
    const secret = "It's a Secret to Everybody";
    expect(await verifyGitHubSignature(secret, "Hello, World!", signature)).toBe(true);
    expect(await verifyGitHubSignature(secret, "Hello, World?", signature)).toBe(false);
    expect(await verifyGitHubSignature(secret, "Hello, World!", null)).toBe(false);
  });

  it("hears the repository's people and apps, not strangers or agents", () => {
    expect(readGitHubDelivery("issue_comment", comment())).toMatchObject({
      number: 7,
      text: "ada commented",
    });
    const app = { author_association: "NONE", user: { login: "lint[bot]", type: "Bot" } };
    expect(readGitHubDelivery("issue_comment", comment(app))).toBeDefined();
    expect(
      readGitHubDelivery("issue_comment", comment({ author_association: "CONTRIBUTOR" })),
    ).toBeUndefined();
    expect(
      readGitHubDelivery("issue_comment", comment({ body: `Done.\n${AGENT_MARK}` })),
    ).toBeUndefined();
  });

  it("makes one piece of news of a review and its comments", () => {
    const user = { login: "ada", type: "User" };
    const pull_request = { number: 7 };
    const review = {
      id: 5,
      state: "changes_requested",
      body: null,
      author_association: "OWNER",
      user,
    };
    const whole = readGitHubDelivery("pull_request_review", {
      action: "submitted",
      pull_request,
      review,
    });
    const part = readGitHubDelivery("pull_request_review_comment", {
      action: "created",
      pull_request,
      comment: {
        id: 9,
        pull_request_review_id: 5,
        body: "Typo",
        author_association: "OWNER",
        user,
      },
    });
    expect(whole).toMatchObject({ key: "review:5", text: "ada asked for changes" });
    expect(part).toMatchObject({ key: "review:5" });
    const empty = { ...review, state: "commented" };
    expect(
      readGitHubDelivery("pull_request_review", {
        action: "submitted",
        pull_request,
        review: empty,
      }),
    ).toBeUndefined();
  });

  it("leaves out pull requests that have moved on from the checked commit", () => {
    const check_suite = {
      head_sha: "new",
      pull_requests: [
        { number: 7, head: { sha: "new" } },
        { number: 8, head: { sha: "newer" } },
      ],
    };
    expect(readGitHubDelivery("check_suite", { action: "completed", check_suite })).toEqual({
      kind: "checks",
      sha: "new",
      numbers: [7],
    });
  });

  it("says when a pull request ends", () => {
    const closed = { action: "closed", pull_request: { number: 7, merged: true } };
    expect(readGitHubDelivery("pull_request", closed)).toMatchObject({
      text: "It was merged",
      final: true,
    });
  });
});

describe("checks", () => {
  it("waits for all of them", () => {
    expect(checksResult([], [])).toBeUndefined();
    expect(
      checksResult([run(1, "completed", "failure"), run(2, "queued", null)], []),
    ).toBeUndefined();
  });

  it("names those that did not pass", () => {
    const runs = [
      run(1, "completed", "success"),
      run(2, "completed", "failure"),
      run(3, "completed", "skipped"),
    ];
    expect(checksResult(runs, ["Docker"])).toEqual({
      text: "1 of 3 checks did not pass: c2 (failure). No checks from Docker so far",
      key: "checks:3",
    });
  });
});
