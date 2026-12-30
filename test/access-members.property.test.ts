import { expect, it, vi } from "vite-plus/test";
import { pagePrincipal } from "../src/access.ts";
import { hashToken } from "../src/auth.ts";
import type { UserRole } from "../src/auth.ts";
import type { CreatedTokenResult } from "../src/directory.ts";
import { routes } from "./access-routes.ts";
import { Directory, fake, temporaryState, objects, worker } from "./node-worker.ts";
import { fc } from "./property.ts";

const env = fake<Env>({ OWNER: "ada", API_TOKEN: "test-bootstrap", PORTAL_DOMAIN: "" });
const api = (token: string, method: string, path: string, body?: unknown) =>
  worker.fetch(
    new Request(new URL(path, "https://agents.example"), {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    fake<ExecutionContext>({}),
  );

const byName = (a: { owner: string }, b: { owner: string }) => a.owner.localeCompare(b.owner);
const actor = fc.constantFrom("ada", "bob", "cy");
const target = fc.constantFrom("ada", "bob", "cy", "deb");
const edit = fc.record({
  action: fc.constantFrom("edit", "enable"),
  actor,
  target,
  role: fc.constantFrom("member", "admin"),
});
const change = fc.oneof(
  edit,
  fc.record({ action: fc.constantFrom("disable", "issue", "list"), actor, target }),
  fc.record({ action: fc.constant("revoke"), actor, index: fc.nat(5) }),
  fc.constant({ action: "restart" } as const),
);

type User = { role: UserRole; active: boolean };
type Key = { owner: string; id: string; token: string; revoked: boolean };
const primary = "ada";
const email = (owner: string) => `${owner}@example.com`;

it("follows the current member and role, revokes disabled members' tokens, and shows each caller just their directory", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 10 }), async (changes) => {
      vi.clearAllMocks();
      using state = temporaryState("directory");
      const open = () => new Directory(state, env);
      let directory = open();
      objects.Directory.getByName.mockImplementation(() => directory);
      const users = new Map<string, User>();
      const keys: Array<Key> = [];
      const issue = async (token: string, owner: string, expected: number) => {
        const answer = await api(token, "POST", "/tokens", { owner: ` ${owner.toUpperCase()} ` });
        expect(answer.status).toBe(expected);
        if (answer.ok) {
          const made = await answer.json<CreatedTokenResult>();
          expect(made.record.owner).toBe(owner);
          keys.push({ owner, id: made.record.id, token: made.token, revoked: false });
        }
      };
      for (const owner of [primary, "bob", "cy"]) {
        const role = owner === "bob" ? "member" : "admin";
        directory.upsertUser({ owner, role, email: email(owner) });
        users.set(owner, { role, active: true });
        await issue(env.API_TOKEN, owner, 201);
      }
      const check = async (key: Key) => {
        const { token, owner, revoked, id } = key;
        const user = users.get(owner);
        const signedIn = user?.active && !revoked;
        const principal = await directory.resolveToken(token);
        expect(principal).toEqual(signedIn ? { owner, role: user.role, tokenId: id } : undefined);
        const workspace = await api(token, "GET", "/workspace");
        if (!signedIn) {
          expect(workspace.status).toBe(401);
          return;
        }
        const view = await workspace.json<{ members: Array<{ owner: string }> }>();
        const expected = Array.from(users).flatMap(([name, member]) => {
          const shown = { owner: name, displayName: name };
          if (user.role === "member") {
            return member.active ? [shown] : [];
          }
          return [
            {
              ...shown,
              email: email(name),
              role: member.role,
              primary: name === primary,
              disabled: !member.active,
            },
          ];
        });
        expect(view.members.sort(byName)).toEqual(expected.sort(byName));
      };
      for (const step of changes) {
        if (step.action === "restart") {
          directory = open();
          continue;
        }
        const key = keys.findLast(({ owner }) => owner === step.actor);
        if (!key) {
          throw new Error("Missing original token");
        }
        const user = users.get(key.owner);
        const allowed = !key.revoked && user?.active;
        const admin = user?.role === "admin";
        const refusal = !allowed ? 401 : !admin ? 403 : undefined;
        if (step.action === "revoke") {
          const chosen = keys[step.index];
          const response = await api(key.token, "DELETE", `/tokens/${chosen?.id ?? "unknown"}`);
          const status = !allowed
            ? 401
            : !chosen || (!admin && chosen.owner !== key.owner)
              ? 404
              : 200;
          expect(response.status).toBe(status);
          if (chosen && status === 200) {
            chosen.revoked = true;
          }
        } else {
          const { target } = step;
          const member = users.get(target);
          const forTarget = target === key.owner && allowed ? undefined : refusal;
          if (step.action === "issue") {
            await issue(key.token, target, forTarget ?? (member?.active ? 201 : 404));
          } else if (step.action === "list") {
            const response = await api(key.token, "GET", `/tokens?owner=${target}`);
            expect(response.status).toBe(forTarget ?? 200);
            if (response.ok) {
              const records = await response.json<Array<{ id: string; owner: string }>>();
              expect(new Set(records.map(({ id }) => id))).toEqual(
                new Set(keys.flatMap((k) => (k.owner === target ? [k.id] : []))),
              );
              for (const record of records) {
                expect(record.owner).toBe(target);
              }
            }
          } else if (step.action === "disable") {
            const response = await api(key.token, "DELETE", `/users/${target}`);
            expect(response.status).toBe(
              refusal ?? (target === primary ? 400 : member ? 200 : 404),
            );
            if (member && response.ok) {
              member.active = false;
              for (const old of keys) {
                if (old.owner === target) {
                  old.revoked = true;
                }
              }
            }
          } else if ("role" in step) {
            const keepDisabled = step.action === "edit";
            const response = await api(key.token, "POST", "/users", {
              owner: target,
              role: step.role,
              email: ` ${email(target).toUpperCase()} `,
              keepDisabled,
            });
            expect(response.status).toBe(refusal ?? 201);
            if (response.ok) {
              users.set(target, {
                role: target === primary ? "admin" : step.role,
                active: !keepDisabled || member?.active !== false,
              });
            }
          }
        }
        await check(key);
      }
      const records = await (await api(env.API_TOKEN, "GET", "/tokens")).text();
      const stored = JSON.stringify(state.storage.sql.exec("SELECT * FROM tokens").toArray());
      for (const key of keys) {
        expect(stored).not.toContain(key.token);
        expect(records).not.toContain(key.token);
        await check(key);
        const profile = await api(key.token, "GET", "/whoami");
        if (key.revoked) {
          expect(profile.status).toBe(401);
          continue;
        }
        const role = users.get(key.owner)?.role;
        expect(await profile.json()).toMatchObject({
          owner: key.owner,
          role,
          email: email(key.owner),
        });
        if (role === "member") {
          for (const route of routes) {
            if (route.need === "admin") {
              const forbidden = await api(key.token, route.method, route.path);
              expect(forbidden.status, route.path).toBe(403);
            }
          }
        }
      }
      for (const [owner, { role, active }] of users) {
        const who = pagePrincipal(
          email(owner),
          directory.userByEmail(email(owner)),
          { emails: new Set([email(owner)]) },
          primary,
        );
        expect(who).toEqual(active ? { owner, role } : undefined);
      }
    }),
    {
      examples: [
        [
          [
            { action: "disable", actor: "cy", target: "bob" },
            { action: "edit", actor: "ada", target: "bob", role: "admin" },
            { action: "issue", actor: "ada", target: "bob" },
            { action: "enable", actor: "ada", target: "bob", role: "member" },
          ],
        ],
        [
          [
            { action: "revoke", actor: "bob", index: 0 },
            { action: "revoke", actor: "bob", index: 5 },
          ],
        ],
        [
          [
            { action: "issue", actor: "ada", target: "deb" },
            { action: "disable", actor: "ada", target: "deb" },
          ],
        ],
      ],
    },
  );
});

