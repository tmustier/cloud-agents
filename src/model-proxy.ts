/**
 * Lets a test copy ask Anthropic through this Worker, which adds the owner's sign-in on the way out. The copy gets only a
 * token that is good for a while and for so many requests: whoever uploads a copy decides what its code does with it.
 */
import { extractBearerToken, generateBearerToken, hashToken } from "./auth.ts";
import type { Sql } from "./sql.ts";

const ANTHROPIC = "https://api.anthropic.com";

// agent-default (not a user rule): 2026-12-30 — covers several live test runs of about 10 minutes and the fixes between them.
export const LENT_MS = 3 * 60 * 60_000;
// agent-default (not a user rule): 2026-12-30 — covers several live test runs, and ends a loop or a stolen token.
export const LENT_REQUESTS = 2000;

// pi-ai asks as a subscription's sign-in must only with a token that has "sk-ant-oat" in it.
const TOKEN_PREFIX = "cloud-agents-lent-sk-ant-oat";
/** `https://…/model-proxy/<owner>/api.anthropic.com`, as pi-ai uses message threads only with that host in the address. */
const PROXY = /^\/model-proxy\/([^/]+)\/api\.anthropic\.com(\/.*)$/;
const ENDPOINTS: ReadonlyMap<string, RegExp> = new Map([
  ["POST", /^\/v1\/messages(?:\/count_tokens)?$/],
  ["GET", /^\/v1\/models(?:\/[\w.-]+)?$/],
]);

/** Other sign-ins, and what Cloudflare adds about the caller. */
const HELD_BACK = /^(?:x-api-key|cookie|x-real-ip|x-forwarded-.*|cf-.*)$/;

/** Where a request through the proxy goes: whose sign-in it asks for, still encoded, and the path at Anthropic. */
export function proxiedModel({ pathname }: URL): { owner: string; path: string } | undefined {
  const [, owner, path] = PROXY.exec(pathname) ?? [];
  return owner === undefined || path === undefined ? undefined : { owner, path };
}

export const proxyAddress = (origin: string, owner: string): string =>
  `${origin}/model-proxy/${encodeURIComponent(owner)}/api.anthropic.com`;

/** The owner's own sign-in for one request. A test copy that lends in turn has it go on to `baseUrl`. */
export type ProxiedSignIn = { access: string; baseUrl?: string };
export type LentUse = ProxiedSignIn | { refusal: "ended" | "used-up" | "signed-out" };

const REFUSALS = {
  ended: "This lent sign-in has ended or was replaced. Call test_copy_login again.",
  "used-up": `This lent sign-in has made the ${LENT_REQUESTS} requests it is good for. Call test_copy_login again.`,
  "signed-out": "The service that lent this sign-in has no Anthropic subscription signed in.",
};

/** Anthropic's own form, which its clients read. */
const refuse = (status: number, type: string, message: string): Response =>
  Response.json({ type: "error", error: { type, message } }, { status });

/** Sends `request` on to `path` at Anthropic with the sign-in that `signInFor` gives for its token. */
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

/** The tokens lent to test copies, of which only hashes are kept. */
export class LentLogins {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS lent_logins (
      token_hash TEXT PRIMARY KEY, worker TEXT NOT NULL, until INTEGER NOT NULL,
      requests_left INTEGER NOT NULL)`);
  }

  /** A token for `worker`, whose earlier one stays good until `replace`. */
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

  /** Ends every other token of `worker`, once it has `token`. */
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

  /** Ends every token of `worker`. */
  revoke(worker: string): void {
    this.#sql.exec("DELETE FROM lent_logins WHERE worker = ?", worker);
  }

  /** Counts one request with `token`; says why when it may not be made. */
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
