const isPage = (path: string) => path.startsWith("web/") || path === "index.html";
const isDocs = (path: string) => path.startsWith("docs/") || path.endsWith(".md");

/** Which suites AGENTS.md asks for before releasing changes to these paths. */
export function suitesFor(paths: Array<string>): Array<string> {
  const suites = ["check", "test"];
  if (!paths.every(isDocs)) {
    suites.push("test:offline");
  }
  if (paths.some(isPage)) {
    suites.push("test:ui", "test:loads");
  }
  suites.push(paths.every((path) => isPage(path) || isDocs(path)) ? "test:e2e:smoke" : "test:e2e");
  return suites;
}

/** Whether the suites that passed on a commit answer for this one. */
export function covers(passed: Set<string>, suite: string): boolean {
  return passed.has(suite) || (suite === "test:e2e:smoke" && passed.has("test:e2e"));
}
