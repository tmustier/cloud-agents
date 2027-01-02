import { changedSecret, isSameRepo, parseSecretUse, typedSecrets, uniqueRepos } from "./secrets";
import type { SecretChange, SecretSummary } from "./secrets";
import { toType } from "./typed-secrets";
import type { CardPart, ToType, TypedSecret } from "./typed-secrets";

export type StoredSecret = SecretSummary & { value: string };

type SummaryRow = {
  repo: string;
  name: string;
  how: string;
  updated_at: number;
  shared: string | null;
};
type SecretRow = SummaryRow & { value: string };

const SUMMARY = "repo, name, how, updated_at, shared";
const EVERY = "";

const isSameSecret = (a: SummaryRow, b: SummaryRow): boolean =>
  a.name === b.name && (a.shared === null ? a.repo === b.repo : a.shared === b.shared);

const isIn = (repos: ReadonlyArray<string>, repo: string): boolean =>
  repos.some((one) => isSameRepo(one, repo));

function summaryOf(
  { name, how, updated_at }: Pick<SummaryRow, "name" | "how" | "updated_at">,
  places: ReadonlyArray<string>,
): SecretSummary {
  return {
    name,
    ...(!places.includes(EVERY) && { repos: places.toSorted((a, b) => a.localeCompare(b)) }),
    use: parseSecretUse(JSON.parse(how)),
    updatedAt: updated_at,
  };
}

function byName<Row extends { name: string }>(rows: ReadonlyArray<Row>): Array<Row> {
  return [...new Map(rows.map((row) => [row.name, row])).values()];
}

// agent-default (not a user rule): 2026-12-27 — how long an approved typing may take to start in the sandbox.
const TICKET_MS = 2 * 60_000;

export class SecretStore {
  readonly #sql: Pick<SqlStorage, "exec">;

