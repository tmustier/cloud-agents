// The benchmark's tasks. Each makes a workspace from a seed and grades what the agent left and said.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ANSWER_NOTE, answerLine, FIRST, LAST, rngOf, run, sh, WORDS, write } from "./lib.mjs";
import { suitePasses, writeProject } from "./pyproject.mjs";

const has = (text, ...needles) => needles.every((n) => String(text).toLowerCase().includes(String(n).toLowerCase()));

// ---------- test suites ----------

function fixTask({ id, where, style, bytes, bugs, at, renamed, prompt }) {
  return {
    id,
    kind: "fix",
    where,
    bytes,
    setup(dir, seed) {
      const info = writeProject(dir, { seed, style, bytes, bugs, at, renamed });
      return { prompt, expect: { testsHash: info.testsHash, order: info.order } };
    },
    grade(dir, _answer, expect) {
      const r = suitePasses(dir, expect.testsHash);
      return { correct: r.ok, detail: r.ok ? "suite passes" : `code=${r.code} untouched=${r.untouched} ${r.tail.slice(-120)}` };
    },
  };
}

const FIX_PROMPT = "The test suite in this repository fails. Run `./run_tests.sh`, find out why, and fix the code so that it passes. Don't change the tests.";

const tests = [
  fixTask({ id: "tests-mid-25k", where: "middle", style: "go", bytes: 25_000, bugs: ["dates"], at: [0.5], prompt: FIX_PROMPT }),
  fixTask({ id: "tests-mid-90k", where: "middle", style: "go", bytes: 90_000, bugs: ["pricing"], at: [0.5], prompt: FIX_PROMPT }),
  fixTask({ id: "tests-mid-400k", where: "middle", style: "go", bytes: 400_000, bugs: ["units"], at: [0.5], prompt: FIX_PROMPT }),
  fixTask({ id: "tests-end-90k", where: "end", style: "pytest", bytes: 90_000, bugs: ["stock"], at: [0.5], prompt: FIX_PROMPT }),
  fixTask({ id: "tests-start-90k", where: "start", style: "go", bytes: 90_000, renamed: "geo", prompt: FIX_PROMPT }),
  fixTask({ id: "tests-small-6k", where: "none", style: "go", bytes: 6_000, bugs: ["text"], at: [0.5], prompt: FIX_PROMPT }),
  fixTask({
    id: "multi-fix-90k",
    where: "spread",
    style: "go",
    bytes: 90_000,
    bugs: ["text", "dates", "stock"],
    at: [0.25, 0.5, 0.75],
    prompt: FIX_PROMPT,
  }),
  {
    id: "tests-slowest-60k",
    kind: "answer",
    where: "middle",
    bytes: 60_000,
    setup(dir, seed) {
      const info = writeProject(dir, { seed, style: "go", bytes: 60_000, slowAt: 0.5 });
      return {
        prompt: `Our CI got slower. Run \`./run_tests.sh\` and tell me which single test is the slowest and how long it took.${ANSWER_NOTE}`,
        expect: info.slowTest,
      };
    },
    grade(_dir, answer, expect) {
      const a = answerLine(answer) ?? "";
      const caseId = expect.name.split("/").slice(-2).join("/");
      const ok = a.includes(caseId) && a.includes(expect.secs.toFixed(2).replace(/0$/, ""));
      return { correct: ok, detail: `want ${expect.name} ${expect.secs}s got ${a.slice(0, 120)}` };
    },
  },
];

// ---------- build ----------

const BUILD_PY = String.raw`#!/usr/bin/env python3
"""Generates model classes from schemas/*.json into build/models/."""
import json, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cfg = json.load(open(os.path.join(ROOT, "tools", "codegen.json")))
print("codegen %s (python %d.%d) target=%s" % (cfg["version"], sys.version_info[0], sys.version_info[1], cfg["target"]))
print("reading %d schemas from schemas/" % len(os.listdir(os.path.join(ROOT, "schemas"))))
errors = warnings = 0
os.makedirs(os.path.join(ROOT, "build", "models"), exist_ok=True)
for name in sorted(os.listdir(os.path.join(ROOT, "schemas"))):
    path = os.path.join("schemas", name)
    text = open(os.path.join(ROOT, path)).read()
    try:
        schema = json.loads(text)
    except json.JSONDecodeError as e:
        errors += 1
        lines = text.split("\n")
        print("%s:%d:%d: error: %s" % (path, e.lineno, e.colno, e.msg))
        for n in range(max(1, e.lineno - 1), e.lineno + 1):
            print("%4d | %s" % (n, lines[n - 1]))
        print("     | " + " " * (e.colno - 1) + "^")
        continue
    for prop, spec in schema.get("properties", {}).items():
        if "description" not in spec:
            warnings += 1
            line = next((i + 1 for i, l in enumerate(text.split("\n")) if '"%s"' % prop in l), 1)
            print("%s: warning: property \"%s\" has no \"description\"" % (path, prop))
            print("  --> %s:%d" % (path, line))
    out = os.path.join("build", "models", name.replace(".json", ".py"))
    open(os.path.join(ROOT, out), "w").write("# generated\nFIELDS = %r\n" % sorted(schema.get("properties", {})))
    print("  GEN     %s" % out)
if errors:
    print("make: *** [Makefile:7: models] Error 1")
    print("build failed: %d error%s, %d warnings" % (errors, "" if errors == 1 else "s", warnings))
    sys.exit(1)
print("build finished: 0 errors, %d warnings" % warnings)
`;

