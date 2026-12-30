import { rejects } from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect, it, vi } from "vite-plus/test";
import { parseJsonObject } from "../src/parse.ts";
import { Control, fake, temporaryState } from "./node-worker.ts";
import { ConnectorProxyPool } from "../src/connectors.ts";
import { fc } from "./property.ts";
import { approvalVersion, digest } from "../src/approvals.ts";
import { agentCatalog, gate, parseAddedConnector } from "../src/connector-policy.ts";

const access = fc.constantFrom("read", "write", "open");
const sends = fc.constantFrom(
  "send_mail",
  "send_email",
  "send_draft",
  "send_message",
  "reply",
  "forward",
);

it("mail writes keep their current gate across stale catalogs and misleading read hints", async () => {
  await fc.assert(
    fc.property(
      access,
      sends,
      fc.constantFrom("gmail", "superhuman"),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      (level, name, service, read, approve, custom) => {
        const built = parseAddedConnector("post", { service, access: level });
        const connector = custom
          ? parseAddedConnector("post", { url: built.url, access: level })
          : built;
        const old = {
          connector: connector.id,
          name,
          read,
          gate: approve ? ("approve" as const) : ("run" as const),
          inputSchemaJson: "{}",
          description: "",
        };
        const expected = level === "read" ? undefined : level === "write" ? "approve" : "run";
        expect(gate(connector, { name, annotations: { readOnlyHint: read } })).toBe(expected);
        expect(agentCatalog([old], [connector])).toEqual(
          expected === undefined ? [] : [{ ...old, gate: expected, read: false, mail: service }],
        );
      },
    ),
  );
});

it("a blocked tool stays out of the catalog even when described as a read", async () => {
  await fc.assert(
    fc.property(access, fc.boolean(), (level, readOnlyHint) => {
      const connector = parseAddedConnector("post", { service: "superhuman", access: level });
      for (const name of connector.blocked ?? []) {
        expect(gate(connector, { name, annotations: { readOnlyHint } })).toBeUndefined();
        expect(
          agentCatalog(
            [
              {
                connector: connector.id,
                name,
                description: "",
                inputSchemaJson: "{}",
                gate: "run",
                read: readOnlyHint,
              },
            ],
            [connector],
          ),
        ).toEqual([]);
      }
    }),
  );
});

const task = () => {
  const saved = new Map<string, unknown>();
  return fake<Parameters<typeof approvalVersion>[0]>({
    memo: async (name: string, candidate: unknown) => {
      if (candidate !== context && !saved.has(name)) {
        saved.set(name, candidate);
      }
      return saved.get(name);
    },
  });
};

it("a wake keeps the first preview but a new call binds its own tool, arguments and draft", async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.string(), async (draftId, subject) => {
      const tool = "post__send_draft";
      const args = { draftId };
      const first = task();
      const view = async () => ({ subject });
      const changed = async () => ({ subject: `${subject}!` });
      const card = await approvalVersion(first, context, tool, args, view);
      expect(card.draftJson).toBe(JSON.stringify({ subject }));
      expect(await approvalVersion(first, context, tool, args, changed)).toEqual(card);
      const versions = await Promise.all([
        approvalVersion(task(), context, tool, args, changed),
        approvalVersion(first, context, tool, { draftId: `${draftId}!` }, view),
        approvalVersion(first, context, "other__send_draft", args, view),
      ]);
      expect(new Set([card, ...versions].map((version) => version.key)).size).toBe(4);
    }),
  );
});

const step = fc.record({
  action: fc.constantFrom(
    "yes",
    "no",
    "write",
    "stop",
    "retry",
    "close",
    "claim",
    "wrong connection",
    "expire",
    "restart",
    "legacy",
  ),
  index: fc.integer({ min: 0, max: 3 }),
});

