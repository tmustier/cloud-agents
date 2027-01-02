import { expect, it } from "vite-plus/test";
import { plainResult, stepFacts } from "../src/step-facts.ts";

const bash = (command: string, text: string, isError = false) =>
  stepFacts({ name: "bash", arguments: { command } }, "bash", { text, isError });
const ended = (output: string, report: string) => `${output}\n\n<harness>\n${report}\n</harness>`;

it("reads why a command failed from what Pi reports after its output", () => {
  expect(bash("make", ended("no rule", "[error] Command exited with code 2"), true).failure).toBe(
    "exit 2",
  );
  expect(
    bash("rg TODO src", "<harness>\n[error] Command exited with code 1\n</harness>", true).failure,
  ).toBe("no matches");
  expect(
    bash("sleep 900", ended("", "[error] Command timed out after 600 seconds"), true).failure,
  ).toBe("timeout 600s");
  expect(
    bash(
      "make",
      ended("x", "[error] Command exited with code 2\n[info] The rest is in a file"),
      true,
    ).failure,
  ).toBe("exit 2");
});

it("reads outcomes from the results of Pi and of the Antigravity CLI alike", () => {
  const pushed = "To github.com:acme/app.git\n   1a2b3c4..5d6e7f8  main -> main\n";
  const outcomes = [{ verb: "pushed", data: [{ text: "main" }], tone: "success" }];
  expect(bash("git push", pushed).outcomes).toEqual(outcomes);
  const agy = `Command exited with code 0.\n\nCommand output:\n${pushed}`;
  expect(bash("git push", agy).outcomes).toEqual(outcomes);
  const merged = { verb: "merged", data: [{ text: "PR #87" }], tone: "success" };
  const command = "gh pr merge 87 --squash";
  expect(bash(command, "").outcomes).toEqual([merged]);
  expect(
    bash(command, "Command exited with code 0.\n\nNo output from the command.").outcomes,
  ).toEqual([merged]);
});

it("counts what reached the model, and the lines of a file that changed or was written", () => {
  expect(bash("cat a", "x".repeat(70_000))).toEqual({ size: 70_000 });
  const patch = "@@ -1,2 +1,3 @@\n one\n-two\n+2\n+3\n";
  expect(stepFacts(undefined, "edit", { text: "Edited a", isError: false, patch }).diff).toEqual({
    added: 2,
    removed: 1,
  });
  const write = { name: "write", arguments: { path: "a", content: "one\ntwo\n" } };
  expect(stepFacts(write, "write", { text: "Wrote a", isError: false }).lines).toBe(2);
});

it("keeps a long error to a line", () => {
  const { failure = "" } = stepFacts(undefined, "mail__send", {
    text: `Bad request ${"x".repeat(5000)}`,
    isError: true,
  });
  expect(failure.length).toBeLessThanOrEqual(160);
  expect(failure.startsWith("Bad request")).toBe(true);
});

it("leaves text that only mentions a report alone", () => {
  const text = "a <harness> in the middle\nof a file";
  expect(plainResult(text, false)).toBe(text);
});
