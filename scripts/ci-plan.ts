/** Each suite that runs on GitHub, its npm script, and how many machines share it. */
const SUITES = {
  check: { script: "check", machines: 1 },
  unit: { script: "test", machines: 2 },
  clients: { script: "check:clients", machines: 1 },
  specs: { script: "check:specs", machines: 1 },
  offline: { script: "test:offline", machines: 4 },
  ui: { script: "test:ui", machines: 2 },
  loads: { script: "test:loads", machines: 3 },
  layout: { script: "test:layout", machines: 8 },
} as const;

export type Suite = keyof typeof SUITES;
export const LIVE = ["e2e", "smoke"] as const;
export type Live = (typeof LIVE)[number];

const isSuite = (name: string): name is Suite => Object.hasOwn(SUITES, name);
const isLive = (name: string): name is Live => LIVE.some((live) => live === name);

export const ALL_SUITES = Object.keys(SUITES).filter(isSuite);

export type Wanted = { suites: Array<Suite>; live: Live | undefined };

export function readSuites(names: ReadonlyArray<string>): Wanted {
  const unknown = names.filter((name) => !isSuite(name) && !isLive(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown suite: ${unknown.join(", ")}. They are ${[...ALL_SUITES, ...LIVE].join(", ")}.`,
    );
  }
  const live = names.filter(isLive);
  if (live.length > 1) {
    throw new Error("Choose one of e2e and smoke.");
  }
  return { suites: [...new Set(names.filter(isSuite))], live: live[0] };
}

/** The jobs that run these suites together, one a machine: `unit 1/2`, or `check` for a suite of one machine. */
export function jobsFor(suites: ReadonlyArray<Suite>): Array<string> {
  return suites.flatMap((suite) => {
    const { machines } = SUITES[suite];
    return machines === 1
      ? [suite]
      : Array.from({ length: machines }, (_, at) => `${suite} ${at + 1}/${machines}`);
  });
}

export type Job = { suite: Suite; script: string; shard: string | undefined };

export function parseJob(name: string): Job | undefined {
  const [, suite = "", shard] = /^(?:tests \/ )?(\w+)(?: (\d+\/\d+))?(?: · \d+)?$/.exec(name) ?? [];
  return isSuite(suite) ? { suite, script: SUITES[suite].script, shard } : undefined;
}

/** The suite that an npm script is, such as `test:offline`. */
export const suiteOf = (script: string): Suite | undefined =>
  ALL_SUITES.find((suite) => SUITES[suite].script === script);

// agent-default (not a user rule): 2027-01-01 — a part of a suite takes less, and is quicker here than on GitHub.
const LONG_MS = 60_000;

/** What to say after all of a suite ran here for so long, in a repository where GitHub runs it for nothing. */
export function sayOfGitHub(script: string, ms: number): string | undefined {
  const suite = suiteOf(script);
  return suite === undefined || ms < LONG_MS
    ? undefined
    : `That kept this machine busy for ${Math.round(ms / 6000) / 10} min. \`npm run ci -- ${suite}\` runs it on GitHub's, in about 3 and several suites at once, on the files as they are here.`;
}

export const scriptOf = (suite: Suite): string => SUITES[suite].script;
