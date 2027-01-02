import { extractBearerToken, generateBearerToken, hashToken } from "./auth.ts";
import type { Sql } from "./sql.ts";

const ANTHROPIC = "https://api.anthropic.com";

// agent-default (not a user rule): 2026-12-30 — covers several live test runs of about 10 minutes and the fixes between them.
export const LENT_MS = 3 * 60 * 60_000;
// agent-default (not a user rule): 2026-12-30 — covers several live test runs, and ends a loop or a stolen token.
export const LENT_REQUESTS = 2000;

// pi-ai asks as a subscription's sign-in must only with a token that has "sk-ant-oat" in it.
const TOKEN_PREFIX = "cloud-agents-lent-sk-ant-oat";
// `https://…/model-proxy/<owner>/api.anthropic.com`, as pi-ai uses message threads only with that host in the address.
const PROXY = /^\/model-proxy\/([^/]+)\/api\.anthropic\.com(\/.*)$/;
const ENDPOINTS: ReadonlyMap<string, RegExp> = new Map([
  ["POST", /^\/v1\/messages(?:\/count_tokens)?$/],
  ["GET", /^\/v1\/models(?:\/[\w.-]+)?$/],
]);

const HELD_BACK = /^(?:x-api-key|cookie|x-real-ip|x-forwarded-.*|cf-.*)$/;

export function proxiedModel({ pathname }: URL): { owner: string; path: string } | undefined {
  const [, owner, path] = PROXY.exec(pathname) ?? [];
  return owner === undefined || path === undefined ? undefined : { owner, path };
}

export const proxyAddress = (origin: string, owner: string): string =>
  `${origin}/model-proxy/${encodeURIComponent(owner)}/api.anthropic.com`;

export type ProxiedSignIn = { access: string; baseUrl?: string };
export type LentUse = ProxiedSignIn | { refusal: "ended" | "used-up" | "signed-out" };

const REFUSALS = {
  ended: "This lent sign-in has ended or was replaced. Call test_copy_login again.",
  "used-up": `This lent sign-in has made the ${LENT_REQUESTS} requests it is good for. Call test_copy_login again.`,
  "signed-out": "The service that lent this sign-in has no Anthropic subscription signed in.",
};

// Anthropic's own error form, which its clients read.
const refuse = (status: number, type: string, message: string): Response =>
  Response.json({ type: "error", error: { type, message } }, { status });

export async function proxyModel(
  request: Request,
  path: string,
  signInFor: (token: string) => Promise<LentUse>,
): Promise<Response> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === undefined || !token.startsWith(TOKEN_PREFIX)) {
    return refuse(401, "authentication_error", REFUSALS.ended);
  }
  if (ENDPOINTS.get(request.method)?.test(path) !== true) {
    return refuse(403, "permission_error", "A lent sign-in reaches only messages and models.");
  }
  const signIn = await signInFor(token);
  if ("refusal" in signIn) {
    const { refusal } = signIn;
    return refusal === "used-up"
      ? refuse(403, "permission_error", REFUSALS[refusal])
      : refuse(401, "authentication_error", REFUSALS[refusal]);
  }
  const url = `${signIn.baseUrl ?? ANTHROPIC}${path}${new URL(request.url).search}`;
  const forwarded = new Request(url, request);
  for (const name of request.headers.keys()) {
    if (HELD_BACK.test(name)) {
      forwarded.headers.delete(name);
    }
  }
  forwarded.headers.set("authorization", `Bearer ${signIn.access}`);
  // A redirect returns to the copy, so that the sign-in never follows one to another host.
  const answer = await fetch(forwarded, { redirect: "manual" });
  const answered = new Response(answer.body, answer);
  answered.headers.delete("set-cookie");
  return answered;
}

export class LentLogins {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS lent_logins (
      token_hash TEXT PRIMARY KEY, worker TEXT NOT NULL, until INTEGER NOT NULL,
      requests_left INTEGER NOT NULL)`);
  }

  async issue(worker: string, now: number): Promise<{ token: string; expires: number }> {
    this.#sql.exec("DELETE FROM lent_logins WHERE until <= ?", now);
    const token = generateBearerToken(TOKEN_PREFIX);
    const expires = now + LENT_MS;
    this.#sql.exec(
      "INSERT INTO lent_logins (token_hash, worker, until, requests_left) VALUES (?, ?, ?, ?)",
      await hashToken(token),
      worker,
      expires,
      LENT_REQUESTS,
    );
    return { token, expires };
  }

  async replace(worker: string, token: string): Promise<void> {
    this.#sql.exec(
      "DELETE FROM lent_logins WHERE worker = ? AND token_hash != ?",
      worker,
      await hashToken(token),
    );
  }

  async end(token: string): Promise<void> {
    this.#sql.exec("DELETE FROM lent_logins WHERE token_hash = ?", await hashToken(token));
  }

  revoke(worker: string): void {
    this.#sql.exec("DELETE FROM lent_logins WHERE worker = ?", worker);
  }

  async use(token: string, now: number): Promise<"ended" | "used-up" | undefined> {
    const hash = await hashToken(token);
    const [counted] = this.#sql
      .exec<{ worker: string }>(
        `UPDATE lent_logins SET requests_left = requests_left - 1
         WHERE token_hash = ? AND until > ? AND requests_left > 0 RETURNING worker`,
        hash,
        now,
      )
      .toArray();
    if (counted !== undefined) {
      return undefined;
    }
    const [known] = this.#sql
      .exec<{ worker: string }>(
        "SELECT worker FROM lent_logins WHERE token_hash = ? AND until > ?",
        hash,
        now,
      )
      .toArray();
    return known === undefined ? "ended" : "used-up";
  }
}
