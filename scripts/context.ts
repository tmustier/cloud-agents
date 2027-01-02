import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { groupsOf, sumOfParts } from "../src/context-parts.ts";
import type { ContextPart, PartKind } from "../src/context-parts.ts";

/**
 * npm run context [-- <commit>]: the instructions and tools that every new agent is sent from this checkout, in
 * estimated tokens for each kind of model, and with a commit or branch, what changed since. For seeing what a change
 * to the prompt or to a tool's description costs before it is released.
 */
const ROOT = join(import.meta.dirname, "..");
const VP = join(ROOT, "node_modules/.bin/vp");

type Counted = { name: string; counted: string; parts: Array<ContextPart> };
type Report = { after: Array<Counted>; before?: Array<Counted> };

const KIND_NAMES: Partial<Record<PartKind, string>> = {
  platform: "Platform instructions",
  skills: "Skills",
  tools: "Tools",
};

const DUMP = `import { writeFileSync } from "node:fs";
import { it } from "vite-plus/test";
import { Agent, fake, nodeState } from "./node-worker.ts";

it("writes what this checkout sends every new agent", () => {
  const agent = new Agent(
    nodeState("context"),
    fake<Env>({ OWNER: "river", TIME_ZONE: "UTC", API_TOKEN: "none", PORTAL_DOMAIN: "" }),
  );
  writeFileSync(process.env["CONTEXT_SURFACE"] ?? "", JSON.stringify(agent.choiceSurface()));
});
`;

function run(command: string, args: Array<string>, cwd: string, env: Record<string, string> = {}) {
  const ran = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
  if (ran.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}:\n${ran.stdout}${ran.stderr}`);
  }
  return ran.stdout.trim();
}

/** What the commit sent every new agent, as its own code builds it. */
function surfaceAt(commit: string, folder: string): string {
  const tree = join(folder, "tree");
  const surface = join(folder, "before.json");
  run("git", ["worktree", "add", "--detach", tree, commit], ROOT);
  try {
    symlinkSync(join(ROOT, "node_modules"), join(tree, "node_modules"));
    writeFileSync(join(tree, "test/context-surface.test.ts"), DUMP);
    run(VP, ["test", "run", "test/context-surface.test.ts"], tree, { CONTEXT_SURFACE: surface });
  } finally {
    run("git", ["worktree", "remove", "--force", tree], ROOT);
  }
  return surface;
}

const whole = new Intl.NumberFormat("en");
const signed = new Intl.NumberFormat("en", { signDisplay: "exceptZero" });
const nameOf = (part: ContextPart) => part.name.replace(/^mcp_cloud_/, "");

const cellText = ({ after, before }: Cell) =>
  after === undefined && before === undefined
    ? "–"
    : `${whole.format(after ?? 0)}${before === undefined || before === (after ?? 0) ? "" : ` (${signed.format((after ?? 0) - before)})`}`;

function table(title: string, models: ReadonlyArray<string>, rows: ReadonlyArray<Row>): string {
  const lines = [
    [title, ...models],
    ...rows.map(({ name, cells }) => [name, ...cells.map(cellText)]),
  ];
  const widths = lines[0]?.map((_, column) =>
    Math.max(...lines.map((line) => line[column]?.length ?? 0)),
  );
  return lines
    .map((line) =>
      line
        .map((text, column) =>
          column === 0 ? text.padEnd(widths?.[0] ?? 0) : text.padStart((widths?.[column] ?? 0) + 2),
        )
        .join("")
        .trimEnd(),
    )
    .join("\n");
}

type Cell = { after: number | undefined; before?: number };
type Row = { name: string; cells: Array<Cell> };

function rowsOf(report: Report) {
  const cellsOf = (tokens: (parts: ReadonlyArray<ContextPart>) => number | undefined) =>
    report.after.map(({ parts }, index): Cell => {
      const before = report.before?.[index]?.parts;
      return {
        after: tokens(parts),
        ...(before !== undefined && { before: tokens(before) ?? 0 }),
      };
    });
  const all = [...report.after, ...(report.before ?? [])].flatMap(({ parts }) => parts);
  const groups = groupsOf(all).map(({ kind }): Row => {
    const count = report.after[0]?.parts.filter((part) => part.kind === kind).length ?? 0;
    return {
      name: `${KIND_NAMES[kind] ?? kind}${kind === "tools" ? ` (${count})` : ""}`,
      cells: cellsOf((parts) => sumOfParts(parts.filter((part) => part.kind === kind))),
    };
  });
  const total: Row = { name: "Total", cells: cellsOf(sumOfParts) };
  const sizeOf = (name: string) =>
    Math.max(0, ...all.flatMap((part) => (nameOf(part) === name ? [part.tokens] : [])));
  const parts = [...new Set(all.flatMap((part) => (part.kind === "tools" ? [nameOf(part)] : [])))]
    .toSorted((a, b) => sizeOf(b) - sizeOf(a))
    .map((name): Row => ({
      name,
      cells: cellsOf((own) => own.find((part) => nameOf(part) === name)?.tokens),
    }));
  const isChanged = ({ cells }: Row) =>
    cells.some(({ after, before }) => before !== undefined && before !== (after ?? 0));
  return {
    groups: [...groups, total],
    parts: report.before === undefined ? parts : parts.filter(isChanged),
  };
}

const [commit] = process.argv.slice(2);
const folder = mkdtempSync(join(tmpdir(), "cloud-agents-context-"));
try {
  const reportAt = join(folder, "report.json");
  const sha = commit === undefined ? undefined : run("git", ["rev-parse", "--short", commit], ROOT);
  run(VP, ["test", "run", "test/context-report.test.ts"], ROOT, {
    CONTEXT_REPORT: reportAt,
    ...(commit !== undefined && { CONTEXT_BEFORE: surfaceAt(commit, folder) }),
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- written by test/context-report.test.ts a moment ago.
  const report = JSON.parse(readFileSync(reportAt, "utf8")) as Report;
  const models = report.after.map(({ name }) => name);
  const { groups, parts } = rowsOf(report);
  const since = sha === undefined ? "" : `, with the change since ${commit} (${sha}) in brackets`;
  process.stdout.write(
    `${[
      `What every new agent is sent from this checkout, in estimated tokens${since}.`,
      "",
      table("", models, groups),
      "",
      parts.length === 0
        ? "No tool changed."
        : table(sha === undefined ? "Tools" : "Tools that changed", models, parts),
      "",
      `Counted as ${report.after.map(({ name, counted }) => `${name}: ${counted}`).join("; ")}.`,
      "An agent's own first request holds more: its owner's instructions, its project's AGENTS.md, connections, secrets",
      "and the first message, and on Gemini the Antigravity CLI's own prompt and tools. Tokens and cost in a chat's menu",
      "shows all of it against the provider's count, and the context_parts view of sessions_sql has it for every agent.",
    ].join("\n")}\n`,
  );
} finally {
  rmSync(folder, { recursive: true, force: true });
}
