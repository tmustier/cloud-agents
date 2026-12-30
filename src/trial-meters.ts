import type { SandboxProvider } from "./sandbox-provider";
import { answerRows, containerUsd } from "./cloudflare-costs";
import { e2bHourly } from "./e2b-api";
import { isJsonObject } from "./parse";
import { sailboxAppId } from "./sailbox-api";
import { sailboxGroups } from "./sailbox-costs";
import type { SailUsage } from "./sailbox-costs";

type Agent = { provider: SandboxProvider; agentId: string; sandboxIds?: Array<string> };
/** UTC epoch milliseconds, [from,to). Sailbox resolves whole minutes. */
export type TrialMeterRequest = { from: number; to: number; agents: Array<Agent> };
/** Provider readings at list prices, not invoices. Missing data is null, not free time.
 * Complete means a reading for every requested machine, subject to provider ingestion lag. */
export type TrialMeterRow = Pick<Agent, "provider" | "agentId"> & {
  cost: number | null;
  complete: boolean;
  runningSeconds?: number;
  sailUsage?: SailUsage;
  problem?: string;
};
type Keys = { account: string } & Partial<Record<SandboxProvider, string>>;

function reading(
  { provider, agentId }: Agent,
  cost: number | null,
  problem?: string,
): TrialMeterRow {
  return {
    provider,
    agentId,
    cost,
    complete: cost !== null && !problem,
    ...(problem && { problem }),
  };
}

/** Run inside Control. Neither provider payloads nor exception text leave the reader. */
export async function trialMeters(
  request: TrialMeterRequest,
  keys: Keys,
  send: typeof fetch = fetch,
  now = Date.now(),
): Promise<Array<TrialMeterRow>> {
  const { from, to, agents } = request;
  const batches = await Promise.all(
    [...new Set(agents.map((a) => a.provider))].map(async (provider) => {
      const group = agents.filter((a) => a.provider === provider);
      const key = keys[provider];
      if (!key) {
        return group.map((a) => reading(a, null, "Missing meter credential"));
      }
      try {
        if (provider === "e2b") {
          return await e2b(group, from, to, key, send, now);
        }
        const costs = new Map<string, number>();
        const resources = new Map<string, SailUsage | undefined>();
        if (provider === "cloudflare") {
          await cloudflare(costs, from, to, keys.account, key, send);
        } else {
          const app = await sailboxAppId(key, send);
          for (const { key: id, nanos, usage } of await sailboxGroups(
            key,
            app,
            "name",
            from,
            to,
            send,
          )) {
            const prev = resources.get(id);
            if (!resources.has(id)) {
              resources.set(id, usage);
            } else if (prev && usage) {
              prev.runningSeconds += usage.runningSeconds;
              prev.cpuSeconds += usage.cpuSeconds;
              prev.memoryGiBSeconds += usage.memoryGiBSeconds;
              prev.diskGiBSeconds += usage.diskGiBSeconds;
              prev.memoryUsd += usage.memoryUsd;
              prev.cpuUsd += usage.cpuUsd;
              prev.diskUsd += usage.diskUsd;
            } else {
              resources.set(id, undefined);
            }
            costs.set(id, (costs.get(id) ?? 0) + nanos / 1e9);
          }
        }
        return group.map((agent) => {
          const cost = costs.get(agent.agentId);
          if (cost === undefined) {
            return reading(agent, null, "No attributed meter row yet");
          }
          const row = reading(
            agent,
            cost,
            provider === "sailbox" && (from % 60_000 || to % 60_000)
              ? "Sailbox resolves whole minutes only"
              : undefined,
          );
          const sailUsage = resources.get(agent.agentId);
          return sailUsage ? { ...row, runningSeconds: sailUsage.runningSeconds, sailUsage } : row;
        });
      } catch (error) {
        return group.map((agent) =>
          reading(
            agent,
            null,
            error instanceof MeterError ? error.message : "Could not read provider meter",
          ),
        );
      }
    }),
  );
  return batches.flat();
}

class MeterError extends Error {}

const application = "00000000-0000-4000-8000-000000000005";
async function cloudflare(
  costs: Map<string, number>,
  from: number,
  to: number,
  account: string,
  key: string,
  send: typeof fetch,
) {
  // agent-default (not a user rule): 2026-12-30 — same row budget as the cost ledger.
  const limit = 10_000;
  const query = `query($account:string!, $from:Time!, $to:Time!, $limit:uint64!) {
 viewer { accounts(filter:{accountTag:$account}) {
 durableObjectsPeriodicGroups(limit:$limit,filter:{namespaceId:"${application.replaceAll("-", "")}",datetime_geq:$from,datetime_lt:$to}){dimensions{objectId name}}
 containersUsageAdaptiveGroups(limit:$limit, filter:{applicationId:"${application}",datetime_geq:$from,datetime_lt:$to}){dimensions{instanceId} sum{cpuTimeSec allocatedMemory allocatedDisk txBytes}}
 } }
}`;
  const response = await send("https://api.cloudflare.com/client/v4/graphql/", {
    method: "POST",
    redirect: "manual",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      variables: {
        account,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        limit,
      },
    }),
  });
  await checkMeter(response);
  const answer: unknown = await response.json();
  if (!isJsonObject(answer)) {
    throw new MeterError("Invalid Cloudflare response");
  }
  const objects = answerRows(answer, "durableObjectsPeriodicGroups");
  const usage = answerRows(answer, "containersUsageAdaptiveGroups");
  if (objects.length >= limit || usage.length >= limit) {
    throw new MeterError("Cloudflare row limit: query a shorter window");
  }
  const names = new Map<string, string>();
  for (const { dimensions: d } of objects) {
    if (isJsonObject(d) && typeof d.objectId === "string" && typeof d.name === "string") {
      names.set(d.objectId, d.name);
    }
  }
  for (const { dimensions: d, sum } of usage) {
    if (!isJsonObject(d) || typeof d.instanceId !== "string" || !isJsonObject(sum)) {
      throw new MeterError("Invalid Cloudflare usage");
    }
    const id = names.get(d.instanceId);
    if (id) {
      costs.set(id, (costs.get(id) ?? 0) + containerUsd(sum));
    }
  }
}

