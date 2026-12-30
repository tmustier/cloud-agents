import { setTimeout as sleep } from "node:timers/promises";

const key = process.env.E2B_API_KEY;
if (!key) {
  throw new Error("Set E2B_API_KEY for the account that will run the sandboxes");
}

async function call(path, body) {
  const response = await fetch(`https://api.e2b.dev${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`E2B ${path} failed (HTTP ${response.status})`);
  }
  return response;
}

for (const memoryMB of [2048, 3072, 4096, 6144]) {
  const name = `cloud-agents-2cpu-${memoryMB}-v1`;
  const build = await (await call("/v3/templates", { name, cpuCount: 2, memoryMB })).json();
  if (build.public !== false || !build.templateID || !build.buildID) {
    throw new Error(`Expected a private template for ${name}`);
  }
  const path = `/templates/${build.templateID}/builds/${build.buildID}`;
  await call(`/v2${path}`, { fromTemplate: "base", steps: [] });
  for (;;) {
    const { status } = await (await call(`${path}/status`)).json();
    if (status === "ready") {
      console.log(`${name} ready (${build.templateID})`);
      break;
    }
    if (status !== "building" && status !== "waiting") {
      throw new Error(`Build ${build.buildID} for ${name}: ${status}`);
    }
    // agent-default (not a user rule): 2026-12-30 — space out status requests during a template build.
    await sleep(2000);
  }
}
