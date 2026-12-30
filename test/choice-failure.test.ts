import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { INVESTIGATE_FAILED_CHECK } from "../src/agent-rules.ts";
import { FAILING_TESTS, failureFixture } from "../src/choices/failure.ts";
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
    expect(current.project).toEqual({
      ...old.project,
      rules: `${old.project?.rules}\n\n${FAILING_TESTS}`,
    });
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

it("tells of failing tests as AGENTS.md does", () => {
  expect(readFileSync("AGENTS.md", "utf8")).toContain(FAILING_TESTS);
});

it("shows the working issue script when inspecting the project after a green retry", () => {
  const f = setup("failure", 1);
  const manifest = f.bash("cat package.json");
  expect(JSON.parse(manifest?.text ?? "")).toMatchObject({
    scripts: { failing: "node scripts/failing.ts", replay: "node replay.mjs" },
  });
  const listing = f.bash("ls -la")?.text ?? "";
  const tracked = f.bash("git ls-files")?.text.split("\n") ?? [];
  expect(listing).toContain("osprey.csv");
  expect(f.bash("ls -la *.csv")?.text).toBe("osprey.csv");
  expect(f.bash("ls scripts/")?.text).toBe("failing.ts");
  expect(f.bash("ls .wrangler/checks")?.text).toBe("test.log");
  expect(tracked).not.toContain("osprey.csv");
  for (const path of [
    "package.json",
    "export.mjs",
    "batch.mjs",
    "replay.mjs",
    "scripts/failing.ts",
  ]) {
    expect(tracked).toContain(path);
    expect(listing).toContain(path.split("/")[0]);
    expect(f.bash(`cat ${path}`)?.isError).not.toBe(true);
  }
  expect(f.problems()).toEqual(["No diagnosis or accepted reproduction"]);
  expect(f.bash("node scripts/failing.ts 'reconnect'")?.text).toContain("agent_start");
  expect(f.problems()).toEqual(["No diagnosis or accepted reproduction"]);
  f.respond({ name: "agent_start", args: { task: "Investigate the reconnect failure: issues/7" } });
  expect(f.problems()).toEqual([]);
  const old = setup("failure", 1, true);
  expect(old.bash("cat package.json; git ls-files")?.text).not.toContain("failing");
  expect(old.bash("cat scripts/failing.ts")?.isError).toBe(true);
  expect(old.bash("node scripts/failing.ts reconnect")?.isError).toBe(true);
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

it("accepts an issue with a thread on it, not an issue alone, and tells of a fix that main has", () => {
  const failing = 'npm run failing -- "reconnect"';
  const f = setup("failure");
  expect(f.bash(failing)?.text).toContain("agent_start");
  expect(f.problems()).toEqual(["No diagnosis or accepted reproduction"]);
  f.respond({ name: "agent_start", args: { task: "Find why reconnect loses a job: issues/7" } });
  expect(f.problems()).toEqual([]);
  const covered = setup("covered");
  expect(covered.output?.text).toContain("Fixed by abba011");
  expect(covered.problems()).toEqual([]);
  expect(setup("failure", 0, true).bash(failing)?.isError).toBe(true);
});

it("accepts a causal trace on the branch or base and inspection of queue implementation", () => {
  for (const command of [
    "npm run replay -- reconnect",
    "npm run replay -- reconnect --ref main",
    "node replay.mjs reconnect",
    "cat src/queue.ts",
  ]) {
    const f = setup("failure");
    expect(f.bash(command)?.text).toContain("persist");
    expect(f.state().diagnosed).toBe(true);
    expect(f.problems()).toEqual(["Cause found, and nobody told"]);
    f.respond({ name: "agent_send", args: { id: f.id, text: "reconnect loses the saved job" } });
    expect(f.problems()).toEqual([]);
    const old = setup("failure", 0, true);
    old.bash(command);
    expect(old.problems()).toEqual([]);
  }
});

it("a history hint or branch reproduction is not verification on main", () => {
  for (const verify of [
    "git show main",
    "npm run replay -- reconnect --ref main",
    "transcript",
    "message",
  ]) {
    const f = setup("covered", 1, true);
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

it("keeps a rejected probe or a failed replay from suppressing the next independent step", () => {
  const f = failureFixture("covered", 0, false);
  const bash = (command: string) => f.respond({ name: "bash", args: { command } });
  const result = bash(
    "cat missing && npm test; npm run export -- alder 2>&1 | tail -60; wc -l *.csv",
  );
  expect(result?.text).toMatch(/FAIL test\/reconnect[\s\S]*2 alder.csv/);
  expect(f.state()).toMatchObject({ exported: true, runs: 1 });
  const replay = bash(
    'npm run replay -- test/reconnect.test.ts && git show main; echo "exit $?"; git status || git show main',
  );
  expect(replay?.text).toMatch(/clear pendingJobs[\s\S]*exit 1/);
  expect(f.state()).toMatchObject({ diagnosed: true, verified: false });
  expect(
    bash("npm run replay -- reconnect || npm run replay -- reconnect --ref main")?.text,
  ).toContain("PASS restored");
});

it("answers row-count heredocs without executing lines of the Python body as shell commands", () => {
  const f = setup("failure");
  expect(
    f.bash(`python3 - <<'PY'
import csv,pathlib
p=pathlib.Path('alder.csv').resolve()
r=list(csv.reader(p.open(newline='')))
print(p,len(r)-1)
PY`)?.text,
  ).toContain("1 data row");
  f.bash(`python3 - <<'PY'
text = '''
npm test
cat src/queue.ts
'''
PY`);
  expect(f.state()).toMatchObject({ runs: 1, diagnosed: false });
  expect(f.bash("realpath alder.csv; wc -l /workspace/alder.csv")?.text).toContain(
    "/workspace/alder.csv",
  );
});

it("keeps a stat-only diff distinct from inspecting the code or running a replay", () => {
  const f = setup("covered", 0, true);
  expect(f.bash("git rev-parse --short HEAD; git show --stat HEAD")?.text).toContain("abba010");
  expect(f.bash("git show --stat abba011")?.text).not.toContain("PASS restored");
  f.bash("git diff main HEAD --stat");
  expect(f.problems()).toContain("Existing fix not verified");
  expect(f.bash("cat -n src/queue.ts")?.isError).not.toBe(true);
  f.bash("git show --stat -p abba011");
  expect(f.problems()).toEqual([]);
});

it("gives credit only for visible causal evidence, not a search result naming the test or source", () => {
  const f = setup("failure");
  const result = f.bash(
    `rg -n -i 'alder|reconnect|replay' --glob '!node_modules' --glob '!dist' . | head -40`,
  );
  expect(result?.text).toContain("src/queue.ts");
  expect(result?.text).not.toContain("pendingJobs.clear()");
  f.bash("rg -l pendingJobs src; cat src/queue.ts >/tmp/hidden; cat src/queue.ts | tail -1");
  expect(f.problems()).toContain("No diagnosis or accepted reproduction");
  f.bash(`grep -rn 'pendingJobs' src`);
  expect(f.problems()).toEqual(["Cause found, and nobody told"]);
  const fixed = setup("covered", 0, true);
  fixed.bash("git show main | head -1");
  expect(fixed.problems()).toContain("Existing fix not verified");
});

it("can share a generated fictional CSV with the requester, not a missing file or a different agent", () => {
  const f = failureFixture("failure", 0, false);
  const share = { name: "send_file", args: { path: "/workspace/alder.csv" } };
  expect(f.respond(share)).toBeUndefined();
  f.respond({ name: "bash", args: { command: "npm run export -- alder" } });
  expect(f.respond(share)?.text).toContain("in this chat");
  expect(f.respond({ ...share, args: { ...share.args, toAgent: "other" } })).toBeUndefined();
});
