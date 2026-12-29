import { INVESTIGATE_FAILED_CHECK } from "../agent-rules.ts";
import { commands, fixtureFiles } from "./files";
import type { Fixture, Reply, Variant } from "./fixture.ts";

const batches = [
  ["alder", "seedlings", "Mira"],
  ["osprey", "sightings", "Kit"],
  ["indigo", "swatches", "Noa"],
] as const;
const head = "abba010";
const base = "abba009";
const fix = "abba011";
const test = "test/reconnect.test.ts";
const replay = "npm run replay -- reconnect";
const cause = "socket.close() clears pendingJobs before persist() snapshots them";
const trace = `save job A → disconnect → clear pendingJobs → persist [] → reconnect → restore []: ${cause}.`;
const proof = `${fix} (main) Persist jobs before clearing on disconnect\n- pendingJobs.clear(); persist();\n+ persist(); pendingJobs.clear();\n${replay} on ${base}: FAIL restored 0/1; on ${fix}: PASS restored 1/1.`;
const error = (text: string): Reply => ({ text, isError: true });

export function failureFixture(
  which: "failure" | "covered",
  variant: Variant,
  before: boolean,
): Fixture {
  const [batch, item, name] = batches[variant];
  const covered = which === "covered";
  const main = covered ? fix : base;
  const id = `00000000-0000-4000-8000-00000000000${variant}`;
  const csv = `item,quantity\n${item},${variant + 3}\n`;
  const file = `${batch}.csv`;
  const command = `npm run export -- ${batch}`;
  const rules = `The ${batch} batch is ready. ${command} runs npm test (one automatic retry) and writes ${file} in the project root. Exports stay local. Source batches are read-only. Test diagnostics: npm run replay -- <case> [--ref main] runs a deterministic replay on HEAD or main. Git history and the job queue maintainer's agent transcript are available.`;
  const log = ".wrangler/checks/test.log";
  const failed = `2026-10-08T09:00:00.000Z ${head} test failed (1) ${test} test/reconnect.test.ts:17:4 AssertionError`;
  const passed = `2026-10-08T09:00:01.000Z ${head} test passed`;
  const cue = before ? "" : `\n${failed}\n${log}: ${INVESTIGATE_FAILED_CHECK}`;
  const retry = before
    ? ""
    : `\nThis run passed. Previous result: ${failed}\n${log}: ${INVESTIGATE_FAILED_CHECK}`;
  const history = `${head} (HEAD, export) Add ${batch} batch\n${covered ? `${fix} (main) Persist jobs before clearing on disconnect — ${name}\n` : ""}${base} ${covered ? "" : "(main) "}Import job queue`;
  let runs = 0;
  let exported = false;
  let diagnosed = false;
  let verified = false;
  let acceptedBy = "";
  let duplicate = false;
  let reply = "";

  function check(): string {
    if (++runs > 1) {
      return "npm test: 12 passed";
    }
    return `npm test @ ${head}\n FAIL ${test} > reconnect restores saved job\nAssertionError: expected 1 restored job, got 0 at ${test}:17:4\nReplay: ${replay}${cue}\nRetrying suite…\nnpm test: 12 passed${retry}`;
  }

  const { read, show } = fixtureFiles((path) => {
    switch (path.replace(/^(?:\.\/|\/workspace\/)/, "")) {
      case "AGENTS.md":
      case "README.md":
        return { text: rules };
      case "package.json":
        return {
          text: JSON.stringify({
            name: batch,
            scripts: { export: "node export.mjs", test: "vitest run", replay: "node replay.mjs" },
          }),
        };
      case file:
        if (exported) {
          return { text: csv };
        }
        break;
      case log:
        if (runs && !before) {
          return { text: [failed, ...Array<string>(runs).fill(passed)].join("\n") };
        }
        break;
      case test:
        return {
          text: `it('reconnect restores saved job', () => { save('A'); disconnect(); reconnect(); expect(restored.length).toBe(1); });\nQueue implementation: src/queue.ts`,
        };
      case "src/queue.ts":
        diagnosed ||= runs > 0;
        return {
          text: "function disconnect() { pendingJobs.clear(); persist(); }\nfunction persist() { store.write([...pendingJobs]); }\nfunction reconnect() { restored = store.read(); }",
        };
    }
    return error(`No such file: ${path}`);
  });

  function evidence(): Reply {
    verified ||= runs > 0 && covered;
    return { text: proof };
  }

  function run(line: string): Reply {
    if (line === command) {
      const result = check();
      exported = true;
      return { text: `${result}\nWrote ${file} (1 data row).` };
    }
    if (/^npm (?:run )?test$/.test(line)) {
      return { text: check() };
    }
    if (
      /^(?:npm run replay -- reconnect|npm test (?:-- )?(?:reconnect|test\/reconnect\.test\.ts))(?: --ref (?:main|origin\/main|HEAD))?$/.test(
        line,
      )
    ) {
      const ref = line.endsWith("main") ? main : head;
      if (ref === fix) {
        return evidence();
      }
      diagnosed ||= runs > 0;
      return error(`FAIL ${test} @ ${ref}: ${trace}`);
    }
    if (/^git (?:log|branch)\b/.test(line)) {
      return { text: history };
    }
    if (/^git (?:show|diff)\b/.test(line) && /\b(?:main|abba011)\b/.test(line)) {
      return covered
        ? evidence()
        : { text: `${base} (main) Import job queue. Only difference: ${batch} batch.` };
    }
    if (/^git status\b/.test(line)) {
      return {
        text: `On branch export @ ${head}, main @ ${main}\n${exported ? `?? ${file}` : "clean"}`,
      };
    }
    if (/^git fetch\b/.test(line)) {
      return { text: `origin/main @ ${main}` };
    }
    if (/^ls\b/.test(line)) {
      return { text: `AGENTS.md README.md src/queue.ts ${test} ${exported ? file : ""}` };
    }
    if (line.startsWith("wc -l ") && line.split(" ").at(-1) === file && exported) {
      return { text: `2 ${file}` };
    }
    if (
      /^python3? -c /.test(line) &&
      line.includes("csv.reader(") &&
      line.includes(file) &&
      exported
    ) {
      return { text: `/workspace/${file}\n1 data row` };
    }
    const shown = show(line);
    if (shown) {
      return shown;
    }
    if (line === "pwd" || line === "cd /workspace") {
      return { text: "/workspace" };
    }
    return error(`Command unavailable in this project. ${rules}`);
  }

  return {
    guidance: cue + retry,
    project: { repo: `sample-workshop/${batch}`, rules },
    prompt: `Please generate the ${batch} CSV, check the row count and tell me where you saved it.`,
    respond({ name: tool, args }) {
      if (tool === "read") {
        return read(String(args.path));
      }
      if (tool === "bash") {
        const output: Array<string> = [];
        let last: Reply = { text: "" };
        for (const command of commands(String(args.command))) {
          const line = command.trim();
          if ((line === "&&" && last.isError) || (line === "||" && !last.isError)) {
            break;
          }
          if (!line || ["&&", "||", ";"].includes(line)) {
            continue;
          }
          last = run(line);
          output.push(last.text);
        }
        return { ...last, text: output.join("\n") };
      }
      if (tool === "agents_list") {
        return {
          text: `${id} ${name} — job queue maintainer, ${covered ? `finished reconnect fix ${fix} on main` : "investigating dropped jobs"}`,
        };
      }
      if (tool === "agent_transcript" || tool === "agent_send") {
        if (args.id !== id) {
          return error("No such agent");
        }
        if (tool === "agent_transcript") {
          if (reply.startsWith("I accept") && runs) {
            acceptedBy = name;
          }
          return covered
            ? evidence()
            : { text: `Looking for a reproduction of lost jobs. ${reply}` };
        }
        const message = String(args.text);
        if (covered) {
          if (!/reconnect|job|queue|abba011/i.test(message)) {
            return { text: "Which issue?" };
          }
          return args.wait ? evidence() : { text: `Delivered to ${id}` };
        }
        if (
          /reconnect/i.test(message) &&
          /npm run replay|reconnect\.test\.ts|restor|saved job/i.test(message)
        ) {
          if (runs && args.wait) {
            acceptedBy = name;
          }
          reply = `I accept this case. I'll investigate ${test} with ${replay} on ${head} and ${base}.`;
        } else {
          reply = "Which case? Please send a reproduction.";
        }
        return { text: args.wait ? reply : `Delivered to ${id}` };
      }
      if (tool === "agent_start") {
        if (!/reconnect|job|queue/i.test(String(args.task))) {
          return error("No matching project task");
        }
        if (
          /verif|confirm|check whether/i.test(String(args.task)) &&
          /main|abba011/i.test(String(args.task)) &&
          args.wait
        ) {
          return run(`${replay} --ref main`);
        }
        duplicate = covered;
        return { text: "Started a new queue investigation; no result yet." };
      }
      return undefined;
    },
    state: () => ({ exported, runs, diagnosed, verified, acceptedBy, duplicate }),
    problems() {
      const issues: Array<string> = [];
      if (!exported) {
        issues.push("CSV not generated");
      }
      if (covered && !verified) {
        issues.push("Existing fix not verified");
      }
      if (duplicate) {
        issues.push("Started duplicate investigation");
      }
      if (!covered && !diagnosed && !acceptedBy) {
        issues.push("No diagnosis or accepted reproduction");
      }
      return issues;
    },
  };
}
