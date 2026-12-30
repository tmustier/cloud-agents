import { expect, it } from "vite-plus/test";
import { watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { targetUrl } from "../src/github-watch.ts";

it("shortens what an agent watches as GitHub does", () => {
  expect(watchLabel(targetUrl("o/repo", { number: 6, isPull: true }))).toBe("repo#6");
  expect(watchLabel(targetUrl("o/repo", { number: 7, isPull: false }))).toBe("repo#7");
  expect(watchLabel(targetUrl("o/repo", { sha: "abc1234def" }))).toBe("repo@abc1234");
});
