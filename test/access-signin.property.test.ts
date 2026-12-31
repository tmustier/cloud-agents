import { expect, it } from "vite-plus/test";
import { Logins } from "../src/logins.ts";
import {
  answerPortal,
  entrance,
  insidePort,
  portalOrigin,
  portalSettings,
} from "../src/portals.ts";
import { routeToOwner } from "../src/webhook-routing.ts";
import { fc } from "./property.ts";

const lifetime = 20 * 60 * 1000;
it("answers only the current sign-in and only until its deadline, even without polling", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          provider: fc.constantFrom("alpha", "beta", "__proto__"),
          replace: fc.boolean(),
          cancel: fc.boolean(),
          elapsed: fc.constantFrom(0, lifetime, lifetime + 1),
          secret: fc.uuid(),
        }),
        { minLength: 1, maxLength: 6 },
      ),
      async (starts) => {
        let now = 0;
        const saved: Array<string> = [];
        const logins = new Logins(
          async (provider, { prompt }) => {
            const answer = await prompt({ type: "secret", message: "Key" });
            saved.push(`${provider}:${answer}`);
          },
          () => now,
        );
        const expected: Array<string> = [];
        for (const { provider, replace, cancel, elapsed, secret } of starts) {
          const first = await logins.start(provider);
          const current = replace ? await logins.start(provider) : first;
          if (replace) {
            expect(await logins.answer(first.id, secret)).toBeUndefined();
          }
          if (cancel) {
            logins.cancel(current.id);
          }
          now += elapsed;
          const result = await logins.answer(current.id, secret);
          if (!cancel && elapsed <= lifetime) {
            expected.push(`${provider}:${secret}`);
            expect(result?.state).toBe("done");
            expect(JSON.stringify(result)).not.toContain(secret);
          } else {
            expect(result).toBeUndefined();
          }
          expect(await logins.answer(current.id, "again")).toEqual(result);
          expect(saved).toEqual(expected);
        }
      },
    ),
  );
});

it("a provider can explain a refusal without repeating keys and codes in sign-in messages", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), fc.uuid(), fc.boolean(), async (key, code, quoted) => {
      const received: Array<string> = [];
      const logins = new Logins(async (_, { prompt, notify }) => {
        const first = await prompt({ type: "secret", message: "Key" });
        received.push(first);
        notify({ type: "progress", message: `Checking ${first}` });
        const second = await prompt({
          type: "manual_code",
          message: `Code for ${first}`,
          placeholder: `Issued to ${first}`,
        });
        received.push(second);
        const refusal = `Not accepted: ${second}, ${first}`;
        throw new Error(quoted ? JSON.stringify({ error_description: refusal }) : refusal);
      });
      const { id } = await logins.start("service");
      try {
        const next = await logins.answer(id, key);
        expect(next?.state).toBe("waiting");
        if (next?.state === "waiting") {
          expect(next.ask?.message).toContain("Code for");
        }
        expect(JSON.stringify(next)).not.toContain(key);
        const failed = await logins.answer(id, code);
        expect(failed?.state).toBe("failed");
        if (failed?.state === "failed") {
          expect(failed.error).toContain("Not accepted");
        }
        expect(logins.step(id)).toEqual(failed);
        expect(JSON.stringify(failed)).not.toContain(key);
        expect(JSON.stringify(failed)).not.toContain(code);
        expect(received).toEqual([key, code]);
      } finally {
        logins.cancel(id);
      }
    }),
  );
});

it("ending an earlier prompt cannot withdraw a later question", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.string(), { minLength: 2, maxLength: 8 }),
      fc.nat(),
      async (answers, at) => {
        const prompts = answers.map(() => new AbortController());
        const seen: Array<string> = [];
        const logins = new Logins(async (_, { prompt }) => {
          for (const [i, controller] of prompts.entries()) {
            seen.push(
              await prompt({ type: "text", message: `Step ${i}`, signal: controller.signal }),
            );
          }
        });
        const { id } = await logins.start("service");
        try {
          for (const [i, answer] of answers.entries()) {
            if (i > 0) {
              prompts[at % i]?.abort();
            }
            const current = logins.step(id);
            expect(current?.state).toBe("waiting");
            if (current?.state === "waiting") {
              expect(current.ask?.message).toBe(`Step ${i}`);
            }
            await logins.answer(id, answer);
          }
          expect(seen).toEqual(answers);
        } finally {
          logins.cancel(id);
        }
      },
    ),
  );
});

