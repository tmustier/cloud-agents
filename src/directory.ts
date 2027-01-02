import { createHash } from "node:crypto";
import { DurableObject } from "cloudflare:workers";
import { generateBearerToken, hashToken } from "./auth";
import type { AuthPrincipal, TokenRecord, UserRecord } from "./auth";
import { Members } from "./members";
import type { UpsertUserInput } from "./members";
import {
  generateBackupCode,
  generatePairingToken,
  generateSessionToken,
  normalizeBackupCode,
  PAIR_MAX_ATTEMPTS,
  PAIR_TTL_MS,
  sanitizeSessionLabel,
  sha256Hex,
  WEB_SESSION_TTL_MS,
} from "./pairing";
import type {
  CreatedPairingResult,
  RedeemPairingResult,
  ResolvedWebSession,
  WebSessionRecord,
} from "./pairing";
import type { SlackThreadTarget } from "./protocol";
import { SaidIndex } from "./said";
import type { Found, Said, Search } from "./said";
import type { SaidPage } from "./search-rank";
import { parseSharing } from "./sharing";
import type { Sharing } from "./sharing";
import { REVISION } from "./revision";

// agent-default (not a user rule): 2026-12-09 — OAuth callback state routing TTL.
const OAUTH_STATE_TTL_MS = 30 * 60 * 1000;

