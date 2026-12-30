import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { LENT_MS, LentLogins, proxyModel, proxyAddress, proxiedModel } from "../src/model-proxy.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("replacement, revocation, expiry and concurrent use consume only the right copy’s allowance", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.nat(4),
      fc.integer({ min: 1, max: 7 }),
      fc.constantFrom("replace", "end", "revoke"),
      fc.constantFrom(0, LENT_MS - 1, LENT_MS),
      async (budget, count, action, age) => {
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          const loans = new LentLogins(sql);
          const first = await loans.issue("copy", 0);
          const other = await loans.issue("other", 1);
          const next = await loans.issue("copy", 1);
          const stored = JSON.stringify(sql.exec("SELECT * FROM lent_logins").toArray());
          for (const { token } of [first, other, next]) {
            expect(stored).not.toContain(token);
          }
          sql.exec("UPDATE lent_logins SET requests_left = ?", budget);
          if (action === "replace") {
            await loans.replace("copy", next.token);
          }
          if (action === "end") {
            await loans.end(next.token);
          }
          if (action === "revoke") {
            loans.revoke("copy");
          }
          const batch = async (token: string, active: boolean) => {
            const answers = await Promise.all(
              Array.from({ length: count }, () => loans.use(token, age + 1)),
            );
            const allowed = active ? Math.min(budget, count) : 0;
            expect(answers.filter((result) => result === undefined)).toHaveLength(allowed);
            expect(
              answers.filter((result) => result === (active ? "used-up" : "ended")),
            ).toHaveLength(count - allowed);
          };
          await Promise.all([
            batch(first.token, action === "end" && age + 1 < LENT_MS),
            batch(next.token, action === "replace" && age < LENT_MS),
            batch(other.token, age < LENT_MS),
          ]);
        } finally {
          db.close();
        }
      },
    ),
  );
});

it("a lent login forwards only model reads and message calls, with the lender’s sign-in and no cookies", async () => {
  const sent: Array<Request> = [];
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    sent.push(new Request(request, init));
    return new Response(null, {
      status: 307,
      headers: { location: "https://other.test", "set-cookie": "private-cookie" },
    });
  });
  const address = proxyAddress("https://lender.test", "ada");
  const token = "cloud-agents-lent-sk-ant-oat_mock";
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[a-z][a-z0-9_-]{0,10}$/),
      fc.constantFrom("GET", "POST", "DELETE"),
      fc.constantFrom(
        "/v1/messages",
        "/v1/messages/count_tokens",
        "/v1/models",
        "/v1/files",
        "/v1/messages/batches",
      ),
      fc.boolean(),
      async (id, method, root, detail) => {
        const path = detail ? `${root}/model-${id}` : root;
        const url = new URL(`${address}${path}?beta=${id}`);
        const target = proxiedModel(url);
        expect(target).toEqual({ owner: "ada", path });
        const allowed =
          (method === "GET" && root === "/v1/models") ||
          (method === "POST" &&
            !detail &&
            (root === "/v1/messages" || root === "/v1/messages/count_tokens"));
        const request = new Request(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            cookie: "private",
            "x-api-key": "private",
            [`cf-${id}`]: "private",
            [`x-forwarded-${id}`]: "private",
            "anthropic-beta": id,
          },
        });
        sent.length = 0;
        const used: Array<string> = [];
        const response = await proxyModel(request, path, async (key) => {
          used.push(key);
          return { access: "lender", baseUrl: "https://provider.test" };
        });
        expect(used).toEqual(allowed ? [token] : []);
        expect(response.status).toBe(allowed ? 307 : 403);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(sent).toHaveLength(allowed ? 1 : 0);
        if (allowed) {
          expect(sent[0]?.url).toBe(`https://provider.test${path}?beta=${id}`);
          expect(sent[0]?.redirect).toBe("manual");
          expect(Object.fromEntries(sent[0]?.headers ?? [])).toEqual({
            authorization: "Bearer lender",
            "anthropic-beta": id,
          });
        }
      },
    ),
  );
});
