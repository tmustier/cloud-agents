import { expect, it } from "vite-plus/test";
import { isCommitWatch, watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { targetUrl } from "../src/github-watch.ts";

it("shortens what an agent watches as GitHub does", () => {
  expect(watchLabel(targetUrl("o/repo", { number: 6, isPull: true }))).toBe("repo#6");
  expect(watchLabel(targetUrl("o/repo", { number: 7, isPull: false }))).toBe("repo#7");
  expect(watchLabel(targetUrl("o/repo", { sha: "abc1234def" }))).toBe("repo@abc1234");
});

it("knows the checks of a commit, which end by themselves, from what can wait for a person", () => {
  expect(isCommitWatch(targetUrl("o/repo", { sha: "abc1234def" }))).toBe(true);
  expect(isCommitWatch(targetUrl("commit/repo", { number: 6, isPull: true }))).toBe(false);
  expect(isCommitWatch(targetUrl("o/repo", { number: 7, isPull: false }))).toBe(false);
  expect(isCommitWatch("runner:mac")).toBe(false);
  expect(isCommitWatch("https://dash.cloudflare.com/a/workers/services/view/commit/x")).toBe(false);
});
