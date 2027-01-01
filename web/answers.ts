import type { AgentProject } from "../src/agent-projects.ts";
import { parseMapView } from "../src/map-view.ts";
import type { CostSettings } from "../src/cost-settings.ts";
import type { Bills, PlanPrice } from "../src/bills.ts";
import type { UsageReport } from "../src/usage.ts";
import { parseSignedIn } from "../src/sign-in-view.ts";
import { parseDesktopView, parseFileView } from "../src/work-views.ts";
import { api } from "./api.ts";
import type { ProfileRow, SecretRow } from "./api.ts";
import { fetchForOwner } from "./owner.ts";
import { Question } from "./question.ts";
import { isReadOnce, usageWithoutAgents, withoutAgents } from "./usage-model.ts";

const whole = <T>(value: T): T => value;
const missing: Array<() => void> = [];

/** A question whose answer the device keeps, or what `device` leaves of it. */
function kept<T>(
  name: string,
  read: ConstructorParameters<typeof Question<T>>[1],
  device: (value: T) => T = whole,
  staleMs?: number,
): Question<T> {
  const question = new Question(name, read, {
    device,
    ...(staleMs !== undefined && { staleMs }),
  });
  missing.push(() => {
    if (question.known().value === undefined) {
      void question.look();
    }
  });
  return question;
}

/** The same question for the same `of`, so that all who ask it share its answer. */
function each<Of extends string | number, T>(
  ask: (of: Of) => Question<T>,
  asked = new Map<Of, Question<T>>(),
): (of: Of) => Question<T> {
  return (of) => {
    const question = asked.get(of) ?? ask(of);
    asked.set(of, question);
    return question;
  };
}

// agent-default (not a user rule): 2026-12-30 — the days the Models page opens on, which the device keeps.
export const FIRST_DAYS = 7;

/** The month the Worker says it is, whichever that is. */
export const THIS_MONTH = "now";

const months = new Map<string, Question<Bills>>();
const reports = new Map<number, Question<UsageReport>>();

/** A plan price, project choice or setting holds for all months. */
export function patchBills(change: (value: Bills) => Bills): void {
  for (const bills of months.values()) {
    bills.patch(change);
  }
}

export function keepPlanPrice(price: PlanPrice): void {
  patchBills((bills) => ({
    ...bills,
    plans: bills.plans.map((plan) => (plan.provider === price.provider ? price : plan)),
  }));
}

export function keepCostSettings(next: Partial<CostSettings>): void {
  const { cache, warm } = next;
  for (const report of reports.values()) {
    report.patch(({ misses, ...value }) => ({
      ...value,
      ...(misses !== undefined && {
        misses: {
          ...misses,
          ...(cache !== undefined && { alerts: cache }),
          ...(warm !== undefined &&
            misses.warm !== undefined && { warm: { ...misses.warm, ...warm } }),
        },
      }),
    }));
  }
  patchBills((bills) =>
    bills.settings === undefined ? bills : { ...bills, settings: { ...bills.settings, ...next } },
  );
}

/** A month's bills: at once as the Worker has them, then with what Cloudflare and GitHub add by now. */
async function readBills(month: string, note: (bills: Bills) => void): Promise<Bills> {
  const asked = month === THIS_MONTH ? undefined : month;
  const found = await api.billsKept(asked);
  if (found.isOld !== true) {
    return found;
  }
  if (isReadOnce(found)) {
    note(found);
  }
  return api.bills(asked);
}

/** What agents sent to be drawn in their chats, by the address of the file, which never changes. */
const viewsAt = <View>(kind: string, parse: (raw: unknown) => View | undefined) =>
  each((url: string) => {
    const read = async (): Promise<View> => {
      const response = await fetchForOwner(url);
      const view = response.ok ? parse(await response.json()) : undefined;
      if (view === undefined) {
        throw new Error("This couldn’t be loaded.");
      }
      return view;
    };
    return new Question(`${kind}${url}`, read, { isFinal: true, device: whole, restore: parse });
  });

// agent-default (not a user rule): 2027-01-01 — plan limits change slowly; avoid refetching on every minute tick or screen change.
const LIMITS_STALE_MS = 300_000;

