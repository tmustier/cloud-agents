const isPage = (path: string) => path.startsWith("web/") || path === "index.html";
const isDocs = (path: string) => path.startsWith("docs/") || path.endsWith(".md");

/** Which suites AGENTS.md asks for before releasing changes to these paths. */
export function suitesFor(paths: Array<string>): Array<string> {
  const suites = ["check", "test"];
  if (!paths.every(isDocs)) {
    suites.push("test:offline");
  }
  if (paths.some(isPage)) {
    suites.push("test:ui", "test:loads", "test:layout");
  }
  suites.push(paths.every((path) => isPage(path) || isDocs(path)) ? "test:e2e:smoke" : "test:e2e");
  return suites;
}

/** Whether the suites that passed on a commit answer for this one. */
export function covers(passed: Set<string>, suite: string): boolean {
  return passed.has(suite) || (suite === "test:e2e:smoke" && passed.has("test:e2e"));
}

/** Which suites can run one case alone again: those of Vitest, whose cases are `<file>: <test's name>`. */
const ALONE = new Set(["test", "test:offline", "test:e2e", "test:e2e:smoke"]);

/** What the suite takes to run only these cases again; undefined when it can't. */
export function retryArgs(suite: string, cases: ReadonlyArray<string>): Array<string> | undefined {
  if (!ALONE.has(suite) || cases.length === 0) {
    return undefined;
  }
  const parsed = cases.map((one) => /^(test\/[\w./-]+\.test\.ts): (.+)$/.exec(one));
  if (parsed.some((match) => match === null)) {
    return undefined;
  }
  const files = [...new Set(parsed.map((match) => match?.[1] ?? ""))];
  const names = parsed.map((match) => (match?.[2] ?? "").split(" > ").at(-1) ?? "");
  const pattern = names
    .map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join("|");
  return [...files, "-t", pattern];
}

/** Whether the suite runs real agents on a test copy, mostly waiting on it. */
export const isLive = (suite: string): boolean => suite.startsWith("test:e2e");