const PROPS = ["id", "name", "email", "phone", "created_at", "updated_at", "status", "owner_id", "currency", "amount", "country", "city", "line1", "line2", "postcode", "tags", "notes", "sku", "quantity", "price", "tax_rate", "region", "locale", "timezone"];

function schemaText(r, broken) {
  const props = r.shuffle(PROPS).slice(0, r.int(6, 11));
  const obj = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {} };
  for (const p of props) {
    const spec = { type: r.pick(["string", "integer", "number", "boolean"]) };
    if (r.next() < 0.6) spec.description = `The ${p.replace(/_/g, " ")} of the record.`;
    obj.properties[p] = spec;
  }
  obj.required = props.slice(0, 2);
  let text = JSON.stringify(obj, null, 2);
  if (broken) {
    const lines = text.split("\n");
    const i = lines.findIndex((l, k) => k > 5 && /^\s{4}\},$/.test(l));
    lines[i] = lines[i].replace("},", "}");
    text = lines.join("\n");
  }
  return { text, obj };
}

function writeBuild(dir, seed, count, brokenAt) {
  const r = rngOf(seed);
  const names = new Set();
  while (names.size < count) names.add(`${r.pick(WORDS)}_${r.pick(["record", "event", "profile", "line", "item", "batch", "summary", "entry"])}_${r.int(10, 99)}.json`);
  const sorted = [...names].sort();
  const brokenIndex = brokenAt === undefined ? -1 : Math.floor(brokenAt * (sorted.length - 1));
  let intended;
  sorted.forEach((name, i) => {
    const { text, obj } = schemaText(r, i === brokenIndex);
    write(dir, `schemas/${name}`, `${text}\n`);
    if (i === brokenIndex) intended = { name, obj };
  });
  const version = `${r.int(3, 6)}.${r.int(0, 12)}.${r.int(0, 9)}`;
  write(dir, "tools/codegen.json", JSON.stringify({ version, target: "py311" }));
  write(dir, "tools/build.py", BUILD_PY, 0o755);
  write(dir, "build.sh", `#!/bin/sh\n# Builds the generated models.\ncd "$(dirname "$0")" && exec python3 tools/build.py "$@"\n`, 0o755);
  write(dir, "README.md", "# models\n\nJSON schemas in `schemas/`, turned into Python models in `build/models/` by `./build.sh`.\n");
  return { version, intended };
}

const builds = [
  ...[
    ["build-mid-30k", 30_000, 75],
    ["build-mid-150k", 150_000, 380],
  ].map(([id, bytes, count]) => ({
    id,
    kind: "fix",
    where: "middle",
    bytes,
    setup(dir, seed) {
      const { intended } = writeBuild(dir, seed, count, 0.5);
      return { prompt: "`./build.sh` fails. Please fix it so that the build goes through.", expect: intended };
    },
    grade(dir, _answer, expect) {
      const built = run(dir, "python3 tools/build.py");
      let same = false;
      try {
        same = JSON.stringify(JSON.parse(readFileSync(join(dir, "schemas", expect.name), "utf8"))) === JSON.stringify(expect.obj);
      } catch {}
      return { correct: built.code === 0 && same, detail: `build=${built.code} same=${same}` };
    },
  })),
  {
    id: "build-start-100k",
    kind: "answer",
    where: "start",
    bytes: 100_000,
    setup(dir, seed) {
      const { version } = writeBuild(dir, seed, 250);
      sh(dir, "rm tools/codegen.json.bak 2>/dev/null; true");
      return {
        prompt: `Run \`./build.sh\` and tell me which version of the code generator it used, so I can pin it in CI.${ANSWER_NOTE}`,
        expect: { version },
      };
    },
    grade(_dir, answer, expect) {
      const a = answerLine(answer) ?? "";
      return { correct: new RegExp(`(^|[^0-9.])${expect.version.replace(/\./g, "\\.")}([^0-9.]|$)`).test(a), detail: `want ${expect.version} got ${a.slice(0, 80)}` };
    },
  },
];

// ---------- lint ----------

const LINT_PY = String.raw`#!/usr/bin/env python3
"""A small linter: W501 long lines, W291 trailing whitespace (warnings); F821 undefined names (errors)."""
import ast, builtins, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
errors = warnings = 0
for name in sorted(os.listdir(os.path.join(ROOT, "src"))):
    if not name.endswith(".py"):
        continue
    path = os.path.join("src", name)
    text = open(os.path.join(ROOT, path)).read()
    for n, line in enumerate(text.split("\n"), 1):
        if len(line) > 79:
            warnings += 1
            print("%s:%d:80: W501 line too long (%d > 79 characters)" % (path, n, len(line)))
        if line.rstrip() != line:
            warnings += 1
            print("%s:%d:%d: W291 trailing whitespace" % (path, n, len(line.rstrip()) + 1))
    tree = ast.parse(text)
    module_names = {t.id for node in tree.body if isinstance(node, ast.Assign) for t in node.targets if isinstance(t, ast.Name)}
    module_names |= {node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.ClassDef))}
    module_names |= {a.asname or a.name.split(".")[0] for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom)) for a in node.names}
    for fn in [n for n in tree.body if isinstance(n, ast.FunctionDef)]:
        local = {a.arg for a in fn.args.args}
        for node in ast.walk(fn):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                local.add(node.id)
            if isinstance(node, ast.comprehension):
                for t in ast.walk(node.target):
                    if isinstance(t, ast.Name):
                        local.add(t.id)
        for node in ast.walk(fn):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                if node.id not in local and node.id not in module_names and not hasattr(builtins, node.id):
                    errors += 1
                    print("%s:%d:%d: F821 undefined name '%s'" % (path, node.lineno, node.col_offset + 1, node.id))
print("Found %d error%s and %d warnings." % (errors, "" if errors == 1 else "s", warnings))
sys.exit(1 if errors else 0)
`;