export type { UpsertUserInput };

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
  readonly #members: Members;

  /** The build this object runs, which may lag behind the Worker's for a while after a deploy. */
  revision(): string {
    return REVISION;
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#members = new Members(ctx.storage.sql, env.OWNER);
    void ctx.blockConcurrencyWhile(async () => {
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
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS pairing_codes (
				id TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				label TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				code_hash TEXT NOT NULL UNIQUE,
				code_prefix TEXT,
				created_at INTEGER NOT NULL,
				expires_at INTEGER NOT NULL,
				used_at INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0)`);
      try {
        this.ctx.storage.sql.exec("ALTER TABLE pairing_codes ADD COLUMN code_prefix TEXT");
      } catch {
        // Column already exists.
      }
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS web_sessions (
				id TEXT PRIMARY KEY,
				owner TEXT NOT NULL,
				label TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				created_at INTEGER NOT NULL,
				expires_at INTEGER NOT NULL,
				last_used_at INTEGER,
				revoked_at INTEGER)`);
    });
  }

  user(owner: string): UserRecord | undefined {
    return this.#members.user(owner);
  }

  userByEmail(email: string): UserRecord | undefined {
    return this.#members.byEmail(email);
  }

  listUsers(): Array<UserRecord> {
    return this.#members.list();
  }

  upsertUser(input: UpsertUserInput): UserRecord {
    return this.#members.upsert(input);
  }

  disableUser(owner: string): UserRecord | undefined {
    const now = Date.now();
    const disabled = this.#members.disable(owner, now);
    this.ctx.storage.sql.exec(
      "UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ?",
      now,
      owner,
    );
    this.ctx.storage.sql.exec(
      "UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ?",
      now,
      owner,
    );
    this.ctx.storage.sql.exec(
      "UPDATE pairing_codes SET used_at = COALESCE(used_at, ?) WHERE owner = ?",
      now,
      owner,
    );
    return disabled;
  }

  /** How a new agent is shared when nobody says. */
  defaultSharing(): Sharing {
    // agent-default (not a user rule): 2026-12-26 — nothing is shared until an admin chooses so.
    return parseSharing(this.ctx.storage.kv.get("defaultSharing")) ?? "private";
  }

  setDefaultSharing(sharing: Sharing): void {
    this.ctx.storage.kv.put("defaultSharing", sharing);
  }

  addSharer(owner: string): void {
    this.#members.addSharer(owner);
  }

  sharers(except: string): Array<string> {
    return this.#members.sharers(except);
  }

  /** Whether the page of `owner` records what happens in it, for their agents to read. */
  recordsUse(owner: string): boolean {
    // user-rule: 2026-12-30 — "put as much telemetry on my app usage as you’d like behind a flag (and turn it on for me)"
    return this.ctx.storage.kv.get<boolean>(`recordsUse/${owner}`) ?? owner === this.env.OWNER;
  }

  setRecordsUse(owner: string, isOn: boolean): void {
    this.ctx.storage.kv.put(`recordsUse/${owner}`, isOn);
  }

  /** Sharers, default sharing, workspace members and whether `except`'s page records in one call for the web page. */
  pageInfo(except: string) {
    return {
      sharers: this.#members.sharers(except),
      sharing: this.defaultSharing(),
      members: this.#members.list(),
      recordsUse: this.recordsUse(except),
    };
  }

  createToken(owner: string, label: string): CreatedTokenResult | undefined {
    const user = this.user(owner);
    if (user === undefined || user.disabledAt !== undefined) {
      return undefined;
    }
    const id = crypto.randomUUID().slice(0, 12);
    const token = generateBearerToken("ca");
    const tokenHash = createHash("sha256").update(token).digest("hex");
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

  revokeToken(id: string, actorOwner: string, isAdmin: boolean): TokenRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<TokenSqlRow>(
        "SELECT id, owner, label, created_at, revoked_at, last_used_at FROM tokens WHERE id = ?",
        id,
      )
      .toArray()[0];
    if (row === undefined || (!isAdmin && row.owner !== actorOwner)) {
      return undefined;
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
    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<{ id: string; owner: string; role: string; last_used_at: number | null }>(
        `SELECT t.id, t.owner, u.role, t.last_used_at
         FROM tokens t
         JOIN users u ON u.owner = t.owner
         WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.disabled_at IS NULL`,
        tokenHash,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    if (row.last_used_at === null || now - row.last_used_at > 60_000) {
      this.ctx.storage.sql.exec("UPDATE tokens SET last_used_at = ? WHERE id = ?", now, row.id);
    }
    return {
      owner: row.owner,
      role: row.role === "admin" ? "admin" : "member",
      tokenId: row.id,
    };
  }

  /** Resolves a linked user and, for a new task, claims its thread before any owner can start work. */
  resolveSlackUser(
    slackUserId: string,
    thread?: SlackThreadTarget & { claim: boolean },
  ): AuthPrincipal | undefined {
    const row = this.ctx.storage.sql
      .exec<{ owner: string; role: string }>(
        "SELECT owner, role FROM users WHERE slack_user_id = ? AND disabled_at IS NULL",
        slackUserId,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    if (thread !== undefined) {
      const { channel, threadTs, claim } = thread;
      const owner = this.#slackThreadOwner(channel, threadTs);
      if (owner !== undefined && owner !== row.owner) {
        return undefined;
      }
      if (owner === undefined && claim) {
        this.bindSlackThreadOwner(channel, threadTs, row.owner);
      }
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
      "INSERT OR IGNORE INTO oauth_states (state, owner, created_at) VALUES (?, ?, ?)",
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

  #slackThreadOwner(channel: string, threadTs: string): string | undefined {
    const row = this.ctx.storage.sql
      .exec<{ owner: string }>(
        "SELECT owner FROM slack_thread_owners WHERE channel = ? AND thread_ts = ?",
        channel,
        threadTs,
      )
      .toArray()[0];
    return row?.owner;
  }

  addSaid(agentId: string, messages: ReadonlyArray<Said>, isOwn?: boolean): void {
    this.#index().add(agentId, messages, isOwn);
  }

  searchSaid(text: string): Array<Found> {
    return this.#index().search(text, []).found;
  }

  searchThreads(text: string, own: ReadonlyArray<string>, mayCorrect: boolean): Search {
    const index = this.#index();
    index.setOwn(own);
    return index.search(text, undefined, mayCorrect);
  }

  /**
   * Searches using stored root-thread ownership when every indexed agent's ownership is known; returns undefined when
   * the caller must supply `own` via `searchThreads` once to backfill.
   */
  searchKnownThreads(text: string, mayCorrect: boolean): Search | undefined {
    const index = this.#index();
    return index.allOwnKnown() ? index.search(text, undefined, mayCorrect) : undefined;
  }

  saidKnownSince(after?: number): SaidPage | undefined {
    const index = this.#index();
    return index.allOwnKnown() ? index.since(after) : undefined;
  }

  saidSince(after?: number, own?: ReadonlyArray<string>): SaidPage {
    const index = this.#index();
    if (own !== undefined) {
      index.setOwn(own);
    }
    return index.since(after);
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

  createPairingCode(owner: string, label = "browser"): CreatedPairingResult | undefined {
    const user = this.user(owner);
    if (user === undefined || user.disabledAt !== undefined) {
      return undefined;
    }
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM pairing_codes WHERE expires_at < ?", now);
    const id = crypto.randomUUID().slice(0, 12);
    const token = generatePairingToken();
    const backupCode = generateBackupCode();
    const normalized = normalizeBackupCode(backupCode);
    if (normalized === undefined) {
      throw new Error("Failed to generate backup code");
    }
    const cleanLabel = sanitizeSessionLabel(label);
    const expiresAt = now + PAIR_TTL_MS;
    this.ctx.storage.sql.exec(
      `INSERT INTO pairing_codes (id, owner, label, token_hash, code_hash, code_prefix, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      owner,
      cleanLabel,
      sha256Hex(token),
      sha256Hex(normalized),
      normalized.slice(0, 2),
      now,
      expiresAt,
    );
    return { id, owner, token, backupCode, createdAt: now, expiresAt };
  }

  redeemPairingCode(input: {
    token?: string;
    backupCode?: string;
    label?: string;
  }): RedeemPairingResult {
    const now = Date.now();
    let row: PairingSqlRow | undefined;
    let byCode = false;
    if (input.token !== undefined && input.token !== "") {
      row = this.ctx.storage.sql
        .exec<PairingSqlRow>(
          `SELECT id, owner, label, expires_at, used_at, attempts
           FROM pairing_codes WHERE token_hash = ?`,
          sha256Hex(input.token),
        )
        .toArray()[0];
    } else if (input.backupCode !== undefined && input.backupCode !== "") {
      byCode = true;
      const normalized = normalizeBackupCode(input.backupCode);
      if (normalized === undefined) {
        return {
          ok: false,
          error: "That pairing code wasn’t recognized. Run `cloud-agents pair` for a fresh one.",
        };
      }
      row = this.ctx.storage.sql
        .exec<PairingSqlRow>(
          `SELECT id, owner, label, expires_at, used_at, attempts
           FROM pairing_codes WHERE code_hash = ?`,
          sha256Hex(normalized),
        )
        .toArray()[0];
      if (row === undefined) {
        this.ctx.storage.sql.exec(
          `UPDATE pairing_codes
           SET attempts = attempts + 1
           WHERE used_at IS NULL AND expires_at > ? AND code_prefix = ?`,
          now,
          normalized.slice(0, 2),
        );
        return {
          ok: false,
          error: "That pairing code wasn’t recognized. Run `cloud-agents pair` for a fresh one.",
        };
      }
    }
    if (row === undefined) {
      return {
        ok: false,
        error: "That pairing link wasn’t recognized. Run `cloud-agents pair` for a fresh one.",
      };
    }
    if (byCode && row.attempts >= PAIR_MAX_ATTEMPTS) {
      return {
        ok: false,
        error: "Too many incorrect codes. Run `cloud-agents pair` again for a fresh code.",
      };
    }
    if (row.used_at !== null) {
      return {
        ok: false,
        error: "This pairing code was already used. Run `cloud-agents pair` for a new one.",
      };
    }
    if (row.expires_at <= now) {
      return {
        ok: false,
        error: "This pairing code expired. Run `cloud-agents pair` for a new one.",
      };
    }
    const user = this.user(row.owner);
    if (user === undefined || user.disabledAt !== undefined) {
      return { ok: false, error: "This account is disabled." };
    }
    this.ctx.storage.sql.exec("UPDATE pairing_codes SET used_at = ? WHERE id = ?", now, row.id);
    const sessionId = crypto.randomUUID().slice(0, 12);
    const sessionToken = generateSessionToken();
    const sessionLabel = sanitizeSessionLabel(input.label?.trim() ? input.label : row.label);
    const expiresAt = now + WEB_SESSION_TTL_MS;
    this.ctx.storage.sql.exec(
      `INSERT INTO web_sessions (id, owner, label, token_hash, created_at, expires_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      sessionId,
      row.owner,
      sessionLabel,
      sha256Hex(sessionToken),
      now,
      expiresAt,
      now,
    );
    return {
      ok: true,
      token: sessionToken,
      session: {
        id: sessionId,
        owner: row.owner,
        label: sessionLabel,
        createdAt: now,
        expiresAt,
        lastUsedAt: now,
      },
    };
  }

  resolveWebSession(rawToken: string): ResolvedWebSession | undefined {
    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<{
        id: string;
        owner: string;
        role: string;
        expires_at: number;
        last_used_at: number | null;
      }>(
        `SELECT s.id, s.owner, u.role, s.expires_at, s.last_used_at
         FROM web_sessions s
         JOIN users u ON u.owner = s.owner
         WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL`,
        sha256Hex(rawToken),
        now,
      )
      .toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    if (row.last_used_at === null || now - row.last_used_at > 60_000) {
      this.ctx.storage.sql.exec(
        "UPDATE web_sessions SET last_used_at = ? WHERE id = ?",
        now,
        row.id,
      );
    }
    return {
      owner: row.owner,
      role: row.role === "admin" ? "admin" : "member",
      sessionId: row.id,
      sessionExpiresAt: row.expires_at,
    };
  }

  /** Whether a paired browser session is still unrevoked, unexpired, and belongs to an active user. */
  isWebSessionActive(id: string): boolean {
    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<{ id: string }>(
        `SELECT s.id
         FROM web_sessions s
         JOIN users u ON u.owner = s.owner
         WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL`,
        id,
        now,
      )
      .toArray()[0];
    return row !== undefined;
  }

  listWebSessions(owner?: string): Array<WebSessionRecord> {
    const rows =
      owner !== undefined
        ? this.ctx.storage.sql
            .exec<WebSessionSqlRow>(
              `SELECT id, owner, label, created_at, expires_at, last_used_at, revoked_at
               FROM web_sessions WHERE owner = ? ORDER BY created_at DESC`,
              owner,
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<WebSessionSqlRow>(
              `SELECT id, owner, label, created_at, expires_at, last_used_at, revoked_at
               FROM web_sessions ORDER BY created_at DESC`,
            )
            .toArray();
    return rows.map(toWebSessionRecord);
  }

  revokeWebSession(id: string, actorOwner: string, isAdmin: boolean): WebSessionRecord | undefined {
    const row = this.ctx.storage.sql
      .exec<WebSessionSqlRow>(
        `SELECT id, owner, label, created_at, expires_at, last_used_at, revoked_at
         FROM web_sessions WHERE id = ?`,
        id,
      )
      .toArray()[0];
    if (row === undefined || (!isAdmin && row.owner !== actorOwner)) {
      return undefined;
    }
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
      now,
      id,
    );
    const updated = this.ctx.storage.sql
      .exec<WebSessionSqlRow>(
        `SELECT id, owner, label, created_at, expires_at, last_used_at, revoked_at
         FROM web_sessions WHERE id = ?`,
        id,
      )
      .toArray()[0];
    return toWebSessionRecord(updated ?? row);
  }

  revokeAllWebSessions(owner: string): number {
    const now = Date.now();
    const active = this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM web_sessions WHERE owner = ? AND revoked_at IS NULL AND expires_at > ?",
        owner,
        now,
      )
      .toArray()[0]?.count;
    this.ctx.storage.sql.exec(
      "UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE owner = ?",
      now,
      owner,
    );
    this.ctx.storage.sql.exec(
      "UPDATE pairing_codes SET used_at = COALESCE(used_at, ?) WHERE owner = ? AND used_at IS NULL",
      now,
      owner,
    );
    return active ?? 0;
  }
}

type PairingSqlRow = {
  id: string;
  owner: string;
  label: string;
  expires_at: number;
  used_at: number | null;
  attempts: number;
};

type WebSessionSqlRow = {
  id: string;
  owner: string;
  label: string;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
};

function toWebSessionRecord(row: WebSessionSqlRow): WebSessionRecord {
  const record: WebSessionRecord = {
    id: row.id,
    owner: row.owner,
    label: row.label,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
  if (row.revoked_at !== null) {
    record.revokedAt = row.revoked_at;
  }
  if (row.last_used_at !== null) {
    record.lastUsedAt = row.last_used_at;
  }
  return record;
}

type TokenSqlRow = {
  id: string;
  owner: string;
  label: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
};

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
