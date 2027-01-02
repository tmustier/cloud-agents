import { normalizeEmail, normalizeOwnerId } from "./auth.ts";
import type { UserRecord, UserRole } from "./auth.ts";
import type { Sql } from "./sql.ts";

export type WorkspaceMember = {
  owner: string;
  displayName: string;
  role?: UserRole;
  email?: string | null;
  disabled?: boolean;
  primary?: boolean;
};

export function visibleMembers(
  users: ReadonlyArray<UserRecord>,
  role: UserRole,
  primary: string,
): Array<WorkspaceMember> {
  if (role !== "admin") {
    return users.flatMap(({ owner, displayName, disabledAt }) =>
      disabledAt === undefined ? [{ owner, displayName }] : [],
    );
  }
  return users.map((member) => ({
    owner: member.owner,
    displayName: member.displayName,
    role: member.role,
    email: member.email ?? null,
    disabled: member.disabledAt !== undefined,
    primary: member.owner === primary,
  }));
}

export type MemberStatusIntent = "preserve" | "enable";

export type UpsertUserInput = {
  status?: MemberStatusIntent;
  keepDisabled?: boolean;
  owner: string;
  displayName?: string;
  email?: string;
  slackUserId?: string;
  role?: UserRole;
};

export function memberStatusIntentOf(
  input: Pick<UpsertUserInput, "status" | "keepDisabled">,
): MemberStatusIntent {
  if (input.status !== undefined) {
    return input.status;
  }
  return input.keepDisabled === true ? "preserve" : "enable";
}

export function nextDisabledAt(
  existingDisabledAt: number | undefined,
  intent: MemberStatusIntent,
): number | null {
  return intent === "preserve" ? (existingDisabledAt ?? null) : null;
}

export class Members {
  readonly #sql: Sql;
  readonly #primary: string;

  constructor(sql: Sql, primary: string) {
    this.#sql = sql;
    this.#primary = primary;
    sql.exec(`CREATE TABLE IF NOT EXISTS users (
				owner TEXT PRIMARY KEY,
				display_name TEXT NOT NULL,
				slack_user_id TEXT UNIQUE,
				role TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				disabled_at INTEGER)`);
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(users)").toArray();
    if (!columns.some(({ name }) => name === "email")) {
      sql.exec("ALTER TABLE users ADD COLUMN email TEXT");
    }
    sql.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (email) WHERE email IS NOT NULL",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS sharers (owner TEXT PRIMARY KEY, since INTEGER NOT NULL)");
    sql.exec(
      `INSERT OR IGNORE INTO users (owner, display_name, slack_user_id, role, created_at)
       VALUES (?, ?, ?, 'admin', ?)`,
      primary,
      primary,
      null,
      Date.now(),
    );
  }

  user(owner: string): UserRecord | undefined {
    const row = this.#sql
      .exec<UserSqlRow>("SELECT * FROM users WHERE owner = ?", owner)
      .toArray()[0];
    return row === undefined ? undefined : toUserRecord(row);
  }

  byEmail(email: string): UserRecord | undefined {
    const row = this.#sql
      .exec<UserSqlRow>("SELECT * FROM users WHERE email = ?", email.trim().toLowerCase())
      .toArray()[0];
    return row === undefined ? undefined : toUserRecord(row);
  }

  list(): Array<UserRecord> {
    return this.#sql
      .exec<UserSqlRow>("SELECT * FROM users ORDER BY created_at ASC")
      .toArray()
      .map(toUserRecord);
  }

  upsert(input: UpsertUserInput): UserRecord {
    const owner = normalizeOwnerId(input.owner);
    const existing = this.user(owner);
    const displayName =
      input.displayName !== undefined && input.displayName.trim() !== ""
        ? input.displayName.trim()
        : (existing?.displayName ?? owner);
    const role: UserRole =
      owner === this.#primary ? "admin" : (input.role ?? existing?.role ?? "member");
    const slackUserId =
      input.slackUserId !== undefined
        ? input.slackUserId.trim() || null
        : (existing?.slackUserId ?? null);
    const email =
      input.email === undefined
        ? (existing?.email ?? null)
        : input.email.trim() === ""
          ? null
          : normalizeEmail(input.email);
    const holder = email === null ? undefined : this.byEmail(email);
    if (holder !== undefined && holder.owner !== owner) {
      throw new Error(`${holder.owner} already has the email ${email}`);
    }
    const disabledAt = nextDisabledAt(existing?.disabledAt, memberStatusIntentOf(input));
    this.#sql.exec(
      `INSERT INTO users (owner, display_name, slack_user_id, role, created_at, disabled_at, email)
       VALUES (?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT (owner) DO UPDATE SET
         display_name = excluded.display_name,
         slack_user_id = excluded.slack_user_id,
         role = excluded.role,
         disabled_at = ?,
         email = excluded.email`,
      owner,
      displayName,
      slackUserId,
      role,
      existing?.createdAt ?? Date.now(),
      email,
      disabledAt,
    );
    const saved = this.user(owner);
    if (saved === undefined) {
      throw new Error(`Failed to persist user ${owner}`);
    }
    return saved;
  }

  disable(owner: string, now: number): UserRecord | undefined {
    if (owner === this.#primary) {
      throw new Error("Cannot disable the primary deployment owner");
    }
    this.#sql.exec("UPDATE users SET disabled_at = ? WHERE owner = ?", now, owner);
    return this.user(owner);
  }

  addSharer(owner: string): void {
    this.#sql.exec("INSERT OR IGNORE INTO sharers (owner, since) VALUES (?, ?)", owner, Date.now());
  }

  // agent-default (not a user rule): 2026-12-26 — what a disabled member shared is shown to nobody.
  sharers(except: string): Array<string> {
    return this.#sql
      .exec<{ owner: string }>(
        `SELECT s.owner FROM sharers s JOIN users u ON u.owner = s.owner
         WHERE u.disabled_at IS NULL AND s.owner != ? ORDER BY s.owner`,
        except,
      )
      .toArray()
      .map(({ owner }) => owner);
  }
}

type UserSqlRow = {
  owner: string;
  display_name: string;
  slack_user_id: string | null;
  role: string;
  created_at: number;
  disabled_at: number | null;
  email: string | null;
};

function toUserRecord(row: UserSqlRow): UserRecord {
  const record: UserRecord = {
    owner: row.owner,
    displayName: row.display_name,
    role: row.role === "admin" ? "admin" : "member",
    createdAt: row.created_at,
  };
  if (row.email !== null) {
    record.email = row.email;
  }
  if (row.slack_user_id !== null) {
    record.slackUserId = row.slack_user_id;
  }
  if (row.disabled_at !== null) {
    record.disabledAt = row.disabled_at;
  }
  return record;
}