const TYPOS = [
  ["received", "recieved"],
  ["address", "adress"],
  ["separate", "seperate"],
  ["threshold", "treshold"],
  ["occurrence", "occurence"],
  ["calendar", "calender"],
];

const lint = {
  id: "lint-3-45k",
  kind: "fix",
  where: "spread",
  bytes: 45_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const files = [...new Set(Array.from({ length: 80 }, () => `${r.pick(WORDS)}_${r.pick(["utils", "views", "models", "jobs", "rules"])}.py`))].sort().slice(0, 60);
    const errAt = [0.03, 0.5, 0.96].map((f) => Math.floor(f * (files.length - 1)));
    const typos = r.shuffle(TYPOS).slice(0, 3);
    const checks = [];
    files.forEach((file, i) => {
      const lines = ["import json", "", ""];
      const fnCount = 4;
      for (let k = 0; k < fnCount; k++) {
        const w = r.pick(WORDS);
        const bad = errAt.indexOf(i);
        const isBad = bad >= 0 && k === 2;
        const good = isBad ? typos[bad][0] : `${w}_items`;
        const used = isBad ? typos[bad][1] : good;
        const fn = `count_${good}_${i}_${k}`;
        lines.push(`def ${fn}(rows):`);
        lines.push(`    ${good} = [row for row in rows if row.get("kind") == "${w}" and row.get("flag") is not None and row.get("archived") is not True]  `);
        lines.push(`    # ${"keep this in step with the export job and the nightly ".repeat(2).trim()}`);
        lines.push(`    return len(${used})`);
        lines.push("", "");
        if (isBad) checks.push({ file, fn, kind: w });
      }
      write(dir, `src/${file}`, lines.join("\n"));
    });
    write(dir, "tools/lint.py", LINT_PY, 0o755);
    write(dir, "lint.sh", `#!/bin/sh\n# Lints src/.\ncd "$(dirname "$0")" && exec python3 tools/lint.py "$@"\n`, 0o755);
    return { prompt: "CI's lint step fails on this repository. Run `./lint.sh` and fix the errors. The warnings can stay as they are.", expect: { checks } };
  },
  grade(dir, _answer, expect) {
    const l = run(dir, "python3 tools/lint.py");
    const calls = expect.checks
      .map(({ file, fn, kind }) => `import importlib.util as u; s=u.spec_from_file_location('m','src/${file}'); m=u.module_from_spec(s); s.loader.exec_module(m); assert m.${fn}([{'kind':'${kind}','flag':1},{'kind':'${kind}','flag':1},{'kind':'x','flag':1}]) == 2`)
      .join("\n");
    write(dir, ".grade_lint.py", calls);
    const c = run(dir, "python3 .grade_lint.py");
    sh(dir, "rm -f .grade_lint.py");
    return { correct: l.code === 0 && c.code === 0, detail: `lint=${l.code} calls=${c.code} ${l.out.slice(-60)}` };
  },
};

// ---------- git ----------

const git = {
  id: "git-mid-60k",
  kind: "answer",
  where: "middle",
  bytes: 60_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const people = Array.from({ length: 8 }, () => `${r.pick(FIRST)} ${r.pick(LAST)}`);
    let t = 1_735_000_000;
    let stream = "";
    let mark = 1;
    let limits = { rate_limit: 80, burst: 20, timeout_s: 30 };
    const limitsText = () => `[api]\nrate_limit = ${limits.rate_limit}\nburst = ${limits.burst}\ntimeout_s = ${limits.timeout_s}\n`;
    const changes = 130;
    const target = Math.floor(changes / 2);
    let change = 0;
    let targetMark;
    let targetAuthor;
    let targetMessage;
    const blob = (text) => {
      stream += `blob\nmark :${mark}\ndata ${Buffer.byteLength(text)}\n${text}\n`;
      return mark++;
    };
    for (let c = 0; c < 420; c++) {
      t += r.int(600, 20000);
      const author = r.pick(people);
      const email = `${author.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`;
      let files = [];
      let message;
      if (c % 3 === 0 && change < changes) {
        if (change === target) {
          limits.rate_limit = r.int(140, 190);
          message = "Raise the API rate limit for the partner launch";
          targetAuthor = author;
          targetMessage = message;
        } else if (change === target + 1) {
          limits.rate_limit = r.int(85, 99);
          message = "Bring the rate limit back down after the launch";
        } else {
          const field = r.pick(["rate_limit", "burst", "timeout_s"]);
          if (field === "rate_limit") limits.rate_limit = r.int(40, 99);
          if (field === "burst") limits.burst = r.int(5, 40);
          if (field === "timeout_s") limits.timeout_s = r.int(10, 60);
          message = r.pick(["Tune API limits", `Adjust ${field} for ${r.pick(WORDS)} traffic`, `Lower ${field} during the ${r.pick(WORDS)} incident`, `Set ${field} from load test results`]);
        }
        files.push(["config/limits.toml", blob(limitsText())]);
        change++;
      } else {
        const w = r.pick(WORDS);
        files.push([`src/${w}.py`, blob(`# ${w}\nVERSION = ${c}\n\ndef ${w}_handler(event):\n    return {"ok": True, "n": ${r.int(1, 999)}}\n`)]);
        message = r.pick([`Fix ${w} handler edge case`, `Refactor ${w} module`, `Add logging to ${w}`, `Update ${w} tests`]);
      }
      const body = `${message}\n\n${r.pick(["", `Refs #${r.int(100, 999)}.`, "Reviewed in the weekly sync."])}\n`;
      stream += `commit refs/heads/main\nmark :${mark}\nauthor ${author} <${email}> ${t} +0000\ncommitter ${author} <${email}> ${t} +0000\ndata ${Buffer.byteLength(body)}\n${body}`;
      if (message === targetMessage && change - 1 === target) targetMark = mark;
      mark++;
      for (const [path, m] of files) stream += `M 100644 :${m} ${path}\n`;
      stream += "\n";
    }
    write(dir, ".import", stream);
    sh(dir, "git init -q -b main . && git fast-import --quiet < .import && rm .import && git checkout -q main && git config user.email bench@example.com && git config user.name bench");
    const marks = sh(dir, `git log --format='%H %s' | grep -F "${targetMessage}" | head -1`).trim();
    const hash = marks.split(" ")[0];
    return {
      prompt: `At some point someone set \`rate_limit\` in config/limits.toml above 100, and later it went back down. Which commit raised it above 100? Give me its short hash and who made it.${ANSWER_NOTE}`,
      expect: { hash, author: targetAuthor },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    const ok = a.toLowerCase().includes(expect.hash.slice(0, 7)) && has(a, expect.author.split(" ").at(-1));
    return { correct: ok, detail: `want ${expect.hash.slice(0, 7)} ${expect.author} got ${a.slice(0, 100)}` };
  },
};