async function checkMeter(response: Response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new MeterError(`Meter HTTP ${response.status}`);
  }
}

type Execution = { start?: number; charge?: { cost: number; seconds: number }; bad?: boolean };
// https://docs.e2b.dev/sandbox/lifecycle-events-api
const retention = 7 * 86_400_000;
async function e2b(
  agents: Array<Agent>,
  from: number,
  to: number,
  key: string,
  send: typeof fetch,
  now: number,
) {
  const machines = new Map<string, Map<string, Execution>>();
  for (const agent of agents) {
    for (const id of agent.sandboxIds ?? []) {
      machines.set(id, new Map());
    }
  }
  const params = new URLSearchParams({ limit: "100", orderAsc: "true" });
  for (const type of ["created", "resumed", "paused", "killed"]) {
    params.append("types", `sandbox.lifecycle.${type}`);
  }
  const pages = new Set<string>();
  for (let offset = 0; machines.size; offset += 100) {
    params.set("offset", String(offset));
    const response = await send(`https://api.e2b.dev/events/sandboxes?${params}`, {
      headers: { "X-API-Key": key },
      redirect: "manual",
    });
    await checkMeter(response);
    const page: unknown = await response.json();
    if (!Array.isArray(page)) {
      throw new MeterError("Invalid E2B events");
    }
    for (const event of page) {
      if (
        !isJsonObject(event) ||
        typeof event.sandboxId !== "string" ||
        typeof event.sandboxExecutionId !== "string"
      ) {
        throw new MeterError("Invalid E2B event");
      }
      const vm = machines.get(event.sandboxId);
      if (!vm) {
        continue;
      }
      const id = event.sandboxExecutionId;
      const run: Execution = vm.get(id) ?? {};
      vm.set(id, run);
      if (
        event.type === "sandbox.lifecycle.created" ||
        event.type === "sandbox.lifecycle.resumed"
      ) {
        run.start = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : Number.NaN;
      } else if (
        event.type === "sandbox.lifecycle.paused" ||
        event.type === "sandbox.lifecycle.killed"
      ) {
        const execution = isJsonObject(event.eventData) ? event.eventData.execution : undefined;
        if (run.charge === undefined) {
          run.charge = executionCost(execution, from, to);
          run.bad = run.charge === undefined;
        }
      }
    }
    if (page.length < 100) {
      break;
    }
    const first: unknown = page[0];
    if (!isJsonObject(first) || typeof first.id !== "string" || pages.has(first.id)) {
      throw new MeterError("Incomplete E2B event pages");
    }
    pages.add(first.id);
  }
  return agents.map((agent) => {
    const ids = new Set(agent.sandboxIds);
    if (!ids.size) {
      return reading(agent, null, "No E2B sandbox ID recorded");
    }
    const problems = new Set<string>();
    if (from < now - retention) {
      problems.add("Range exceeds E2B’s seven-day default event retention");
    }
    let cost: number | null = null;
    let runningSeconds = 0;
    for (const id of ids) {
      const vm = machines.get(id);
      if (!vm?.size) {
        problems.add("Missing E2B sandbox events");
      }
      for (const run of vm?.values() ?? []) {
        if (run.bad) {
          problems.add("Missing E2B execution details");
        } else if (run.charge !== undefined) {
          cost = (cost ?? 0) + run.charge.cost;
          runningSeconds += run.charge.seconds;
        } else if (run.start === undefined || !(run.start >= to)) {
          problems.add("Awaiting E2B pause or kill");
        }
      }
    }
    if (cost === null && !problems.size) {
      problems.add("No E2B execution in range");
    }
    return {
      ...reading(agent, cost, [...problems].join("; ")),
      ...(cost !== null && { runningSeconds }),
    };
  });
}

// https://docs.e2b.dev/sandbox/lifecycle-events-webhooks#webhook-payload
function executionCost(value: unknown, from: number, to: number) {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { started_at, execution_time: ms, vcpu_count: cpu, memory_mb: memory } = value;
  const start = typeof started_at === "string" ? Date.parse(started_at) : Number.NaN;
  if (
    !Number.isFinite(start) ||
    typeof ms !== "number" ||
    ms < 0 ||
    typeof cpu !== "number" ||
    cpu <= 0 ||
    typeof memory !== "number" ||
    memory <= 0
  ) {
    return undefined;
  }
  const overlap = Math.max(0, Math.min(to, start + ms) - Math.max(from, start));
  return { cost: (overlap * e2bHourly({ cpu, memory })) / 3_600_000, seconds: overlap / 1000 };
}