it("a disabled member has no outstanding token, including one still being issued", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.string(), { minLength: 1, maxLength: 4 }),
      fc.boolean(),
      async (labels, issuedFirst) => {
        using storage = temporaryState("directory");
        const directory = new Directory(storage, env);
        directory.upsertUser({ owner: "bob" });
        const pending = Promise.all(
          labels.map((label) => Promise.resolve(directory.createToken("bob", label))),
        );
        if (issuedFirst) {
          await pending;
        }
        directory.disableUser("bob");
        await pending;
        const after = new Directory(storage, env);
        after.upsertUser({ owner: "bob" });
        expect(after.listTokens("bob").filter(({ revokedAt }) => revokedAt === undefined)).toEqual(
          [],
        );
      },
    ),
  );
});

it("pairing a runner stays with its owner, rejects disabled users and leaves a namesake in another account alone", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[a-z]{1,8}$/),
      fc.boolean(),
      async (runnerId, revokeFirst) => {
        using state = temporaryState("directory");
        const directory = new Directory(state, env);
        const pair = async (owner: string, device: string) =>
          directory.registerRunnerToken(owner, runnerId, await hashToken(device));
        directory.upsertUser({ owner: "bob" });
        await pair("ada", "primary-pair");
        await pair("bob", "old-pair");
        expect(await directory.resolveRunnerToken("old-pair")).toEqual({ owner: "bob", runnerId });
        if (revokeFirst) {
          directory.revokeRunnerToken("bob", runnerId);
        }
        directory.disableUser("bob");
        const reopened = new Directory(state, env);
        expect(await reopened.resolveRunnerToken("old-pair")).toBeUndefined();
        expect(await reopened.resolveRunnerToken("primary-pair")).toEqual({
          owner: "ada",
          runnerId,
        });
        reopened.upsertUser({ owner: "bob" });
        if (revokeFirst) {
          expect(await reopened.resolveRunnerToken("old-pair")).toBeUndefined();
        }
        reopened.registerRunnerToken("bob", runnerId, await hashToken("new-pair"));
        expect(await reopened.resolveRunnerToken("old-pair")).toBeUndefined();
        expect(await reopened.resolveRunnerToken("new-pair")).toEqual({ owner: "bob", runnerId });
        expect(await reopened.resolveRunnerToken("primary-pair")).toEqual({
          owner: "ada",
          runnerId,
        });
      },
    ),
  );
});