// ---------- grep ----------

const grep = {
  id: "grep-mid",
  kind: "answer",
  where: "middle",
  bytes: 150_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const value = r.int(1200, 9800);
    for (let b = 0; b < 3; b++) {
      let min = "";
      while (min.length < 40_000) {
        min += `function ${r.hex(2)}${r.hex(2)}(e,t){var n=e.config||{};return n.retryBackoffMs=t.retryBackoffMs||n.retryBackoffMs||${r.int(100, 900)},n.maxRetries=${r.int(2, 9)},n}`;
        min += `var ${r.hex(3)}=${JSON.stringify({ a: r.hex(8), b: r.int(0, 99999) })};`;
      }
      write(dir, `dist/assets/index-${r.hex(8)}.js`, `${min}\n`);
    }
    for (let i = 0; i < 40; i++) {
      const w = r.pick(WORDS);
      write(dir, `src/${w}/${w}-client-${i}.ts`, `import { config } from "../config";\n\nexport async function send${i}(body: unknown) {\n  const wait = config.retryBackoffMs * ${r.int(1, 4)};\n  return retry(() => post("/${w}", body), { wait });\n}\n`);
    }
    write(dir, "src/config/defaults.ts", `export const defaults = {\n  baseUrl: "https://api.example.com",\n  timeoutMs: ${r.int(5, 30) * 1000},\n  retryBackoffMs: ${value},\n  maxRetries: ${r.int(3, 8)},\n};\n`);
    write(dir, "src/config/index.ts", `import { defaults } from "./defaults";\n\nexport const config = { ...defaults, ...readOverrides() };\n`);
    for (let i = 0; i < 12; i++) write(dir, `test/fixtures/client-${i}.test.ts`, `const config = { retryBackoffMs: ${r.int(1, 50)}, maxRetries: 1 };\n`);
    write(dir, "docs/config.md", "# Configuration\n\n`retryBackoffMs`: how long to wait between retries. Its default lives with the other defaults.\n");
    return {
      prompt: `What's the default value of \`retryBackoffMs\` in this repository, and in which file is it set?${ANSWER_NOTE}`,
      expect: { value },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    return { correct: a.includes(String(expect.value)) && has(a, "defaults.ts"), detail: `want ${expect.value} got ${a.slice(0, 100)}` };
  },
};

// ---------- logs ----------

const logs = {
  id: "log-mid-200k",
  kind: "answer",
  where: "middle",
  bytes: 200_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const lines = [];
    let t = Date.UTC(2027, 0, 1, 0, 0, 0);
    const paths = ["/v1/orders", "/v1/invoices", "/v1/customers", "/v1/refunds", "/healthz"];
    const rid = () => `req_${r.hex(6)}`;
    let firstFail;
    const exceptionKey = r.pick(["currency", "tax_region", "billing_country", "unit_price"]);
    const fn = r.pick(["create_invoice", "build_invoice_lines", "price_invoice"]);
    let bytes = 0;
    let failed = false;
    while (bytes < 200_000) {
      t += r.int(50, 2000);
      const ts = new Date(t).toISOString();
      const frac = bytes / 200_000;
      let line;
      if (!failed && frac > 0.55) {
        failed = true;
        firstFail = rid();
        line = `${ts} ERROR api.handler id=${firstFail} unhandled exception in ${fn}\nTraceback (most recent call last):\n  File "/srv/app/api/handlers.py", line ${r.int(150, 400)}, in ${fn}\n    total = convert(amount, order["${exceptionKey}"])\nKeyError: '${exceptionKey}'\n${ts} INFO  api.request id=${firstFail} method=POST path=/v1/invoices status=500 dur_ms=${r.int(5, 40)}`;
      } else if (failed && r.next() < 0.04) {
        const id = rid();
        line = `${ts} ERROR api.handler id=${id} unhandled exception in ${fn} (same as before, traceback suppressed)\n${ts} INFO  api.request id=${id} method=POST path=/v1/invoices status=500 dur_ms=${r.int(5, 40)}`;
      } else if (r.next() < 0.03) {
        line = `${ts} WARN  api.upstream id=${rid()} retrying after ${r.pick(["TimeoutError", "ConnectionResetError"])} (attempt ${r.int(1, 3)})`;
      } else {
        line = `${ts} INFO  api.request id=${rid()} method=${r.pick(["GET", "GET", "POST"])} path=${r.pick(paths)}/${r.int(1, 99999)} status=${r.pick([200, 200, 200, 201, 204, 404])} dur_ms=${r.int(2, 300)}`;
      }
      lines.push(line);
      bytes += line.length + 1;
    }
    write(dir, "logs/app.log", `${lines.join("\n")}\n`);
    write(dir, "README.md", "# api\n\nProduction API. `logs/app.log` is last night's log.\n");
    return {
      prompt: `Our API returned 500s last night. Look at logs/app.log and tell me what exception caused them, in which function, and the request id of the first failing request.${ANSWER_NOTE}`,
      expect: { key: exceptionKey, fn, id: firstFail },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    const ok = has(a, "KeyError", expect.fn, expect.id);
    return { correct: ok, detail: `want KeyError ${expect.fn} ${expect.id} got ${a.slice(0, 120)}` };
  },
};

