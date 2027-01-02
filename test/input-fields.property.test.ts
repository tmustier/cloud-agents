import { expect, it, vi } from "vite-plus/test";
import { parseAddedConnector } from "../src/connector-policy.ts";
import { routes } from "./access-routes.ts";
import { api, env } from "./input-request.ts";
import { Control, Directory, fake, nodeState, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

function corrupted(value: unknown) {
  return {
    "POST /voice/call": { sdp: value },
    "POST /projects": { name: value },
    "POST /app-events": { visit: "v", device: "d", build: "b", n: 1, events: value },
    "POST /providers": { name: "Model", baseUrl: value },
    "POST /logins": { provider: value },
    "POST /logins/one": { answer: value },
    "POST /connectors/gmail/sign-in": { agent: "one", for: value },
    "POST /drafts/new": { message: ["note"], at: value },
    "POST /push": { endpoint: value, auth: "", p256dh: "" },
    "POST /push/remove": { endpoint: value },
    [`POST /approvals/${"ab".repeat(32)}`]: { agentId: "one", taskId: "task", allow: value },
    "POST /files/61e739e5-4e41-44ba-9163-39fac91bbd4b/whole?upload=u": { parts: value },
    "POST /profiles": { name: value },
    "POST /said": { key: "one", text: value },
    "POST /said/one/1": { to: value },
    "POST /agents": { task: "Check", allowedDomains: [value] },
    "POST /connectors/gmail": { app: value },
    "POST /connectors/gmail/sender": { app: value },
    "PUT /projects/trip": { sharing: value },
    "PUT /app-events": { on: value },
    "PUT /credentials/one": { type: "oauth", access: "a", refresh: "r", expires: value },
    "PUT /details": { addresses: value },
    "PUT /how-you-decide": { text: value },
    "PUT /secrets/KEY": { value },
    "PUT /connectors/gmail": { access: value },
    "PUT /cost-settings": { sleep: { quiet: 1, programs: 2, used: value } },
    "PUT /cost-projects": { source: value, project: null },
    "PUT /pin-order": { order: ["one", value] },
    "PUT /plan-prices/one": { monthly: value },
    "PUT /sandbox-provider": { provider: value },
    "POST /users": { owner: value },
    "PUT /workspace": { sharing: value },
    "POST /tokens": { owner: value },
    "POST /pair": { owner: value },
    "POST /test-copies/cloud-agents-test-one/model-login": { token: value },
    "POST /sessions/sql": { query: value },
    "POST /runners": { id: value },
    "PUT /instructions": { text: value },
    "PUT /jobs/one": { command: value },
    "PUT /sandbox-provider/trial": { until: value },
    "POST /agents/one/messages": { text: "Reply", answers: [{ id: "q", text: value }] },
    "POST /agents/one/voice": { active: value },
    "POST /agents/one/abort": { onlyPending: ["first", value] },
    "POST /agents/one/given": { site: "example.com", values: [{ name: "once:password", value }] },
    "POST /agents/one/sharing": { sharing: value },
    "POST /agents/one/project": { project: value },
    "POST /agents/one/settings": { speed: value },
    "POST /agents/one/name": { name: value },
    "POST /agents/one/seen": { through: value },
    "POST /agents/one/pin": { pinned: value },
    "POST /agents/one/later": { until: "news", pin: value },
    "POST /agents/one/watches": { stop: value },
    "POST /agents/one/schedules": { pause: value },
    "POST /agents/one/portals": { close: value },
    "POST /agents/one/skip": { ids: ["first", value] },
    "POST /agents/one/stop": { tree: value },
    "POST /agents/one/archive": { stops: value },
    "PUT /agents/one/profile": { profile: value },
    "PUT /agents/one/network": { route: value },
  };
}

it("every JSON command rejects a wrong-shaped field before acting, even when that field is optional", async () => {
  const commands = routes.filter((route) => route.body === "json" || route.body === "optional");
  expect(Object.keys(corrupted(null)).toSorted()).toEqual(
    commands.map(({ method, path }) => `${method} ${path}`).toSorted(),
  );
  const directory = new Directory(nodeState("directory"), env);
  const control = new Control(nodeState("control"), env);
  await control.addConnector(parseAddedConnector("gmail", { service: "gmail" }));
  control.spawnAgent({
    id: "one",
    owner: env.OWNER,
    requester: env.OWNER,
    task: "Task",
    name: "One",
    model: "test",
  });
  objects.Control.getByName.mockReturnValue(control);
  objects.Directory.getByName.mockReturnValue(directory);
  const stop = vi.fn();
  objects.Agent.getByName.mockReturnValue(fake({ stop }));
  const bad = fc.oneof(
    fc.constant({ toString: null }),
    fc.record({ unexpected: fc.jsonValue({ maxDepth: 3 }) }),
  );
  await fc.assert(
    fc.asyncProperty(bad, fc.boolean(), async (value, page) => {
      const bodies = corrupted(value);
      for (const { method, path, via } of commands) {
        const key = `${method} ${path}`;
        const response = await api(
          method,
          page && via === "page" ? `/api${path}` : path,
          JSON.stringify(bodies[key]),
        );
        expect(response.status, key).toBe(400);
        expect(await response.json(), key).toMatchObject({ error: expect.stringMatching(/\S/) });
      }
      expect(stop).not.toHaveBeenCalled();
      expect(directory.listTokens()).toEqual([]);
      expect(control.agent(env.OWNER, "one")?.archivedAt).toBeUndefined();
    }),
  );
});

it("a job with broken JSON returns a diagnostic without quoting its command or environment", async () => {
  const registerJob = vi.fn();
  objects.Control.getByName.mockReturnValue(fake({ registerJob }));
  await fc.assert(
    fc.asyncProperty(fc.nat(), fc.boolean(), async (n, envField) => {
      const value = `private${n}`;
      const body = envField ? `{"env":{"KEY":${value}}}` : `{"command":${value}}`;
      const response = await api("PUT", "/jobs/one", body);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(value);
      expect(registerJob).not.toHaveBeenCalled();
    }),
  );
});

it("a malformed member edit cannot silently re-enable a disabled account", async () => {
  const directory = new Directory(nodeState("directory"), env);
  directory.upsertUser({
    owner: "bob",
    role: "member",
    displayName: "Bob",
    email: "bob@example.test",
  });
  const original = directory.disableUser("bob");
  objects.Directory.getByName.mockReturnValue(directory);
  const bad = fc.oneof(
    fc.constant(null),
    fc.integer(),
    fc.array(fc.jsonValue({ maxDepth: 2 })),
    fc.record({ unexpected: fc.string() }),
  );
  const edit = fc.oneof(
    fc.tuple(fc.constantFrom("displayName", "email", "slackUserId"), fc.oneof(bad, fc.boolean())),
    fc.tuple(fc.constant("role"), fc.oneof(bad, fc.constantFrom("", "owner", "administrator"))),
    fc.tuple(fc.constant("keepDisabled"), fc.oneof(bad, fc.constantFrom("true", "false"))),
  );
  await fc.assert(
    fc.asyncProperty(edit, async ([key, value]) => {
      const body = JSON.stringify({ owner: "bob", role: "admin", [key]: value });
      const response = await api("POST", "/api/users", body);
      expect(response.status).toBe(400);
      expect(directory.user("bob")).toEqual(original);
    }),
  );
});
