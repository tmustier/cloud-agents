export const providerIn = (id: string): string => id.split("/")[0] ?? "";

export const FAMILIES: ReadonlyMap<string, string> = new Map([
  ["anthropic", "Claude"],
  ["openai-codex", "GPT"],
  ["antigravity", "Gemini"],
  ["xai", "Grok"],
  ["radius", "Radius"],
  ["opencode-go", "OpenCode Go"],
]);

const lettersOf = (text: string) => text.toLowerCase().replaceAll(/[^a-z\d]/g, "");

export function modelFamily(name: string) {
  const [, before = name, version = "", after = ""] =
    /^(.*?)(\d+(?:\.\d+)*)(.*)$/.exec(name.replace(/\s*\(latest\)$/, "")) ?? [];
  return {
    family: `${lettersOf(before)} ${lettersOf(after)}`,
    version: version.split(".").map(Number),
  };
}

export function laterVersion(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  for (let at = 0; at < Math.max(a.length, b.length); at++) {
    const by = (b[at] ?? 0) - (a[at] ?? 0);
    if (by !== 0) {
      return by;
    }
  }
  return 0;
}

export function byAge<Model>(models: ReadonlyArray<Model>, nameOf: (model: Model) => string) {
  const families = Map.groupBy(
    models.map((model) => ({ model, ...modelFamily(nameOf(model)) })),
    ({ family }) => family,
  );
  const newest: Array<Model> = [];
  const older: Array<Model> = [];
  for (const family of families.values()) {
    const [first, ...rest] = family
      .toSorted((a, b) => laterVersion(a.version, b.version))
      .map(({ model }) => model);
    if (first !== undefined) {
      newest.push(first);
    }
    older.push(...rest);
  }
  return { newest, older };
}