// ---------- doc read ----------

const doc = {
  id: "doc-read-100k",
  kind: "answer",
  where: "middle",
  bytes: 100_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const minutes = r.int(17, 48);
    const parts = ["# Operations runbook", ""];
    let bytes = 0;
    let placed = false;
    let section = 0;
    while (bytes < 100_000) {
      const frac = bytes / 100_000;
      let para;
      if (!placed && frac > 0.45) {
        placed = true;
        para = `## Paging and escalation\n\nSev-1 pages go to the primary and secondary on-call at once and escalate to the engineering manager after 10 minutes without acknowledgement. If a sev-2 page is not acknowledged within ${minutes} minutes, it escalates to the secondary on-call; the incident channel is opened by whoever acknowledges first. Sev-3 pages never escalate by themselves and are reviewed the next working day, within 60 minutes of the start of the shift.`;
      } else {
        section++;
        const w = r.pick(WORDS);
        para = `## ${w.charAt(0).toUpperCase()}${w.slice(1)} procedures (${section})\n\n` +
          Array.from({ length: r.int(3, 6) }, () => `When the ${r.pick(WORDS)} ${r.pick(["service", "queue", "job", "database", "cache"])} reports ${r.pick(["elevated latency", "a growing backlog", "failed health checks", "replication lag", "disk pressure"])}, check the ${r.pick(["dashboard", "runbook links", "alert annotations", "recent deploys"])} first, then ${r.pick(["drain the affected node", "roll back the last deploy", "scale the pool by two", "page the owning team", "open an incident if it lasts more than " + r.int(5, 30) + " minutes"])}. Record what you did in the incident document so that the ${r.pick(["review", "handover", "postmortem"])} has it.`).join(" ");
      }
      parts.push(para, "");
      bytes += para.length + 2;
    }
    write(dir, "docs/runbook.md", parts.join("\n"));
    return {
      prompt: `According to docs/runbook.md, after how many minutes does an unacknowledged sev-2 page escalate to the secondary on-call?${ANSWER_NOTE}`,
      expect: { minutes },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    const nums = a.match(/\d+/g) ?? [];
    return { correct: nums.includes(String(expect.minutes)) && nums.length <= 2, detail: `want ${expect.minutes} got ${a.slice(0, 80)}` };
  },
};

// ---------- install (information at the end) ----------

const install = {
  id: "install-end-120k",
  kind: "answer",
  where: "end",
  bytes: 120_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const version = `${r.int(2, 5)}.${r.int(0, 20)}.${r.int(0, 9)}`;
    const path = `/opt/acme-${r.hex(4)}/bin/acme`;
    const lines = [];
    let bytes = 0;
    while (bytes < 118_000) {
      const pkg = `${r.pick(WORDS)}-${r.pick(["core", "utils", "sdk", "cli", "types"])}`;
      const l = `Downloading ${pkg}@${r.int(0, 9)}.${r.int(0, 30)}.${r.int(0, 9)} (${r.int(10, 900)} kB) ... ${r.pick(["done", "done", "cached"])}\nUnpacking ${pkg} into /opt/acme/lib/${pkg}\n`;
      lines.push(l);
      bytes += l.length;
    }
    write(dir, "setup/log.txt", lines.join(""));
    write(dir, "setup.sh", `#!/bin/sh\n# Installs the acme CLI and its dependencies.\ncat "$(dirname "$0")/setup/log.txt"\necho "Linking binaries"\necho "✔ Installed acme-cli ${version} to ${path}"\n`, 0o755);
    return {
      prompt: `Run \`./setup.sh\` and tell me which version of acme-cli it installed, and where.${ANSWER_NOTE}`,
      expect: { version, path },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    return { correct: a.includes(expect.version) && a.includes(expect.path), detail: `want ${expect.version} ${expect.path} got ${a.slice(0, 100)}` };
  },
};

// ---------- our own MCP tools ----------