/** Everything screens ask the Worker, each kept so that no screen waits for it twice. */
export const answers = {
  signIns: kept("sign-ins", api.signIns),
  limits: kept("limits", api.limits, whole, LIMITS_STALE_MS),
  credentials: kept("credentials", api.credentials),
  connectors: kept("connectors", api.connectors),
  directory: kept("directory", api.directory),
  secrets: kept("secrets", api.allSecrets),
  details: kept("details", api.details),
  projects: kept("projects", api.projects),
  profiles: kept("profiles", api.profiles),
  sandbox: kept("sandbox", api.sandboxProvider),
  runners: kept("runners", api.runners),
  person: kept("person", () => api.whoami()),
  workspace: kept("workspace", api.workspace),
  repositories: kept("repositories", async () =>
    (await api.repositories()).map(({ repo }) => repo),
  ),
  usage: each(
    (days: number) =>
      days === FIRST_DAYS
        ? kept<UsageReport>("usage", () => api.usage(days), usageWithoutAgents)
        : new Question<UsageReport>(`usage/${days}`, () => api.usage(days)),
    reports,
  ),
  bills: each(
    (month: string) =>
      month === THIS_MONTH
        ? kept<Bills>("bills", (note) => readBills(month, note), withoutAgents)
        : new Question<Bills>(`bills/${month}`, (note) => readBills(month, note)),
    months,
  ),
  usageOf: each((agent: string) => new Question(`usage-of/${agent}`, () => api.usageOf(agent))),
  profileOf: each(
    (agent: string) => new Question(`profile-of/${agent}`, () => api.agentProfile(agent)),
  ),
  agentsOf: each(
    (project: string) => new Question(`agents-of/${project}`, () => api.affectedAgents(project)),
  ),
  /** Of the message that `at` names: an agent's id and the entry. */
  decisions: each((at: `${string}/${number}`) => {
    const [agent = "", entry = ""] = at.split("/");
    return new Question(`decisions/${at}`, () => api.decisions(agent, Number(entry)));
  }),
  mapView: viewsAt("map", (raw) => {
    const parsed = parseMapView(raw);
    if ("error" in parsed) {
      throw new Error(parsed.error);
    }
    return parsed.spec;
  }),
  changesOf: each(
    (agent: string) =>
      new Question(`changes/${agent}`, () => api.changes(agent), { device: whole }),
  ),
  desktopView: viewsAt("desktop", parseDesktopView),
  fileView: viewsAt("file", parseFileView),
  signedInView: viewsAt("signed-in", parseSignedIn),
  accounts: each(
    (connector: string) => new Question(`accounts/${connector}`, () => api.accounts(connector)),
  ),
};

/** Asks what the device should have and doesn't, so that the screens that need it open with it. */
export function askAhead(): void {
  answers.usage(FIRST_DAYS);
  answers.bills(THIS_MONTH);
  for (const ask of missing) {
    ask();
  }
}

/** Applies the project write to the shared list before fetching the agent counts. */
export function keepProject(saved: AgentProject): void {
  answers.projects.change((all) => {
    const agents = all.find(({ id }) => id === saved.id)?.agents ?? 0;
    return [...all.filter(({ id }) => id !== saved.id), { ...saved, agents }].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
  });
  void answers.projects.refresh();
}

/** A read in flight may already have included the new profile. */
export function keepProfile(saved: ProfileRow): void {
  answers.profiles.change((all) =>
    [...all.filter((one) => one.name.toLowerCase() !== saved.name.toLowerCase()), saved].toSorted(
      (a, b) => a.name.localeCompare(b.name),
    ),
  );
  void answers.profiles.refresh();
}

/** The same name may be used for different values in different repositories. */
export function changedSecret(
  name: string,
  repos: ReadonlyArray<string> | null,
  saved?: SecretRow,
): void {
  const matches = (one: SecretRow, sites: ReadonlyArray<string> | undefined) =>
    one.name === name &&
    (one.repos === undefined
      ? sites === undefined
      : one.repos.some((repo) => sites?.includes(repo)));
  answers.secrets.change((all) => {
    const others = all.filter(
      (one) =>
        !matches(one, repos ?? undefined) && (saved === undefined || !matches(one, saved.repos)),
    );
    return saved === undefined
      ? others
      : [...others, saved].toSorted((a, b) => a.name.localeCompare(b.name));
  });
  void answers.secrets.refresh();
}

/** Keeps only the summary returned after the write. */
export async function saveSecret(
  ...[name, repos, change]: Parameters<typeof api.setSecret>
): Promise<void> {
  changedSecret(name, repos, await api.setSecret(name, repos, change));
}