  constructor(sql: Pick<SqlStorage, "exec">) {
    this.#sql = sql;
    // GitHub's names ignore case. An empty one stands for every agent.
    sql.exec(`CREATE TABLE IF NOT EXISTS secrets (
      repo TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, how TEXT NOT NULL, value TEXT NOT NULL,
      updated_at INTEGER NOT NULL, shared TEXT, PRIMARY KEY (repo, name))`);
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(secrets)").toArray();
    if (!columns.some(({ name }) => name === "shared")) {
      sql.exec("ALTER TABLE secrets ADD COLUMN shared TEXT");
    }
    sql.exec(
      `CREATE INDEX IF NOT EXISTS secrets_sharing ON secrets (shared, name, repo) WHERE shared IS NOT NULL`,
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS typed_tickets (
      ticket TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, part TEXT, until INTEGER NOT NULL, repo TEXT COLLATE NOCASE)`);
    const tickets = sql.exec<{ name: string }>("PRAGMA table_info(typed_tickets)").toArray();
    if (!tickets.some(({ name }) => name === "repo")) {
      sql.exec("ALTER TABLE typed_tickets ADD COLUMN repo TEXT COLLATE NOCASE");
    }
  }

  all(): Array<SecretSummary> {
    const rows = this.#rows();
    const grouped = new Map<string, { row: SummaryRow; repos: Array<string> }>();
    for (const row of rows) {
      const key =
        row.shared === null ? `r:${row.repo}\0${row.name}` : `s:${row.shared}\0${row.name}`;
      const existing = grouped.get(key);
      if (existing === undefined) {
        grouped.set(key, { row, repos: [row.repo] });
      } else {
        existing.repos.push(row.repo);
      }
    }
    return [...grouped.values()].map(({ row, repos }) => summaryOf(row, repos));
  }

  reachesSetups(name: string): boolean {
    return this.all().some((secret) => secret.name === name && secret.use.kind !== "typed");
  }

  globalSecret(name: string): StoredSecret | undefined {
    const [row] = this.#sql
      .exec<SecretRow>("SELECT * FROM secrets WHERE repo = ? AND name = ?", EVERY, name)
      .toArray();
    return row === undefined ? undefined : { ...summaryOf(row, [EVERY]), value: row.value };
  }

  forRepo(repo: string | undefined): Array<SecretSummary> {
    const rows = this.#sql
      .exec<SummaryRow>(
        `SELECT ${SUMMARY} FROM secrets WHERE repo IN ('', ?) ORDER BY name, repo`,
        repo ?? EVERY,
      )
      .toArray();
    return byName(rows).map((row) => this.#summary(row));
  }

  forAgent(agentId: string): Array<SecretSummary> {
    const agent = this.#agent(agentId);
    return agent === undefined ? [] : this.forRepo(agent.repo ?? undefined);
  }

  environmentVersion(agentId: string): string {
    const agent = this.#agent(agentId);
    if (agent === undefined) {
      return "";
    }
    const rows = this.#sql
      .exec<{ name: string; repo: string; kind: string; updated_at: number }>(
        `SELECT name, repo, json_extract(how, '$.kind') AS kind, updated_at
        FROM secrets WHERE repo IN ('', ?) ORDER BY name, repo`,
        agent.repo ?? EVERY,
      )
      .toArray();
    return byName(rows)
      .flatMap(({ name, repo, kind, updated_at }) => {
        if (kind === "typed") {
          return [];
        }
        return [kind === "proxy" ? name : `${name}:${repo}:${updated_at}`];
      })
      .join(",");
  }

  valuesForAgent(agentId: string, includeRepos = true): Array<StoredSecret> {
    const agent = this.#agent(agentId);
    if (agent === undefined) {
      return [];
    }
    const rows = this.#sql
      .exec<SecretRow>(
        "SELECT * FROM secrets WHERE repo IN ('', ?) ORDER BY name, repo",
        agent.repo ?? EVERY,
      )
      .toArray();
    return byName(rows).map((row) => ({
      ...(includeRepos ? this.#summary(row) : summaryOf(row, [row.repo])),
      value: row.value,
    }));
  }

  valuesForRepoOnly(repo: string): Array<StoredSecret> {
    const rows = this.#sql
      .exec<SecretRow>("SELECT * FROM secrets WHERE repo = ? ORDER BY name", repo)
      .toArray();
    return rows.map((row) => ({ ...this.#summary(row), value: row.value }));
  }

  repoOf(agentId: string): string | undefined {
    return this.#agent(agentId)?.repo ?? undefined;
  }

  typedForAgent(agentId: string): Array<TypedSecret> {
    return typedSecrets(this.valuesForAgent(agentId, false));
  }

  #typed(agentId: string, name: string): (TypedSecret & { repo: string }) | undefined {
    const agent = this.#agent(agentId);
    if (agent === undefined) {
      return undefined;
    }
    const [row] = this.#sql
      .exec<SecretRow>(
        "SELECT * FROM secrets WHERE name = ? AND repo IN ('', ?) ORDER BY repo DESC LIMIT 1",
        name,
        agent.repo ?? EVERY,
      )
      .toArray();
    if (row === undefined) {
      return undefined;
    }
    const use = parseSecretUse(JSON.parse(row.how));
    return use.kind === "typed"
      ? { name, value: row.value, form: use.form, repo: row.repo }
      : undefined;
  }

  typedTicket(agentId: string, name: string, part: CardPart | undefined, now: number): string {
    this.#sql.exec("DELETE FROM typed_tickets WHERE until <= ?", now);
    const secret = this.#typed(agentId, name);
    if (secret === undefined) {
      throw new Error(`no secret ${name} is typed into pages`);
    }
    toType(secret, part);
    const ticket = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO typed_tickets (ticket, agent_id, name, part, until, repo) VALUES (?, ?, ?, ?, ?, ?)",
      ticket,
      agentId,
      name,
      part ?? null,
      now + TICKET_MS,
      secret.repo,
    );
    return ticket;
  }

  redeemTyped(agentId: string, ticket: string, now: number): ToType | undefined {
    const [row] = this.#sql
      .exec<{ name: string; part: CardPart | null; repo: string | null }>(
        "DELETE FROM typed_tickets WHERE ticket = ? AND agent_id = ? AND until > ? RETURNING name, part, repo",
        ticket,
        agentId,
        now,
      )
      .toArray();
    if (row === undefined) {
      return undefined;
    }
    const secret = this.#typed(agentId, row.name);
    return secret === undefined || secret.repo !== row.repo
      ? undefined
      : toType(secret, row.part ?? undefined);
  }

  sharing(name: string, repos: ReadonlyArray<string> | undefined): Array<string> {
    const rows = this.#rows().filter((row) => row.name === name);
    const asked = rows.filter((row) => isIn(repos ?? [EVERY], row.repo));
    return rows.filter((row) => asked.some((one) => isSameSecret(one, row))).map((row) => row.repo);
  }

  set(change: SecretChange): SecretSummary {
    const { name } = change;
    const asked = change.repos ?? [EVERY];
    const named = this.#sql
      .exec<SecretRow>("SELECT * FROM secrets WHERE name = ? ORDER BY repo", name)
      .toArray();
    const existing = named.filter((row) => isIn(asked, row.repo));
    const [first] = existing;
    if (change.createOnly && first !== undefined) {
      const where = asked.length === 1 ? "here" : `in ${first.repo}`;
      throw new Error(`${name} already exists ${where}. Open it to change its value.`);
    }
    const other = existing.find((row) => first !== undefined && !isSameSecret(row, first));
    if (first !== undefined && other !== undefined) {
      throw new Error(
        `${first.repo} and ${other.repo} each have a ${name} of their own. Remove one of the two first.`,
      );
    }
    const before = named.filter((row) => first !== undefined && isSameSecret(row, first));
    const places = uniqueRepos(
      change.moveTo === undefined
        ? [...asked, ...before.map((row) => row.repo)]
        : (change.moveTo ?? [EVERY]),
    );
    const taken = named.find((row) => !before.includes(row) && isIn(places, row.repo));
    if (taken !== undefined) {
      throw new Error(
        `There is another ${name} for ${taken.repo === EVERY ? "all repositories" : taken.repo}. Remove that one first.`,
      );
    }
    const { use, value } = changedSecret(
      change,
      first && { use: parseSecretUse(JSON.parse(first.how)), value: first.value },
    );
    const how = JSON.stringify(use);
    const updated_at = Math.max(Date.now(), (first?.updated_at ?? 0) + 1);
    const shared = places.length > 1 ? crypto.randomUUID() : null;
    for (const { repo } of before) {
      this.#remove(repo, name);
    }
    for (const repo of places) {
      this.#sql.exec(
        "INSERT INTO secrets (repo, name, how, value, updated_at, shared) VALUES (?, ?, ?, ?, ?, ?)",
        repo,
        name,
        how,
        value,
        updated_at,
        shared,
      );
    }
    return summaryOf({ name, how, updated_at }, places);
  }

  #remove(repo: string, name: string): number {
    this.#sql.exec("DELETE FROM typed_tickets WHERE repo = ? AND name = ?", repo, name);
    return this.#sql.exec("DELETE FROM secrets WHERE repo = ? AND name = ?", repo, name)
      .rowsWritten;
  }

  remove(name: string, repos: ReadonlyArray<string> | undefined): boolean {
    const removed = (repos ?? [EVERY]).map((repo) => this.#remove(repo, name));
    return removed.some((count) => count > 0);
  }

  #summary(row: SummaryRow): SecretSummary {
    if (row.shared === null) {
      return summaryOf(row, [row.repo]);
    }
    const places = this.#sql
      .exec<{ repo: string }>(
        "SELECT repo FROM secrets WHERE shared = ? AND name = ?",
        row.shared,
        row.name,
      )
      .toArray();
    return summaryOf(
      row,
      places.map(({ repo }) => repo),
    );
  }

  #rows(): Array<SummaryRow> {
    return this.#sql
      .exec<SummaryRow>(`SELECT ${SUMMARY} FROM secrets ORDER BY repo, name`)
      .toArray();
  }

  #agent(id: string): { repo: string | null } | undefined {
    return this.#sql
      .exec<{ repo: string | null }>(
        "SELECT CASE WHEN checkout_failed = 1 THEN NULL ELSE repo END AS repo FROM agents WHERE id = ?",
        id,
      )
      .toArray()[0];
  }
}