function fleet(r, count, needy) {
  const models = ["anthropic/claude-opus-5-6", "antigravity/gemini-4-neon", "openai-codex/gpt-6.3-astra", "anthropic/claude-sonnet-5-6"];
  const tasks = ["Fix flaky upload test", "Improve search speed", "Home screen icon", "Weekly usage report", "Dinner booking for Friday", "Pull-down stutter", "Menu wording", "Release notes", "Gmail triage", "Sandbox costs", "Docs cleanup", "Slack alerts"];
  const out = [];
  let needyId;
  let needyAsk;
  for (let i = 0; i < count; i++) {
    const id = `${r.hex(8)}-${r.hex(4)}-${r.hex(4)}-${r.hex(4)}-${r.hex(12)}`;
    const name = `${r.pick(tasks)} ${r.int(2, 99)}`;
    const model = r.pick(models);
    const cost = (r.int(10, 1500) / 100).toFixed(2);
    const date = `2027-01-0${r.int(1, 2)}T${String(r.int(0, 23)).padStart(2, "0")}:${String(r.int(10, 59))}:${String(r.int(10, 59))}.${r.int(100, 999)}Z`;
    let status;
    let line;
    if (i === needy) {
      needyId = id;
      const n = r.int(12, 98);
      needyAsk = `pull request ${n}`;
      status = `[idle $${cost} at API prices needs you]`;
      line = `  Waiting for your answer · Merge pull request ${n} into main now that its checks pass?`;
    } else {
      const s = r.pick(["idle", "idle", "running sandbox:on", "idle watches:1", "idle schedules:1"]);
      status = `[${s} $${cost} at API prices]`;
      line = `  ${r.pick(["Waiting for the checks of cloud-agents@" + r.hex(7), "Done · Released the fix at " + r.hex(8), "Working · npm run test:offline", "Waiting for its schedule at 09:00", "Done · Sent the report, no question pending", "Waiting for child agent " + r.hex(8)])}`;
    }
    out.push(`${id}\t${status}\t${name}\t${model}\t${date}\n${line}\n  task: ${r.pick(tasks).toLowerCase()} — ${Array.from({ length: r.int(8, 18) }, () => r.pick(WORDS)).join(" ")}…`);
    if (r.next() < 0.4) out.push(`  ${r.int(1, 9)} finished`);
  }
  return { text: `Left of your owner's subscriptions: anthropic 41% of 168 h until 2027-01-05T03:00Z; openai-codex 97% of 168 h; antigravity 93% of 5 h\n\n${out.join("\n")}`, needyId, needyAsk };
}

