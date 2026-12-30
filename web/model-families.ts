/** The id of the provider of the model `id`, such as `anthropic`. */
export const providerIn = (id: string): string => id.split("/")[0] ?? "";

/** Whose models a sign-in is for, where its provider's name doesn't say it. */
export const FAMILIES: ReadonlyMap<string, string> = new Map([
  ["anthropic", "Claude"],
  ["openai-codex", "GPT"],
  ["antigravity", "Gemini"],
  ["xai", "Grok"],
  ["radius", "Radius"],
  ["opencode-go", "OpenCode Go"],
]);

const lettersOf = (text: string) => text.toLowerCase().replaceAll(/[^a-z\d]/g, "");

/** A model's name without its version, and the version: `GPT-6.3 Astra` is GPT Astra, 6.3. */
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

/** Parts `models` into the newest of each family, in the order they come, and the older ones, the newest of a family first. */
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
