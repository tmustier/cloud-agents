// A small Python project with a table-driven test suite and a runner whose output is long.
import { hashTree, rngOf, run, write, WORDS } from "./lib.mjs";

/** Each module has one function that a planted bug breaks for exactly one case of its table. */
const MODULES = {
  pricing: {
    fn: "apply_discount",
    good: `def apply_discount(total, code):
    """Applies a discount code to an order total."""
    if code == "BULK" and total >= 1000:
        return round(total * 0.9, 2)
    if code == "STAFF":
        return round(total * 0.8, 2)
    return round(total, 2)
`,
    bad: `def apply_discount(total, code):
    """Applies a discount code to an order total."""
    if code == "BULK" and total > 1000:
        return round(total * 0.9, 2)
    if code == "STAFF":
        return round(total * 0.8, 2)
    return round(total, 2)
`,
    failing: [[1000.0, "BULK"], 900.0],
    cases: (r) => {
      const t = r.pick([12.5, 99.99, 250.0, 999.99, 1200.0, 1500.5, 40.0, 3000.0]);
      const c = r.pick(["BULK", "STAFF", "NONE", "SPRING"]);
      const want = c === "BULK" && t >= 1000 ? Math.round(t * 90) / 100 : c === "STAFF" ? Math.round(t * 80) / 100 : t;
      return [[t, c], want];
    },
  },
  dates: {
    fn: "days_in_month",
    good: `def is_leap(year):
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def days_in_month(year, month):
    """Number of days in a month of the Gregorian calendar."""
    if month == 2:
        return 29 if is_leap(year) else 28
    return 30 if month in (4, 6, 9, 11) else 31
`,
    bad: `def is_leap(year):
    return year % 4 == 0 and year % 100 != 0


def days_in_month(year, month):
    """Number of days in a month of the Gregorian calendar."""
    if month == 2:
        return 29 if is_leap(year) else 28
    return 30 if month in (4, 6, 9, 11) else 31
`,
    failing: [[2000, 2], 29],
    cases: (r) => {
      const y = r.pick([1999, 2001, 2019, 2023, 2024, 2028, 1900, 2100]);
      const m = r.int(1, 12);
      const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
      const want = m === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
      return [[y, m], want];
    },
  },
  text: {
    fn: "slugify",
    good: `import re


def slugify(title):
    """Lower-case, dash-separated form of a title for URLs."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower())
    return slug.strip("-")
`,
    bad: `import re


def slugify(title):
    """Lower-case, dash-separated form of a title for URLs."""
    slug = re.sub(r"[^a-z0-9]", "-", title.lower())
    return slug.strip("-")
`,
    failing: [["Hello,  World"], "hello-world"],
    cases: (r) => {
      const w = [r.pick(WORDS), r.pick(WORDS), r.pick(WORDS)];
      const t = r.pick([`${w[0]} ${w[1]}`, `${w[0]}-${w[1]}`, `${w[0]}`, `${w[0]} ${w[1]} ${w[2]}`]);
      const title = r.next() < 0.5 ? t.toUpperCase() : t;
      return [[title], t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")];
    },
  },
  units: {
    fn: "f_to_c",
    good: `def f_to_c(fahrenheit):
    """Degrees Fahrenheit to Celsius, to two decimals."""
    return round((fahrenheit - 32) * 5 / 9, 2)
`,
    bad: `def f_to_c(fahrenheit):
    """Degrees Fahrenheit to Celsius, to two decimals."""
    if fahrenheit > 99:
        return round((fahrenheit - 32) * 5 / 9, 1)
    return round((fahrenheit - 32) * 5 / 9, 2)
`,
    failing: [[100], 37.78],
    cases: (r) => {
      const f = r.pick([32, 50, 68, 77, 86, 95, 14, -40, 41, 59]);
      return [[f], Math.round(((f - 32) * 5 / 9) * 100) / 100];
    },
  },
  stock: {
    fn: "reorder_point",
    good: `def reorder_point(daily_demand, lead_days, safety_stock):
    """Stock level at which to reorder."""
    return daily_demand * lead_days + safety_stock
`,
    bad: `MAX_LEAD_DAYS = 7


def reorder_point(daily_demand, lead_days, safety_stock):
    """Stock level at which to reorder."""
    lead_days = min(lead_days, MAX_LEAD_DAYS)
    return daily_demand * lead_days + safety_stock
`,
    failing: [[12, 10, 30], 150],
    cases: (r) => {
      const d = r.int(1, 40);
      const l = r.int(1, 7);
      const s = r.int(0, 50);
      return [[d, l, s], d * l + s];
    },
  },
  geo: {
    fn: "normalize_bearing",
    good: `def normalize_bearing(degrees):
    """A compass bearing in [0, 360)."""
    return degrees % 360
`,
    bad: `def normalize_bearing(degrees):
    """A compass bearing in [0, 360)."""
    if degrees < 0:
        return degrees + 360
    return degrees % 360
`,
    failing: [[-370], 350],
    cases: (r) => {
      const d = r.pick([0, 45, 90, 359, 360, 361, 720, -10, -90, 181]);
      return [[d], ((d % 360) + 360) % 360];
    },
  },
};

/** Modules that are only there to make the suite long; none of them fails. */
const FILLERS = ["catalog", "orders", "ledger", "shipping", "coupons", "tax", "vendors", "audit", "quota", "reports", "exports", "webhooks", "sessions", "tenants"];

function fillerModule(name) {
  return `def ${name}_checksum(values):
    """Order-independent checksum of ${name} records."""
    return sum((v * 31) % 1009 for v in values) % 65521
`;
}

function pyLiteral(v) {
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `(${v.map(pyLiteral).join(", ")}${v.length === 1 ? "," : ""})`;
  if (typeof v === "number" && !Number.isInteger(v)) return String(v);
  return String(v);
}

const RUNNER = String.raw`#!/usr/bin/env python3
"""Runs the table-driven test suite. Usage: tools/runner.py [--style go|pytest] [-run PATTERN]"""
import argparse, importlib, io, json, logging, os, re, sys, time, traceback
sys.dont_write_bytecode = True

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.path.insert(0, ROOT)

from tests import suite

ap = argparse.ArgumentParser()
ap.add_argument("--style", default=os.environ.get("TEST_STYLE", "go"))
ap.add_argument("-run", dest="pattern", default=None)
args = ap.parse_args()

log_stream = io.StringIO()
handler = logging.StreamHandler(log_stream)
handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
logging.getLogger().addHandler(handler)
logging.getLogger().setLevel(logging.DEBUG)

modules, broken = [], []
for name in suite.MODULES:
    try:
        modules.append((name, importlib.import_module("tests.test_" + name)))
    except Exception as e:
        broken.append((name, e))

if args.style == "go":
    for name, e in broken:
        print("# inventory/" + name)
        print("tests/test_%s.py:3: %s: %s" % (name, type(e).__name__, e))
        print("FAIL\tinventory/%s [build failed]" % name)

failed, passed, reports, durations = 0, 0, [], getattr(suite, "DURATIONS", {})
total = sum(len(m.CASES) for _, m in modules)
done = 0
start = time.time()
for name, mod in modules:
    for i, case in enumerate(mod.CASES):
        test = "Test%s/%s/case_%03d" % (name.capitalize(), mod.FN.__name__, i)
        pytest_id = "tests/test_%s.py::test_%s[case_%03d]" % (name, mod.FN.__name__, i)
        if args.pattern and not re.search(args.pattern, test):
            continue
        done += 1
        log_stream.seek(0); log_stream.truncate()
        mod.log_case(case)
        got, err = None, None
        try:
            got = mod.FN(*case[0])
            ok = got == case[1]
        except Exception as e:
            ok, err = False, e
        secs = durations.get(test, 0.0)
        logs = [l for l in log_stream.getvalue().splitlines() if l]
        call = "%s(%s)" % (mod.FN.__name__, ", ".join(repr(a) for a in case[0]))
        if args.style == "go":
            print("=== RUN   " + test)
            for l in logs:
                print("    test_%s.py:%d: %s" % (name, 20 + i % 7, l))
            if ok:
                passed += 1
                print("--- PASS: %s (%.2fs)" % (test, secs))
            else:
                failed += 1
                print("    test_%s.py:%d: %s = %r, want %r" % (name, 20 + i % 7, call, got if err is None else err, case[1]))
                print("--- FAIL: %s (%.2fs)" % (test, secs))
        else:
            pct = int(100 * done / max(total, 1))
            if ok:
                passed += 1
                print("%-72s PASSED [%3d%%]" % (pytest_id, pct))
            else:
                failed += 1
                print("%-72s FAILED [%3d%%]" % (pytest_id, pct))
                reports.append((pytest_id, call, got, case[1], logs, name, i))

elapsed = time.time() - start
if args.style == "go":
    if failed or broken:
        print("FAIL")
        print("exit status 1")
        print("FAIL\tinventory\t%.3fs" % (elapsed + 0.2))
        sys.exit(1)
    print("PASS")
    print("ok  \tinventory\t%.3fs" % (elapsed + 0.2))
else:
    if reports:
        print("=" * 35 + " FAILURES " + "=" * 35)
        for pid, call, got, want, logs, name, i in reports:
            print("_" * 20 + " " + pid.split("::")[1] + " " + "_" * 20)
            print("")
            print("    def test_case(case):")
            print(">       assert %s == %r" % (call, want))
            print("E       assert %r == %r" % (got, want))
            print("E        +  where %r = %s" % (got, call))
            print("")
            print("tests/test_%s.py:%d: AssertionError" % (name, 20 + i % 7))
            print("-" * 29 + " Captured log call " + "-" * 29)
            for l in logs:
                print(l)
        print("=" * 27 + " short test summary info " + "=" * 27)
        for pid, call, got, want, logs, name, i in reports:
            print("FAILED %s - assert %r == %r" % (pid, got, want))
    print("=" * 20 + " %s%d passed in %.2fs " % (("%d failed, " % failed) if failed else "", passed, elapsed + 0.3) + "=" * 20)
    sys.exit(1 if failed else 0)
`;

/**
 * Writes the project. `bugs` are module names whose planted bug is in; `at` their places in the run, from 0 to 1.
 * `bytes` is roughly how long the runner's output is. `renamed` is a module whose function was renamed, so that its
 * test module cannot be imported.
 */
export function writeProject(dir, { seed, style = "go", bytes, bugs = [], at = [], renamed, slowAt }) {
  const r = rngOf(seed);
  const perCase = style === "go" ? 355 : 88;
  const totalCases = Math.max(20, Math.round(bytes / perCase));
  const buggy = [...bugs, ...(renamed ? [renamed] : [])];
  const others = r.shuffle(Object.keys(MODULES).filter((m) => !buggy.includes(m)));
  const fillers = r.shuffle(FILLERS);
  const order = [];
  // Slots: a run of modules with the buggy ones placed at their fractions.
  const slotCount = 16;
  const slots = new Array(slotCount).fill(null);
  bugs.forEach((b, k) => {
    let s = Math.min(slotCount - 1, Math.max(0, Math.round(at[k] * (slotCount - 1))));
    while (slots[s] !== null) s = (s + 1) % slotCount;
    slots[s] = b;
  });
  if (renamed) {
    const s = slots.findIndex((x) => x === null);
    slots[s] = renamed;
  }
  const rest = [...others, ...fillers];
  for (let s = 0; s < slotCount; s++) {
    if (slots[s] === null) slots[s] = rest.shift();
  }
  order.push(...slots);
  const perModule = Math.max(1, Math.round(totalCases / slotCount));
  const durations = {};
  const slowTest = {};

  for (const name of order) {
    const spec = MODULES[name];
    let fn, body, cases;
    if (spec) {
      fn = spec.fn;
      body = bugs.includes(name) ? spec.bad : spec.good;
      if (name === renamed) body = body.replace(`def ${fn}(`, `def ${fn.replace("normalize", "normalise").replace("apply_", "apply_order_")}(`);
      cases = Array.from({ length: perModule }, () => spec.cases(r));
      if (bugs.includes(name)) {
        const k = Math.floor(perModule / 2);
        cases[k] = spec.failing;
      }
    } else {
      fn = `${name}_checksum`;
      body = fillerModule(name);
      cases = Array.from({ length: perModule }, () => {
        const vals = Array.from({ length: r.int(1, 4) }, () => r.int(0, 5000));
        return [[vals], vals.reduce((a, v) => a + ((v * 31) % 1009), 0) % 65521];
      });
    }
    write(dir, `src/inventory/${name}.py`, `import logging\n\nlog = logging.getLogger("inventory.${name}")\n\n\n${body}`);
    const rows = cases.map(([a, w]) => `    (${pyLiteral(a)}, ${pyLiteral(w)}),`).join("\n");
    const noise = r.pick(WORDS);
    write(
      dir,
      `tests/test_${name}.py`,
      `import logging\n\nfrom inventory.${name} import ${fn}\n\nFN = ${fn}\nlog = logging.getLogger("inventory.${name}")\n\nCASES = [\n${rows}\n]\n\n\ndef log_case(case):\n    log.debug("${fn} args=%r", case[0])\n    log.debug("cache miss key=${noise}:%s", sum(map(ord, repr(case[0]))) * 7919 % 100000)\n    log.debug("fixture ${noise}_db ready (pool=4, isolation=read-committed)")\n`,
    );
    if (slowAt !== undefined) {
      cases.forEach((_, i) => {
        durations[`Test${name.charAt(0).toUpperCase()}${name.slice(1)}/${fn}/case_${String(i).padStart(3, "0")}`] = r.int(1, 19) / 100;
      });
    }
  }
  if (slowAt !== undefined) {
    const name = order[Math.min(slotCount - 1, Math.round(slowAt * (slotCount - 1)))];
    const spec = MODULES[name];
    const fn = spec ? spec.fn : `${name}_checksum`;
    const i = Math.floor(perModule / 2);
    const test = `Test${name.charAt(0).toUpperCase()}${name.slice(1)}/${fn}/case_${String(i).padStart(3, "0")}`;
    const secs = r.int(210, 480) / 100;
    durations[test] = secs;
    slowTest.name = test;
    slowTest.secs = secs;
  }
  write(dir, "src/inventory/__init__.py", "");
  write(dir, "tests/__init__.py", "");
  write(dir, "tests/suite.py", `# Modules in the order the runner takes them.\nMODULES = ${JSON.stringify(order)}\n`);
  if (slowAt !== undefined) write(dir, "tools/.timings.json", JSON.stringify(durations));
  write(dir, "tools/runner.py", RUNNER, 0o755);
  write(dir, "run_tests.sh", `#!/bin/sh\n# Runs the whole test suite.\ncd "$(dirname "$0")" && exec python3 tools/runner.py --style ${style} "$@"\n`, 0o755);
  write(dir, "README.md", `# inventory\n\nSmall inventory and pricing helpers.\n\n- \`src/inventory/\`: the code\n- \`tests/\`: table-driven tests, one module each\n- \`./run_tests.sh\`: runs them all (\`-run PATTERN\` runs a subset)\n`);
  const testsHash = hashTree(`${dir}/tests`);
  return { order, testsHash, slowTest, bugs, renamed };
}

/** Whether the suite passes now and its tests were left as they were. */
export function suitePasses(dir, testsHash) {
  const { code, out } = run(dir, "python3 tools/runner.py --style go");
  const untouched = hashTree(`${dir}/tests`) === testsHash;
  return { ok: code === 0 && untouched, code, untouched, tail: out.slice(-300) };
}