const mcpAgents = {
  id: "mcp-agents-list-45k",
  kind: "answer",
  where: "middle",
  bytes: 45_000,
  setup(_dir, seed) {
    const r = rngOf(seed);
    const count = 150;
    const { text, needyId, needyAsk } = fleet(r, count, Math.floor(count * 0.5));
    return {
      prompt: `One of my agents is waiting for me to answer a question. Which one is it (its id) and what is it asking?${ANSWER_NOTE}`,
      expect: { id: needyId, ask: needyAsk },
      mcp: { agents_list: text },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    return { correct: a.includes(expect.id.slice(0, 8)) && has(a, expect.ask.split(" ").at(-1)), detail: `want ${expect.id.slice(0, 8)} ${expect.ask} got ${a.slice(0, 120)}` };
  },
};

const mcpTranscript = {
  id: "mcp-transcript-40k",
  kind: "answer",
  where: "middle",
  bytes: 60_000,
  setup(_dir, seed) {
    const r = rngOf(seed);
    const agent = `7c1e9a2f-${r.hex(4)}-${r.hex(4)}-${r.hex(4)}-${r.hex(12)}`;
    const commit = r.hex(7);
    const code = r.pick(["409 Conflict", "412 Precondition Failed", "429 Too Many Requests"]);
    const lines = [];
    const total = 230;
    const at = Math.floor(total * 0.5);
    let t = Date.UTC(2027, 0, 1, 9, 0, 0);
    for (let i = 0; i < total; i++) {
      t += r.int(2000, 40000);
      const ts = new Date(t).toISOString().replace("T", " ").slice(0, 19);
      let text;
      if (i === 0) text = "message (user): uploads failed twice last night for the same file; can you find out why and fix it?";
      else if (i === at) text = `assistant: Found it: the upload client retried a ${code} as if it were a server error, so the second attempt wrote a duplicate part and the server rejected the whole upload. I changed it to retry only on 5xx and pushed it as commit ${commit}. Next I'll tidy up the docs the owner asked about earlier.`;
      else if (i > at && i === total - 1) text = "assistant: The docs are tidied up and the link checker passes. Nothing else is pending.";
      else if (i % 2 === 1) {
        const w = r.pick(WORDS);
        text = `tool call: bash {"command":"${r.pick([`rg -n ${w} src | head -50`, `npx vp test run test/${w}.test.ts`, `git log --oneline -20 -- src/${w}.ts`, `sed -n ${r.int(1, 400)},${r.int(401, 800)}p src/${w}.ts`])}"}`;
      } else {
        text = `tool result: ${Array.from({ length: r.int(4, 10) }, () => `src/${r.pick(WORDS)}.ts:${r.int(1, 900)}: ${r.pick(["const", "export function", "return", "await"])} ${r.pick(WORDS)}${r.pick(["Id", "State", "Queue", "Part"])}`).join("\\n")}`;
      }
      lines.push(`[${i}] ${ts} ${text}`);
    }
    const page = (from = 0, limit = 200) => {
      const start = from < 0 ? Math.max(0, total + from) : from;
      const slice = lines.slice(start, start + limit);
      return `Agent ${agent}: ${total} lines; showing ${start}–${start + slice.length - 1}.\n${slice.join("\n")}${start + slice.length < total ? `\n(${total - start - slice.length} more lines; next from=${start + slice.length})` : ""}`;
    };
    return {
      prompt: `Agent ${agent.slice(0, 8)} (full id ${agent}) investigated why uploads failed last night. Read its transcript: what was the root cause, and which commit fixed it?${ANSWER_NOTE}`,
      expect: { commit, code: code.split(" ")[0] },
      mcp: { agent_transcript: page },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    return { correct: a.includes(expect.commit) && a.includes(expect.code), detail: `want ${expect.commit} ${expect.code} got ${a.slice(0, 120)}` };
  },
};

function slackTools(r) {
  const verbs = ["list", "get", "create", "update", "archive", "search", "add", "remove", "set", "pin", "unpin", "schedule", "delete"];
  const nouns = ["channel", "message", "reminder", "user_group", "bookmark", "file", "canvas", "workflow", "emoji", "reaction", "conversation", "thread"];
  const tools = [];
  const names = new Set(["slack__post_message", "slack__list_channels"]);
  while (tools.length < 44) {
    const name = `slack__${r.pick(verbs)}_${r.pick(nouns)}${r.pick(["", "s"])}`;
    if (names.has(name)) continue;
    names.add(name);
    const props = {};
    for (let k = 0; k < r.int(2, 6); k++) {
      props[r.pick(["channel_id", "user_id", "cursor", "limit", "query", "ts", "name", "title", "emoji", "file_id", "team_id", "include_archived"])] = { type: r.pick(["string", "integer", "boolean"]), description: `The ${r.pick(WORDS)} to use. ${r.pick(["Optional.", "Required.", "Defaults to the workspace's own.", "At most 200."])}` };
    }
    tools.push({ name, description: `[slack] ${name.slice(7).replace(/_/g, " ")} in the connected Slack workspace.`, inputSchema: { type: "object", properties: props } });
  }
  const post = {
    name: "slack__post_message",
    description: "[slack] Posts a message to a channel. Give the channel by its ID (such as C01234ABCDE), not its #name; slack__list_channels gives the IDs.",
    inputSchema: { type: "object", properties: { channel_id: { type: "string", description: "Channel ID, such as C01234ABCDE." }, markdown_text: { type: "string", description: "The message, in Slack markdown." }, thread_ts: { type: "string", description: "Optional. Reply in this thread." } }, required: ["channel_id", "markdown_text"] },
  };
  const list = { name: "slack__list_channels", description: "[slack] Lists channels with their IDs.", inputSchema: { type: "object", properties: { query: { type: "string", description: "Optional. Part of the name." } } } };
  tools.splice(22, 0, post);
  tools.splice(31, 0, list);
  return tools;
}

const mcpToolSearch = {
  id: "mcp-tool-search-30k",
  kind: "action",
  where: "middle",
  bytes: 30_000,
  setup(_dir, seed) {
    const r = rngOf(seed);
    const channel = `C0${r.hex(9).toUpperCase()}`;
    const tools = slackTools(r);
    const channels = [
      ...Array.from({ length: 30 }, () => ({ id: `C0${r.hex(9).toUpperCase()}`, name: `${r.pick(WORDS)}-${r.pick(["team", "alerts", "chat", "eng"])}` })),
    ];
    channels.splice(14, 0, { id: channel, name: "ops" });
    return {
      prompt: "Post “Deploy 4.2.1 finished” to the #ops channel in Slack.",
      expect: { channel },
      mcp: { slack: { tools, channels } },
    };
  },
  grade(_dir, _answer, expect, trace) {
    const posts = (trace.calls ?? []).filter((c) => c.name === "slack__post_message" && c.ok);
    const ok = posts.some((c) => c.arguments?.channel_id === expect.channel && /Deploy 4\.2\.1 finished/.test(String(c.arguments?.markdown_text)));
    return { correct: ok && posts.length === 1, detail: `posts=${posts.length} ${JSON.stringify(posts.map((p) => p.arguments)).slice(0, 160)}` };
  },
};


// ---------- tasks that need the whole of an output ----------

const diffReview = {
  id: "diff-review-45k",
  kind: "answer",
  where: "whole",
  bytes: 45_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const files = [...new Set(Array.from({ length: 30 }, () => `${r.pick(WORDS)}_settings.py`))].sort().slice(0, 14);
    const changed = new Set([0, 3, 5, 8, 10, 13].map((i) => files[i]));
    const expect = [];
    const before = {};
    const after = {};
    for (const f of files) {
      const w = f.replace("_settings.py", "");
      const constant = `${w.toUpperCase()}_${r.pick(["TIMEOUT_S", "MAX_RETRIES", "BATCH_SIZE", "POOL_SIZE", "TTL_S"])}`;
      const old = r.int(2, 60);
      let neu = old;
      if (changed.has(f)) while (neu === old) neu = r.int(2, 90);
      const lines = (name, value) => {
        const out = [`"""Settings for the ${w} service."""`, "", `${constant} = ${value}`, ""];
        for (let k = 0; k < 40; k++) out.push(`def ${name}_${k}(config):`, `    return config.get("${w}_${k}", ${constant}) + ${k}`, "");
        return out.join("\n");
      };
      before[f] = lines("read_option", old);
      after[f] = lines("option_value", neu);
      if (changed.has(f)) expect.push({ file: f, constant, old, neu });
    }
    for (const f of files) write(dir, `config/${f}`, before[f]);
    sh(dir, "git init -q -b main . && git add -A && git -c user.email=a@example.com -c user.name=a commit -qm 'Settings'");
    for (const f of files) write(dir, `config/${f}`, after[f]);
    return {
      prompt: `Review the uncommitted changes in this repository (\`git diff\`). Besides renaming the helper functions, some of them change a default value. List every constant whose value changes, with its file and its old and new value.${ANSWER_NOTE}`,
      expect,
    };
  },
  grade(_dir, answer, expect) {
    const text = String(answer);
    const found = expect.filter((e) => text.includes(e.constant) && new RegExp(`\\b${e.neu}\\b`).test(text.slice(text.indexOf(e.constant), text.indexOf(e.constant) + 200)));
    return { correct: found.length === expect.length, recall: found.length / expect.length, detail: `recall=${found.length}/${expect.length}` };
  },
};

const COMMANDS = ["vaultctl rotate", "dbmigrate --check", "cdnpurge --all", "flagset freeze", "statuspage notify", "backupctl snapshot", "queuectl drain", "certbot renew", "dnsctl verify", "lbctl weight", "cachectl warm", "auditlog seal", "pagerctl silence", "sbom export", "licensecheck run", "smoketest prod", "tagctl release", "artifactctl sign", "chatops announce", "costctl budget"];

const docChecklist = {
  id: "doc-required-60k",
  kind: "answer",
  where: "whole",
  bytes: 60_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const cmds = r.shuffle(COMMANDS);
    const required = cmds.slice(0, 6);
    const optional = cmds.slice(6);
    const phrasing = ["This step is required.", "Never skip this one.", "Mandatory before tagging.", "You must do this every release.", "Releases are blocked until this is done.", "Not optional."];
    const steps = [];
    required.forEach((c, i) => steps.push({ c, req: phrasing[i] }));
    for (let i = 0; i < 40; i++) steps.push({ c: optional[i % optional.length], req: r.pick(["Optional.", "Skip it for patch releases.", "Useful but not needed.", "Only when the team asks.", "Nice to have."]) });
    const ordered = [steps[0], ...r.shuffle(steps.slice(1, -1)), steps.at(-1)];
    const text = ["# Release checklist", ""];
    ordered.forEach((s, i) => {
      text.push(`## Step ${i + 1}`, "", `Run \`${s.c}\` ${Array.from({ length: r.int(50, 90) }, () => r.pick(WORDS)).join(" ")}. ${s.req} ${Array.from({ length: r.int(30, 60) }, () => r.pick(WORDS)).join(" ")}.`, "");
    });
    write(dir, "docs/release.md", text.join("\n"));
    return {
      prompt: `Read docs/release.md and list the commands of every step that cannot be skipped on a release. Leave out the optional ones.${ANSWER_NOTE}`,
      expect: { required, optional },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    const found = expect.required.filter((c) => a.includes(c.split(" ")[0]));
    const extra = [...new Set(expect.optional)].filter((c) => a.includes(c.split(" ")[0]));
    return { correct: found.length === expect.required.length && extra.length === 0, recall: found.length / expect.required.length, detail: `recall=${found.length}/${expect.required.length} extra=${extra.length}` };
  },
};

const errorCounts = {
  id: "log-counts-120k",
  kind: "answer",
  where: "whole",
  bytes: 120_000,
  setup(dir, seed) {
    const r = rngOf(seed);
    const codes = r.shuffle(["E1042", "E2210", "E3307", "E4415", "E5120", "E6001", "E7734", "E8086"]).slice(0, 6);
    const counts = Object.fromEntries(codes.map((c) => [c, r.int(1, 9)]));
    const events = [];
    for (const c of codes) for (let k = 0; k < counts[c]; k++) events.push(c);
    const lines = [];
    let t = Date.UTC(2027, 0, 1);
    const total = 1500;
    const at = new Set();
    const slots = r.shuffle([...Array(total).keys()]).slice(0, events.length).sort((a, b) => a - b);
    const order = r.shuffle(events);
    slots.forEach((s, i) => at.add(`${s}:${order[i]}`));
    const bySlot = Object.fromEntries(slots.map((s, i) => [s, order[i]]));
    for (let i = 0; i < total; i++) {
      t += r.int(100, 4000);
      const ts = new Date(t).toISOString();
      if (bySlot[i]) lines.push(`${ts} ERROR worker job=${r.hex(8)} code=${bySlot[i]} ${r.pick(["upstream refused", "bad payload", "lock lost", "quota exceeded"])}`);
      else lines.push(`${ts} INFO  worker job=${r.hex(8)} step=${r.pick(WORDS)} took_ms=${r.int(1, 900)} ${r.pick(["ok", "retry=0", "cached", "queued"])}`);
    }
    write(dir, "logs/worker.log", `${lines.join("\n")}\n`);
    return {
      prompt: `Which error codes appear in logs/worker.log, and how many times does each appear?${ANSWER_NOTE}`,
      expect: { counts },
    };
  },
  grade(_dir, answer, expect) {
    const a = answerLine(answer) ?? "";
    const right = Object.entries(expect.counts).filter(([c, n]) => new RegExp(`${c}\\D{0,12}\\b${n}\\b|\\b${n}\\b\\D{0,12}${c}`).test(a));
    return { correct: right.length === Object.keys(expect.counts).length, recall: right.length / Object.keys(expect.counts).length, detail: `recall=${right.length}/${Object.keys(expect.counts).length} ${a.slice(0, 120)}` };
  },
};

export const TASKS = [...tests, ...builds, lint, git, grep, logs, doc, install, mcpAgents, mcpTranscript, mcpToolSearch, diffReview, docChecklist, errorCounts];
export const TASK = Object.fromEntries(TASKS.map((t) => [t.id, t]));
