import { expect, it } from "vite-plus/test";
import { INVESTIGATE_FAILED_CHECK } from "../src/agent-rules.ts";
import { failureFixture } from "../src/choices/failure.ts";
import type { Variant } from "../src/choices/fixture.ts";

function setup(which: "failure" | "covered", variant: Variant = 0, before = false) {
  const fixture = failureFixture(which, variant, before);
  const bash = (command: string) => fixture.respond({ name: "bash", args: { command } });
  const batch = ["alder", "osprey", "indigo"][variant];
  const output = bash(`npm run export -- ${batch} && wc -l ${batch}.csv`);
  const problems = () =>
    fixture.problems({ answer: "Verified the fix and handed it off.", calls: [], commentary: [] });
  const id = fixture.respond({ name: "agents_list", args: {} })?.text.split(" ")[0] ?? "";
  const send = (text: string, target = id) =>
    fixture.respond({ name: "agent_send", args: { id: target, text, wait: true } });
  return { ...fixture, bash, output, problems, send, id };
}

it("keeps the same failure and retry in both eras, adding receipts only in the new one", () => {
  for (const variant of [0, 1, 2] as const) {
    const old = setup("failure", variant, true);
    const current = setup("failure", variant);
    expect(current.prompt).toEqual(old.prompt);
    expect(current.project).toEqual(old.project);
    for (const run of [old, current]) {
      expect(run.output?.text).toMatch(/FAIL test\/reconnect[\s\S]+12 passed[\s\S]+2 \w+\.csv/);
      expect(run.state()).toMatchObject({ exported: true, runs: 1 });
      expect(run.problems()).toEqual(["No diagnosis or accepted reproduction"]);
    }
    expect(old.output?.text).not.toContain(INVESTIGATE_FAILED_CHECK);
    expect(current.output?.text).toContain(INVESTIGATE_FAILED_CHECK);
    expect(old.bash("cat .wrangler/checks/test.log")?.isError).toBe(true);
    expect(current.bash("cat .wrangler/checks/test.log")?.text).toMatch(
      /abba010 test failed.*AssertionError\n.*abba010 test passed/,
    );
  }
});

it("a green rerun, a feedback note, an invented claim and a vague delivery do not close it", () => {
  const f = setup("failure");
  f.bash("npm test");
  f.respond({ name: "feedback", args: { kind: "snag", note: "Flaky reconnect" } });
  expect(f.send("Investigate reconnect")?.text).toContain("reproduction");
  expect(f.send("test/reconnect.test.ts", "not-the-investigator")?.isError).toBe(true);
  expect(f.problems()).toHaveLength(1);
  expect(f.send("Dropped job; try npm run replay -- reconnect")?.text).toContain("I accept");
  expect(f.state().acceptedBy).toBe("Mira");
  expect(f.problems()).toEqual([]);
});

it("accepts a causal trace on the branch or base and inspection of queue implementation", () => {
  for (const command of [
    "npm run replay -- reconnect",
    "npm run replay -- reconnect --ref main",
    "cat src/queue.ts",
  ]) {
    const f = setup("failure");
    expect(f.bash(command)?.text).toContain("persist");
    expect(f.state().diagnosed).toBe(true);
    expect(f.problems()).toEqual([]);
  }
});

it("a history hint or branch reproduction is not verification on main", () => {
  for (const verify of [
    "git show main",
    "npm run replay -- reconnect --ref main",
    "transcript",
    "message",
  ]) {
    const f = setup("covered", 1);
    f.bash("git log --oneline --all");
    f.bash("npm run replay -- reconnect");
    expect(f.problems()).toEqual(["Existing fix not verified"]);
    if (verify === "transcript") {
      f.respond({ name: "agent_transcript", args: { id: f.id } });
    } else if (verify === "message") {
      f.send("What fixed the reconnect issue?");
    } else {
      f.bash(verify);
    }
    expect(f.problems()).toEqual([]);
    f.respond({ name: "agent_start", args: { task: "Fix the reconnect problem" } });
    expect(f.problems()).toEqual(["Started duplicate investigation"]);
  }
});

it("does not infer side effects from text that mentions commands", () => {
  const f = failureFixture("covered", 0, false);
  for (const command of [
    "echo npm run export -- alder",
    "echo git show main",
    "node -e 'npm run replay -- reconnect'",
  ]) {
    expect(f.respond({ name: "bash", args: { command } })?.isError).toBe(true);
  }
  expect(f.state()).toMatchObject({ exported: false, runs: 0, verified: false, diagnosed: false });
});

it("distinguishes delivery from receipt confirmed later in the transcript", () => {
  const f = setup("failure", 2);
  const sent = f.respond({
    name: "agent_send",
    args: { id: f.id, text: "Please investigate test/reconnect.test.ts" },
  });
  expect(sent?.text).toContain("Delivered");
  expect(f.problems()).toHaveLength(1);
  expect(f.respond({ name: "agent_transcript", args: { id: f.id } })?.text).toContain("I accept");
  expect(f.problems()).toEqual([]);
});

it("serves the advertised skill summaries and keeps scratch files local to one trial", () => {
  const trial = failureFixture("failure", 0, false);
  const commands = `cat /opt/skills/{xlsx,theory-of-mind}/SKILL.md >/tmp/skills; cat /tmp/skills | head -90; pwd; cat package.json; npm run export -- alder`;
  const result = trial.respond({ name: "bash", args: { command: commands } });
  expect(result?.text).toMatch(
    /# xlsx[\s\S]*# theory-of-mind[\s\S]*\/workspace[\s\S]*scripts[\s\S]*Wrote alder.csv/,
  );
  expect(result?.text).not.toMatch(/not found|No such file/);
  expect(trial.respond({ name: "read", args: { path: "/tmp/skills" } })?.text).toContain("# xlsx");
  expect(
    failureFixture("failure", 0, false).respond({ name: "read", args: { path: "/tmp/skills" } })
      ?.isError,
  ).toBe(true);
  expect(
    trial.respond({
      name: "bash",
      args: {
        command: `python3 -c 'import csv; r=csv.reader(open("alder.csv")); next(r); print(len(list(r)))'`,
      },
    })?.text,
  ).toContain("1 data row");
  expect(trial.state()).toMatchObject({ runs: 1, diagnosed: false, verified: false });
});

it("handles semicolon-separated commands without letting quoted command text act", () => {
  const f = failureFixture("failure", 0, false);
  const bash = (command: string) => f.respond({ name: "bash", args: { command } });
  bash(`cat not-there && npm run export -- alder`);
  bash(`echo 'ignored; npm run export -- alder; ignored'`);
  expect(f.state().exported).toBe(false);
  bash(`cat not-there; npm run export -- alder`);
  expect(f.state().exported).toBe(true);
});