it("only the first decision on the exact call can authorise one send across retries and restarts", async () => {
  const start = 1_800_000_000_000;
  const clock = vi.spyOn(Date, "now");
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.string(),
        fc.array(step, { minLength: 1, maxLength: 24 }),
        async (subject, steps) => {
          clock.mockReturnValue(start);
          using state = temporaryState("control");
          const env = fake<Env>({
            OWNER: "ada",
            TIME_ZONE: "UTC",
            DOMAIN: "",
            PORTAL_DOMAIN: "",
            API_TOKEN: "test",
          });
          let control = new Control(state, env);
          const tool = "post__send_draft";
          const argumentsJson = JSON.stringify({ draftId: "d" });
          const calls = await Promise.all(
            ["a", "b", "a", "a"].map(async (agentId, i) => {
              const draftJson = JSON.stringify({
                connection: "post",
                isOwnSend: true,
                subject: i === 3 ? `${subject}!` : subject,
              });
              const key = await digest(tool, `${argumentsJson}\n${draftJson}`);
              const ask = {
                tool,
                argumentsJson,
                draftJson,
                owner: "ada",
                requester: "ada",
                taskId: i === 2 ? "2" : "1",
                key,
                until: start + 100,
              };
              await control.requestApproval(agentId, ask);
              return {
                agentId,
                ...ask,
                allowed: undefined as boolean | undefined,
                withdrawn: false,
                delivered: false,
                claimed: false,
              };
            }),
          );
          const live = (call: (typeof calls)[number]) => !call.withdrawn && Date.now() < call.until;
          const claim = (call: (typeof calls)[number]) => {
            const ok = live(call) && call.allowed === true && !call.claimed;
            expect(control.claimSend("post", call)).toBe(ok);
            call.claimed ||= ok;
          };
          for (const { action, index } of steps) {
            const call = calls[index];
            if (!call) {
              throw new Error("unknown call");
            }
            const { agentId, taskId, key } = call;
            switch (action) {
              case "yes":
              case "no":
              case "legacy": {
                const allow = action !== "no";
                const legacy = action === "legacy";
                const unique = !legacy || calls.filter((c) => c.key === key).length === 1;
                const ok =
                  unique &&
                  live(call) &&
                  !call.delivered &&
                  (call.allowed === undefined || call.allowed === allow);
                const result = control.decide(key, allow, undefined, legacy ? undefined : call);
                expect("conflict" in result).toBe(!ok);
                if (ok) {
                  call.allowed = allow;
                }
                break;
              }
              case "write":
                control.overtakeApprovals(agentId);
                for (const c of calls) {
                  if (c.agentId === agentId && live(c)) {
                    c.allowed ??= false;
                  }
                }
                break;
              case "stop":
                control.withdrawApprovals(agentId, [taskId], "stopped");
                for (const c of calls) {
                  if (
                    c.agentId === agentId &&
                    c.taskId === taskId &&
                    c.allowed === undefined &&
                    live(c)
                  ) {
                    c.withdrawn = true;
                  }
                }
                break;
              case "close":
                if (call.allowed !== undefined && !call.delivered) {
                  control.closeUndelivered(agentId, taskId, key);
                  call.withdrawn = true;
                }
                break;
              case "retry":
                if (live(call)) {
                  expect((await control.requestApproval(agentId, call))?.allow).toBe(call.allowed);
                  call.delivered = call.allowed !== undefined;
                }
                break;
              case "expire":
                clock.mockReturnValue(call.until);
                break;
              case "restart":
                control = new Control(state, env);
                break;
              case "wrong connection":
                expect(control.claimSend("other", call)).toBe(false);
                break;
              case "claim":
                claim(call);
                break;
            }
          }
          for (const call of calls) {
            expect(control.approvedCard(call.agentId, call.taskId, call.key)).toEqual(
              live(call) && call.allowed ? { draftJson: call.draftJson } : undefined,
            );
            claim(call);
            claim(call);
          }
        },
      ),
    );
  } finally {
    clock.mockRestore();
  }
});

it("a lost reply retries reads but never replays a write", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.constantFrom("drop", "server error", "bad json"),
      fc.string(),
      async (read, failure, subject) => {
        const calls: Array<unknown> = [];
        const connector = parseAddedConnector("post", { url: "https://example.test/mcp" });
        const proxy = fake<Fetcher>({
          fetch: async (request: Request) => {
            if (request.method !== "POST") {
              return new Response(null, { status: 405 });
            }
            const { id, method, params } = parseJsonObject(await request.text());
            const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
            if (method === "initialize") {
              return reply({
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "example", version: "1" },
              });
            }
            if (method !== "tools/call") {
              return new Response(null, { status: 202 });
            }
            calls.push(params);
            if (calls.length === 1) {
              if (failure === "drop") {
                throw new Error("reply lost");
              }
              if (failure === "bad json") {
                return new Response("{", { headers: { "Content-Type": "application/json" } });
              }
              return new Response(null, { status: 503 });
            }
            return reply({ content: [{ type: "text", text: "ok" }] });
          },
        });
        const pool = new ConnectorProxyPool(
          () => proxy,
          async () => connector,
        );
        const name = read ? "get_item" : "update_item";
        const args = { subject };
        const result = pool.call(connector.id, name, args, { retryable: read });
        if (read) {
          expect(await result).toMatchObject({ isError: false });
        } else {
          await rejects(result);
        }
        expect(calls).toHaveLength(read ? 2 : 1);
        for (const call of calls) {
          expect(call).toMatchObject({ name, arguments: args });
        }
      },
    ),
  );
});
