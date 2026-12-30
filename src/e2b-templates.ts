import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";
import { RUNTIME_BAKE } from "./remote-runtime.ts";

export const E2B_SIZES = [2048, 3072, 4096, 6144];

function alias(memoryMib: number) {
  if (!E2B_SIZES.includes(memoryMib)) {
    throw new Error("Invalid E2B template size");
  }
  return `cloud-agents-2cpu-${memoryMib}-v2`;
}

async function request(
  key: string,
  send: typeof fetch,
  path: string,
  operation: string,
  body?: JsonObject,
) {
  const response = await send(`https://api.e2b.dev${path}`, {
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
    redirect: "manual",
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (!body && response.status === 404) {
      return undefined;
    }
    throw new Error(`E2B template ${operation} failed (HTTP ${response.status})`);
  }
  return response;
}

async function privateTemplate(response: Response, memoryMib: number) {
  const info: unknown = await response.json().catch(() => undefined);
  if (
    !isJsonObject(info) ||
    info.public !== false ||
    typeof info.templateID !== "string" ||
    !/^[a-z0-9-]+$/.test(info.templateID)
  ) {
    throw invalidTemplate(memoryMib);
  }
  return {
    templateID: info.templateID,
    defaultBuild: info.defaultBuild,
    buildStatus: info.buildStatus,
    buildID: info.buildID,
  };
}

function invalidTemplate(memoryMib: number) {
  return new Error(
    `Expected a private, ready E2B template ${alias(memoryMib)} with 2 vCPUs and ${memoryMib} MiB.`,
  );
}

type Template = { status: "missing" } | { status: "building" | "error" | "ready"; id: string };

export async function lookupE2bTemplate(
  key: string,
  memoryMib: number,
  send: typeof fetch = fetch,
): Promise<Template> {
  const response = await request(key, send, `/v2/templates/${alias(memoryMib)}`, "lookup");
  if (!response) {
    return { status: "missing" };
  }
  const {
    templateID: id,
    defaultBuild: build,
    buildStatus,
  } = await privateTemplate(response, memoryMib);
  // E2B keeps the last ready defaultBuild during a rebuild, even if that rebuild fails.
  if (
    isJsonObject(build) &&
    build.status === "ready" &&
    build.cpuCount === 2 &&
    build.memoryMB === memoryMib
  ) {
    return { status: "ready", id };
  }
  if (build === undefined || build === null) {
    if (buildStatus === "building" || buildStatus === "waiting") {
      return { status: "building", id };
    }
    if (buildStatus === "error") {
      return { status: "error", id };
    }
  }
  throw invalidTemplate(memoryMib);
}

async function startBuild(key: string, memoryMib: number, send: typeof fetch, previousId?: string) {
  const response = await request(key, send, "/v3/templates", "registration", {
    name: alias(memoryMib),
    cpuCount: 2,
    memoryMB: memoryMib,
  });
  if (!response) {
    throw invalidTemplate(memoryMib);
  }
  const { templateID, buildID } = await privateTemplate(response, memoryMib);
  if (
    (previousId && templateID !== previousId) ||
    typeof buildID !== "string" ||
    !/^[a-z0-9-]+$/.test(buildID)
  ) {
    throw invalidTemplate(memoryMib);
  }
  const command = `bash -ec '${RUNTIME_BAKE.replaceAll("'", String.raw`'\''`)}'`;
  const build = await request(key, send, `/v2/templates/${templateID}/builds/${buildID}`, "build", {
    fromTemplate: "base",
    steps: [{ type: "RUN", args: [command, "root"] }],
  });
  await build?.body?.cancel();
  return templateID;
}

export async function ensureE2bTemplate(
  key: string,
  memoryMib: number,
  send: typeof fetch = fetch,
) {
  const first = await lookupE2bTemplate(key, memoryMib, send);
  if (first.status === "ready") {
    return first.id;
  }
  const id =
    first.status === "building"
      ? first.id
      : await startBuild(key, memoryMib, send, first.status === "error" ? first.id : undefined);
  for (;;) {
    // agent-default (not a user rule): 2026-12-30 — space out status requests during a template build.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2000);
    });
    const current = await lookupE2bTemplate(key, memoryMib, send);
    if (current.status === "missing" || current.id !== id) {
      throw invalidTemplate(memoryMib);
    }
    if (current.status === "ready") {
      return id;
    }
    if (current.status === "error") {
      throw new Error(`E2B template build failed for ${alias(memoryMib)}. See build logs in E2B.`);
    }
  }
}