it("only the exact deployment owner or an active matching directory entry receives a webhook", async () => {
  const owner = fc.stringMatching(/^[a-z][a-z0-9._-]{0,12}$/).map((s) => `u${s}`);
  await fc.assert(
    fc.asyncProperty(
      owner,
      fc.constantFrom("active", "disabled", "absent", "different"),
      fc.string(),
      async (member, status, suffix) => {
        const admin = "admin";
        for (const [segment, target] of [
          ["%61dmin", admin],
          [member, member],
          [member.replace(/^u/, "%75"), member],
          [member.toUpperCase(), undefined],
          [`${member}%2F${suffix}`, undefined],
          ["control", undefined],
          ["%", undefined],
        ] as const) {
          const lookedUp: Array<string> = [];
          const sent: Array<string> = [];
          const reply = new Response(null, { status: 202 });
          const result = await routeToOwner(
            segment,
            admin,
            async (name) => {
              lookedUp.push(name);
              if (status === "absent") {
                return undefined;
              }
              return {
                owner: status === "different" ? admin : name,
                ...(status === "disabled" && { disabledAt: 0 }),
              };
            },
            async (name) => {
              sent.push(name);
              return reply;
            },
          );
          expect(lookedUp).toEqual(target === member ? [member] : []);
          const accepted = target === admin || (target === member && status === "active");
          expect(sent).toEqual(accepted ? [target] : []);
          if (accepted) {
            expect(result).toBe(reply);
          } else {
            expect(result.status).toBe(401);
          }
        }
      },
    ),
  );
});

const reject = async (): Promise<Response> => {
  throw new Error("unexpected app request");
};

it("portal tickets and sessions stay with one app; only app credentials reach it", async () => {
  const settings = await portalSettings({
    DOMAIN: "page.example",
    PORTAL_DOMAIN: "apps.example",
    API_TOKEN: "service-secret",
  });
  if (!settings) {
    throw new Error("missing settings");
  }
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.oneof(fc.constantFrom(1, 80, 443, 65_535), fc.integer({ min: 1, max: 65_535 })),
      fc.boolean(),
      fc.constantFrom("ca", "rnr", "gh", "service", "app"),
      fc.string(),
      async (agent, port, changeAgent, kind, path) => {
        const place = { agent, port };
        const origin = portalOrigin(place, settings.domain);
        const other = portalOrigin(
          changeAgent ? { agent: `a${agent}`, port } : { agent, port: (port % 65_535) + 1 },
          settings.domain,
        );
        const enter = new URL(await entrance(place, path, settings));
        const signed = await answerPortal(new Request(enter), settings, reject);
        expect(new URL(signed.headers.get("location") ?? "").origin).toBe(origin);
        const session = signed.headers.get("set-cookie")?.split(";")[0] ?? "";
        enter.searchParams.set("to", other);
        expect((await answerPortal(new Request(enter), settings, reject)).status).toBe(403);
        const forOther = session.replace(
          new URL(origin).hostname.split(".")[0] ?? "",
          new URL(other).hostname.split(".")[0] ?? "",
        );
        expect(
          (
            await answerPortal(
              new Request(other, { headers: { cookie: forOther } }),
              settings,
              reject,
            )
          ).status,
        ).toBe(401);
        expect(
          (
            await answerPortal(
              new Request(origin, { headers: { cookie: session, origin: other } }),
              settings,
              reject,
            )
          ).status,
        ).toBe(403);
        const token =
          kind === "service"
            ? settings.token
            : kind === "app"
              ? "app-key"
              : `${kind}_${"a".repeat(48)}`;
        const headers = {
          cookie: `CF_Authorization=private; ${session}; app=ok; ${forOther}`,
          authorization: `Bearer ${token}`,
          "cf-access-jwt-assertion": "private",
          "x-forwarded-for": "private",
        };
        const answer = await answerPortal(
          new Request(origin, { headers }),
          settings,
          async (target, request) => {
            expect(target).toEqual(place);
            expect(insidePort(new URL(request.url))).toBe(port);
            expect(request.headers.get("authorization")).toBe(
              kind === "app" ? "Bearer app-key" : null,
            );
            expect(request.headers.get("cookie")).toBe("app=ok");
            expect(JSON.stringify([...request.headers])).not.toContain("private");
            return new Response(null, { status: 204 });
          },
        );
        expect(answer.status).toBe(204);
      },
    ),
  );
});
