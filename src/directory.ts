import { DurableObject } from "cloudflare:workers";
import { generateBearerToken, hashToken, normalizeOwnerId } from "./auth";
import type { AuthPrincipal, TokenRecord, UserRecord, UserRole } from "./auth";
import { SaidIndex } from "./said";
import type { Found, Said } from "./said";

// agent-default (not a user rule): 2026-12-09 — OAuth callback state routing TTL.
const OAUTH_STATE_TTL_MS = 30 * 60 * 1000;

export type UpsertUserInput = {
  owner: string;
  displayName?: string;
  slackUserId?: string;
  role?: UserRole;
};

export type CreatedTokenResult = {
  record: TokenRecord;
  token: string;
};

export type RunnerAuthPrincipal = {
  owner: string;
  runnerId: string;
};

/**
 * Lightweight deployment directory holding multi-user identities, hashed API tokens,
 * Slack user/thread ownership routing, and short-lived OAuth callback state routing.
 * Actual user credentials, OAuth grants, agents, and approvals remain isolated inside per-owner Control DOs.
 */
export class Directory extends DurableObject<Env> {
  #said: SaidIndex | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS users (
				owner TEXT PRIMARY KEY,
				display_name TEXT NOT NULL,
				slack_user_id TEXT UNIQUE,
				role TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				disabled_at INTEGER)`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS tokens (
				id TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				label TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				created_at INTEGER NOT NULL,
				revoked_at INTEGER,
				last_used_at INTEGER)`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS oauth_states (
				state TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				created_at INTEGER NOT NULL)`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS slack_thread_owners (
				channel TEXT NOT NULL,
				thread_ts TEXT NOT NULL,
				owner TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				PRIMARY KEY (channel, thread_ts))`);
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS runner_tokens (
				token_hash TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				runner_id TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				revoked_at INTEGER)`);
      this.#ensureDefaultOwner();
    });
  }

  #ensureDefaultOwner(): void {
    const defaultOwner = this.env.OWNER;
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO users (owner, display_name, slack_user_id, role, created_at)
       VALUES (?, ?, ?, 'admin', ?)`,
      defaultOwner,
      defaultOwner,
      null,
      Date.now(),
    );
  }

  user(owner: string): UserRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<UserSqlRow>("SELECT * FROM users WHERE owner = ?", owner)
      .toArray()[0];
    return row === undefined ? undefined : toUserRecord(row);
  }

  listUsers(): Array<UserRecord> {
    return this.ctx.storage.sql
      .exec<UserSqlRow>("SELECT * FROM users ORDER BY created_at ASC")
      .toArray()
      .map(toUserRecord);
  }

  upsertUser(input: UpsertUserInput): UserRecord {
    const owner = normalizeOwnerId(input.owner);
    const existing = this.user(owner);
    const displayName =
      input.displayName !== undefined && input.displayName.trim() !== ""
        ? input.displayName.trim()
        : (existing?.displayName ?? owner);
    const role: UserRole =
      owner === this.env.OWNER ? "admin" : (input.role ?? existing?.role ?? "member");
    const slackUserId =
      input.slackUserId !== undefined
        ? input.slackUserId.trim() || null
        : (existing?.slackUserId ?? null);
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO users (owner, display_name, slack_user_id, role, created_at, disabled_at)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT (owner) DO UPDATE SET
         display_name = excluded.display_name,
         slack_user_id = excluded.slack_user_id,
         role = excluded.role,
         disabled_at = NULL`,
      owner,
      displayName,
      slackUserId,
      role,
      existing?.createdAt ?? now,
    );
    const saved = this.user(owner);
    if (saved === undefined) {
      throw new Error(`Failed to persist user ${owner}`);
    }
    return saved;
  }

  disableUser(owner: string): UserRecord {
    if (owner === this.env.OWNER) {
      throw new Error("Cannot disable the primary deployment owner");
    }
    const existing = this.user(owner);
    if (existing === undefined) {
      throw new Error(`Unknown user ${owner}`);
    }
    const now = Date.now();
    this.ctx.storage.sql.exec("UPDATE users SET disabled_at = ? WHERE owner = ?", now, owner);
    this.ctx.storage.sql.exec(
      "UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ?",
      now,
      owner,
    );
    const updated = this.user(owner);
    if (updated === undefined) {
      throw new Error(`Unknown user ${owner}`);
    }
    return updated;
  }

  async createToken(owner: string, label: string): Promise<CreatedTokenResult> {
    const user = this.user(owner);
    if (user === undefined || user.disabledAt !== undefined) {
      throw new Error(`User ${owner} does not exist or is disabled`);
    }
    const id = crypto.randomUUID().slice(0, 12);
    const token = generateBearerToken("ca");
    const tokenHash = await hashToken(token);
    const now = Date.now();
    const cleanLabel = label.trim() || "cli";
    this.ctx.storage.sql.exec(
      `INSERT INTO tokens (id, owner, label, token_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      id,
      owner,
      cleanLabel,
      tokenHash,
      now,
    );
    return {
      record: { id, owner, label: cleanLabel, createdAt: now },
      token,
    };
  }

  listTokens(owner?: string): Array<TokenRecord> {
    const rows =
      owner !== undefined
        ? this.ctx.storage.sql
            .exec<TokenSqlRow>(
              "SELECT id, owner, label, created_at, revoked_at, last_used_at FROM tokens WHERE owner = ? ORDER BY created_at DESC",
              owner,
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<TokenSqlRow>(
              "SELECT id, owner, label, created_at, revoked_at, last_used_at FROM tokens ORDER BY created_at DESC",
            )
            .toArray();
    return rows.map(toTokenRecord);
  }

  revokeToken(id: string, actorOwner: string, isAdmin: boolean): TokenRecord {
    const row = this.ctx.storage.sql
      .exec<TokenSqlRow>(
        "SELECT id, owner, label, created_at, revoked_at, last_used_at FROM tokens WHERE id = ?",
        id,
      )
      .toArray()[0];
    if (row === undefined) {
      throw new Error(`No token ${id}`);
    }
    if (!isAdmin && row.owner !== actorOwner) {
      throw new Error("Cannot revoke another user's token");
    }
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
      now,
      id,
    );
    const updated = this.ctx.storage.sql
      .exec<TokenSqlRow>(
        "SELECT id, owner, label, created_at, revoked_at, last_used_at FROM tokens WHERE id = ?",
        id,
      )
      .toArray()[0];
    return toTokenRecord(updated ?? row);
  }

  async resolveToken(rawToken: string): Promise<AuthPrincipal | undefined> {
    const tokenHash = await hashToken(rawToken);
    const row = this.ctx.storage.sql
      .exec<{ id: string; owner: string; role: string }>(
        `SELECT t.id, t.owner, u.role
         FROM tokens t
         JOIN users u ON u.owner = t.owner
         WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.disabled_at IS NULL`,
        tokenHash,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    this.ctx.storage.sql.exec(
      "UPDATE tokens SET last_used_at = ? WHERE id = ?",
      Date.now(),
      row.id,
    );
    return {
      owner: row.owner,
      role: row.role === "admin" ? "admin" : "member",
      tokenId: row.id,
    };
  }

  resolveSlackUser(slackUserId: string): AuthPrincipal | undefined {
    const row = this.ctx.storage.sql
      .exec<{ owner: string; role: string }>(
        "SELECT owner, role FROM users WHERE slack_user_id = ? AND disabled_at IS NULL",
        slackUserId,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      owner: row.owner,
      role: row.role === "admin" ? "admin" : "member",
    };
  }

  registerOAuthState(state: string, owner: string): void {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM oauth_states WHERE created_at < ?",
      now - OAUTH_STATE_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO oauth_states (state, owner, created_at) VALUES (?, ?, ?)",
      state,
      owner,
      now,
    );
  }

  consumeOAuthState(state: string): string | undefined {
    const cutoff = Date.now() - OAUTH_STATE_TTL_MS;
    const row = this.ctx.storage.sql
      .exec<{ owner: string }>(
        "SELECT owner FROM oauth_states WHERE state = ? AND created_at >= ?",
        state,
        cutoff,
      )
      .toArray()[0];
    this.ctx.storage.sql.exec("DELETE FROM oauth_states WHERE state = ?", state);
    return row?.owner;
  }

  bindSlackThreadOwner(channel: string, threadTs: string, owner: string): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO slack_thread_owners (channel, thread_ts, owner, created_at)
       VALUES (?, ?, ?, ?)`,
      channel,
      threadTs,
      owner,
      Date.now(),
    );
  }

  slackThreadOwner(channel: string, threadTs: string): string | undefined {
    const row = this.ctx.storage.sql
      .exec<{ owner: string }>(
        "SELECT owner FROM slack_thread_owners WHERE channel = ? AND thread_ts = ?",
        channel,
        threadTs,
      )
      .toArray()[0];
    return row?.owner;
  }

  addSaid(agentId: string, messages: ReadonlyArray<Said>): void {
    this.#index().add(agentId, messages);
  }

  searchSaid(text: string): Array<Found> {
    return this.#index().search(text);
  }

  #index(): SaidIndex {
    this.#said ??= new SaidIndex(this.ctx.storage.sql);
    return this.#said;
  }

  registerRunnerToken(owner: string, runnerId: string, tokenHash: string): void {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE runner_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ? AND runner_id = ?",
      now,
      owner,
      runnerId,
    );
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO runner_tokens (token_hash, owner, runner_id, created_at, revoked_at) VALUES (?, ?, ?, ?, NULL)",
      tokenHash,
      owner,
      runnerId,
      now,
    );
  }

  revokeRunnerToken(owner: string, runnerId: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE runner_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ? AND runner_id = ?",
      Date.now(),
      owner,
      runnerId,
    );
  }

  async resolveRunnerToken(rawToken: string): Promise<RunnerAuthPrincipal | undefined> {
    const tokenHash = await hashToken(rawToken);
    const row = this.ctx.storage.sql
      .exec<{ owner: string; runner_id: string }>(
        `SELECT r.owner, r.runner_id
         FROM runner_tokens r
         JOIN users u ON u.owner = r.owner
         WHERE r.token_hash = ? AND r.revoked_at IS NULL AND u.disabled_at IS NULL`,
        tokenHash,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return { owner: row.owner, runnerId: row.runner_id };
  }
}

type UserSqlRow = {
  owner: string;
  display_name: string;
  slack_user_id: string | null;
  role: string;
  created_at: number;
  disabled_at: number | null;
};

type TokenSqlRow = {
  id: string;
  owner: string;
  label: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
};

function toUserRecord(row: UserSqlRow): UserRecord {
  const record: UserRecord = {
    owner: row.owner,
    displayName: row.display_name,
    role: row.role === "admin" ? "admin" : "member",
    createdAt: row.created_at,
  };
  if (row.slack_user_id !== null) {
    record.slackUserId = row.slack_user_id;
  }
  if (row.disabled_at !== null) {
    record.disabledAt = row.disabled_at;
  }
  return record;
}

function toTokenRecord(row: TokenSqlRow): TokenRecord {
  const record: TokenRecord = {
    id: row.id,
    owner: row.owner,
    label: row.label,
    createdAt: row.created_at,
  };
  if (row.revoked_at !== null) {
    record.revokedAt = row.revoked_at;
  }
  if (row.last_used_at !== null) {
    record.lastUsedAt = row.last_used_at;
  }
  return record;
}
