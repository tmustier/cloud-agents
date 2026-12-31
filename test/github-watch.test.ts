import { describe, expect, it } from "vite-plus/test";
import {
  AGENT_MARK,
  checksNews,
  noChecksNews,
  NO_CHECKS_MS,
  parseWatchTarget,
  readGitHubDelivery,
  silentApps,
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

const SHA = "abc1234def";

const check = (id: number, conclusion?: string) =>
  conclusion === undefined ? { id, name: `c${id}` } : { id, name: `c${id}`, conclusion };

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
      "ada/..#1",
      "ada/.#1",
      "ada/..@main",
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

  it("hears of checks that failed, of finished suites and of commit statuses", () => {
    const news = { kind: "checks", sha: SHA };
    const ofRun = (conclusion: string) =>
      readGitHubDelivery("check_run", {
        action: "completed",
        check_run: { head_sha: SHA, conclusion },
      });
    expect(ofRun("failure")).toEqual(news);
    expect(ofRun("success")).toBeUndefined();
    const check_suite = { head_sha: SHA };
    expect(readGitHubDelivery("check_suite", { action: "completed", check_suite })).toEqual(news);
    expect(readGitHubDelivery("status", { sha: SHA, state: "success" })).toEqual(news);
    expect(readGitHubDelivery("status", { sha: SHA, state: "pending" })).toBeUndefined();
  });

  it("says when a pull request ends", () => {
    const pull_request = { number: 7, merged: true, closed_at: "2026-12-23T11:27:56Z" };
    expect(readGitHubDelivery("pull_request", { action: "closed", pull_request })).toMatchObject({
      key: "closed:2026-12-23T11:27:56Z",
      text: "It was merged",
      closure: { at: Date.parse(pull_request.closed_at), merged: true },
      final: true,
    });
  });
});

describe("checks", () => {
  it("waits while none has failed", () => {
    expect(checksNews(SHA, [], [])).toBeUndefined();
    expect(checksNews(SHA, [check(1, "success"), check(2)], [])).toBeUndefined();
  });

  it("gives up on a commit that nothing checks, but not on a workflow that waits", () => {
    const docker = { app: "Docker", slug: "docker", isOver: false, runs: 0 };
    const actions = { app: "GitHub Actions", slug: "github-actions", isOver: false, runs: 0 };
    expect(silentApps([docker, { ...docker, app: "Lint", runs: 1 }])).toEqual(["Docker"]);
    expect(noChecksNews(SHA, [docker], NO_CHECKS_MS - 1)).toBeUndefined();
    expect(noChecksNews(SHA, [docker], NO_CHECKS_MS)).toMatchObject({
      text: "No check has started on abc1234 in 10 minutes, so there seem to be none to wait for",
      isOver: true,
    });
    expect(noChecksNews(SHA, [], NO_CHECKS_MS)?.isOver).toBe(true);
    expect(noChecksNews(SHA, [docker, actions], NO_CHECKS_MS)).toBeUndefined();
    expect(noChecksNews(SHA, [{ ...actions, isOver: true }], NO_CHECKS_MS)?.isOver).toBe(true);
  });

  it("waits for a late build when only a skipped job is visible", () => {
    const skipped = [check(1, "skipped")];
    expect(checksNews(SHA, skipped, [])).toBeUndefined();
    expect(checksNews(SHA, [...skipped, check(2)], [])).toBeUndefined();
    expect(checksNews(SHA, [...skipped, check(2, "success")], [])?.text).toBe(
      "Checks on abc1234: 1 passed, 1 skipped",
    );
    expect(checksNews(SHA, [check(1, "neutral")], [])?.text).toBe("Checks on abc1234: 1 neutral");
    expect(checksNews(SHA, [check(1, "success")], [])?.text).toBe(
      "All checks passed on abc1234 (1)",
    );
    expect(noChecksNews(SHA, [], NO_CHECKS_MS, 1)?.text).toContain("1 skipped");
  });

  it("tells the first failure at once, and once", () => {
    const first = checksNews(SHA, [check(1, "failure"), check(2), check(3)], []);
    expect(first).toEqual({
      text: "Did not pass on abc1234: c1 (failure). 2 of 3 checks still running",
      key: `failing:${SHA}`,
      isOver: false,
    });
    const second = checksNews(SHA, [check(1, "failure"), check(2, "error"), check(3)], []);
    expect(second?.key).toBe(first?.key);
  });

  it("tells how all of them ended, again when one reports again", () => {
    const checks = [check(1, "success"), check(2, "failure"), check(3, "skipped")];
    const news = checksNews(SHA, checks, ["Docker"]);
    expect(news).toMatchObject({
      text: "Checks on abc1234: 1 passed, 1 skipped, 1 failed: c2 (failure). No checks from Docker so far",
      isOver: true,
    });
    const again = checksNews(
      SHA,
      [check(1, "success"), check(4, "success"), check(3, "skipped")],
      [],
    );
    expect(again?.text).toBe("Checks on abc1234: 2 passed, 1 skipped");
    expect(again?.key).not.toBe(news?.key);
  });
});
