/**
 * What a cost that no agent had is for: `worker:<name>` with the databases, buckets and objects that Worker uses,
 * `r2:<bucket>` or `d1:<id>` that none does, `job:<name>`, `repo:<owner/name>`, or one of `KINDS`.
 */
export type CostSource = string;

const KINDS: Record<string, string> = {
  jobs: "Scheduled jobs",
  copies: "Test copies of cloud-agents",
  builds: "Other builds",
  gone: "Deleted Workers",
  members: "Other members’ agents",
};

/** A source with cost in a month, and the id of the project it counts for. */
export type SourceHome = { source: CostSource; project?: string; isChosen: boolean };

const NAMED = /^(worker|r2|d1|job|repo):(.+)$/;

export function isCostSource(value: unknown): value is CostSource {
  return typeof value === "string" && (Object.hasOwn(KINDS, value) || NAMED.test(value));
}

export function sourceName(source: CostSource): string {
  const [, kind, name = ""] = NAMED.exec(source) ?? [];
  switch (kind) {
    case undefined:
      return KINDS[source] ?? "Account-wide";
    case "r2":
      return `${name} bucket`;
    case "d1":
      return `Database ${name.slice(0, 8)}`;
    case "job":
      return `${name} job`;
    default:
      return name;
  }
}

/** What its owner puts in a project at once: every job without a project of its own, or the source alone. */
export const unitOf = (source: CostSource): CostSource =>
  source.startsWith("job:") ? "jobs" : source;

const shortName = (repo: string): string => repo.slice(repo.indexOf("/") + 1);

/**
 * The project a source counts for until its owner picks one: that of its repository, or the one it is named after, as
 * `famille-media` is after `famille`. The longest such name wins.
 */
export function projectNamed(
  source: CostSource,
  projects: ReadonlyArray<{ id: string; name: string; repo?: string }>,
): string | undefined {
  const [, kind, whole = ""] = NAMED.exec(source) ?? [];
  const isRepo = kind === "repo";
  const ofRepo = projects.find(({ repo }) => isRepo && repo?.toLowerCase() === whole.toLowerCase());
  if (ofRepo !== undefined) {
    return ofRepo.id;
  }
  const name = (
    source === "copies" ? "cloud-agents" : isRepo ? shortName(whole) : whole
  ).toLowerCase();
  const isAfter = (other: string) => name === other || name.startsWith(`${other}-`);
  return projects
    .flatMap(({ id, name: called, repo }) =>
      [called, ...(repo === undefined ? [] : [shortName(repo)])].map((one) => ({
        id,
        name: one.toLowerCase(),
      })),
    )
    .filter((one) => name !== "" && isAfter(one.name))
    .toSorted((a, b) => b.name.length - a.name.length)[0]?.id;
}
