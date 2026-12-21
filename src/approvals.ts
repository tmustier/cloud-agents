import { defineExtension, defineSignal, hook, ToolTask } from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { isJsonObject } from "./parse";

/** The owner's decision for a gated tool call, keyed by the digest of tool name and arguments. */
export const Approval = defineSignal({
  name: "approvals.decision",
  version: 1,
  schema: obj({ allow: bool(), reason: opt(str()) }),
});

// agent-default (not a user rule): 2026-12-09 — how long a gated call waits before expiring.
const WAIT_MS = 24 * 60 * 60 * 1000;

export type ApprovalDecision = {
  allow: boolean;
  reason?: string;
  at: number;
};

export type ApprovalAsk = {
  owner: string;
  requester: string;
  taskId: string;
  key: string;
  tool: string;
  argumentsJson: string;
  until: number;
};

/**
 * Parks gated tool calls until the owner approves or refuses those exact arguments, or the wait expires.
 */
export function approvalExtension(
  gated: ReadonlySet<string>,
  identity: () => Promise<{ owner: string; requester: string }>,
  ask: (request: ApprovalAsk) => Promise<ApprovalDecision | undefined>,
) {
  return defineExtension({
    name: "approvals",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (!gated.has(call.name)) {
            return undefined;
          }
          const args: JsonObject = isJsonObject(call.arguments) ? call.arguments : {};
          const argumentsJson = JSON.stringify(args);
          const key = await digest(call.name, argumentsJson);
          const until = await api.memo(`approvals.until.${key}`, api.now() + WAIT_MS, context);
          const state = await api.readSignal(Approval, key, context);
          if (state === undefined) {
            const { owner, requester } = await identity();
            // Runs again on every wake; Control deduplicates by (agent_id, task_id, key) and returns any committed decision.
            const existing = await ask({
              owner,
              requester,
              taskId: String(api.taskId),
              key,
              tool: call.name,
              argumentsJson,
              until,
            });
            if (existing !== undefined) {
              return existing.allow
                ? undefined
                : {
                    block: `Your owner refused this, so it was not run${existing.reason ? `. Their reason: ${existing.reason}` : "."}`,
                  };
            }
            return { sleep: { signals: [Approval.key(key)], until } };
          }
          if (state.kind === "expired") {
            return { block: "Your owner did not approve this within a day, so it was not run." };
          }
          if (state.value.allow) {
            return undefined;
          }
          return {
            block: `Your owner refused this, so it was not run${state.value.reason ? `. Their reason: ${state.value.reason}` : "."}`,
          };
        },
      }),
    ],
  });
}

async function digest(name: string, argumentsJson: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${name}\n${argumentsJson}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}
