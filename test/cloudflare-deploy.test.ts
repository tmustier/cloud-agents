import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cloudflareRequest } from "../src/cloudflare-deploy";
import { CLOUDFLARE_PLACEHOLDER } from "../src/egress-policy";

const account = "ACCT";
const root = `https://api.cloudflare.com/client/v4/accounts/${account}/`;
const worker = "cloud-agents-test-cs26proof";
const script = `workers/scripts/${worker}`;
const id = "a".repeat(32);

// cf 1.0 deploy metadata, with private values redacted and repetitive text bindings and dependencies omitted.
const captured = {
  main_module: "index.js",
  bindings: [
    { name: "OWNER", type: "plain_text", text: "REDACTED" },
    { name: "API_TOKEN", type: "secret_text", text: "REDACTED" },
    { name: "KB", type: "r2_bucket", bucket_name: "cloud-agents-test-kb" },
    { name: "FILES", type: "r2_bucket", bucket_name: "cloud-agents-test-files" },
    { name: "ASSETS", type: "assets" },
  ],
  containers: [
    {
      name: "cloud-agents-test-cs26proof-agent",
      class_name: "Agent",
      images: {
        sandbox:
          "registry.cloudflare.com/ACCT/cloud-agents-sandbox@sha256:a3894b266a659b55c7d28b8caec6fbc4e850a5cf3a039cb9c372064f5707cef8",
      },
    },
    {
      name: "cloud-agents-test-cs26proof-jobs",
      class_name: "Job",
      images: {
        jobs: "registry.cloudflare.com/ACCT/cloud-agents-jobs@sha256:e84d258d1c5c7cad8982a9954e15ebbaf18c720e99f1d23cc7c853b416e1c51a",
      },
    },
    {
      name: "cloud-agents-test-cs26proof-speech",
      class_name: "Speech",
      images: {
        speech:
          "registry.cloudflare.com/ACCT/cloud-agents-speech@sha256:1111111111111111111111111111111111111111111111111111111111111111",
      },
    },
  ],
  compatibility_date: "2026-12-01",
  compatibility_flags: ["nodejs_compat"],
  exports: {
    Agent: {
      type: "durable-object",
      storage: "sqlite",
      container: "cloud-agents-test-cs26proof-agent",
    },
    Control: {
      type: "durable-object",
      storage: "sqlite",
    },
    Job: {
      type: "durable-object",
      storage: "sqlite",
      container: "cloud-agents-test-cs26proof-jobs",
    },
    Directory: {
      type: "durable-object",
      storage: "sqlite",
    },
    Runner: {
      type: "durable-object",
      storage: "sqlite",
    },
    Speech: {
      type: "durable-object",
      storage: "sqlite",
      container: "cloud-agents-test-cs26proof-speech",
    },
  },
  keep_bindings: ["secret_text", "secret_key"],
  annotations: {
    "workers/message": "Test copy",
    "workers/tag": "abc",
  },
  assets: {
    jwt: "REDACTED",
    config: {
      not_found_handling: "single-page-application",
      run_worker_first: true,
    },
  },
  observability: {
    enabled: true,
    issues: {
      enabled: true,
    },
  },
  package_dependencies: [
    {
      name: "@earendil-works/chord",
      packageJsonVersion: "^1.11.0",
      installedVersion: "1.11.0",
    },
  ],
};

function upload(metadata: unknown, part = "metadata"): FormData {
  const form = new FormData();
  form.set(part, JSON.stringify(metadata));
  if (part === "metadata") {
    form.set(
      "index.js",
      new File(["export default {}"], "index.js", { type: "application/javascript+module" }),
    );
  }
  return form;
}

function check(method: string, path: string, body?: FormData | string) {
  return cloudflareRequest(
    new Request(root + path, {
      method,
      body,
      headers: { authorization: CLOUDFLARE_PLACEHOLDER },
    }),
    account,
    "test-token",
  );
}

async function allowed(method: string, path: string, body?: FormData | string): Promise<Request> {
  const result = await check(method, path, body);
  if ("status" in result) {
    throw new Error(await result.text());
  }
  expect(result.headers.get("authorization")).toBe("Bearer test-token");
  return result;
}

async function refused(
  method: string,
  path: string,
  body?: FormData | string,
  reason = "refused",
): Promise<void> {
  const result = await check(method, path, body);
  if (!("status" in result)) {
    throw new Error(`Allowed ${method} ${path}`);
  }
  expect(result.status).toBe(403);
  expect(await result.text()).toContain(reason);
}

function liveBindings(bindings: Array<JsonObject>) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json({ result: { bindings } })),
  );
}

const withBinding = (binding: JsonObject) => JSON.stringify({ bindings: [binding] });

describe("Cloudflare test copy deployments", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards the checked metadata and modules from cf deploy", async () => {
    const request = await allowed(
      "PUT",
      `${script}?excludeScript=true&bindings_inherit=strict`,
      upload(captured),
    );
    const form = await request.formData();
    expect(form.get("metadata")).toBe(JSON.stringify(captured));
    const file = form.get("index.js");
    expect(typeof file !== "string" && (await file?.text())).toBe("export default {}");
  });

  it("accepts the metadata from wrangler 4.172 versions upload", async () => {
    const version = {
      main_module: "index.js",
      bindings: [{ name: "FILES", type: "r2_bucket", bucket_name: "cloud-agents-test-files" }],
      compatibility_date: "2026-12-01",
      compatibility_flags: [],
      keep_bindings: ["secret_text", "secret_key"],
      annotations: { "workers/message": "Check typed upload on disposable copy" },
    };
    await allowed("POST", `${script}/versions?bindings_inherit=strict`, upload(version));
  });

  it("accepts test-only settings patches", async () => {
    await allowed(
      "PATCH",
      `${script}/settings`,
      upload({ bindings: captured.bindings }, "settings"),
    );
    await allowed(
      "PATCH",
      `${script}/script-settings`,
      JSON.stringify({ observability: captured.observability }),
    );
    await allowed(
      "PATCH",
      `${script}/bindings`,
      JSON.stringify({
        bindings: [
          {
            name: "SELF",
            type: "durable_object_namespace",
            class_name: "Job",
            script_name: worker,
          },
        ],
      }),
    );
  });

  it("lets a test copy run where the live Worker runs, and nothing beside a placement", async () => {
    const placed = { ...captured, placement: { mode: "targeted", region: "aws:eu-west-2" } };
    await allowed("PUT", script, upload(placed));
    await allowed(
      "PATCH",
      `${script}/script-settings`,
      JSON.stringify({ placement: { region: "aws:eu-west-2" } }),
    );
    await refused("PUT", script, upload({ ...captured, placement: "aws:eu-west-2" }), "placement");
    await refused(
      "PUT",
      script,
      upload({ ...captured, placement: { region: "aws:eu-west-2", bindings: [] } }),
      "Placement",
    );
    await refused(
      "PUT",
      script,
      upload({ ...captured, placement: { region: { a: 1 } } }),
      "placement",
    );
  });

  it("lets a test copy use Cloudflare's video tool, as it is and nothing beside it", async () => {
    const media = { name: "MEDIA", type: "media" };
    await allowed("PUT", script, upload({ ...captured, bindings: [...captured.bindings, media] }));
    await refused(
      "PUT",
      script,
      upload({ bindings: [...captured.bindings, { ...media, bucket_name: "cloud-agents-files" }] }),
      "MEDIA",
    );
    await refused("PUT", "workers/scripts/kb-view", upload({ bindings: [media] }), "MEDIA");
  });

  it.each([
    "d1",
    "kv_namespace",
    "queue",
    "service",
    "dispatch_namespace",
    "hyperdrive",
    "vectorize",
    "secrets_store_secret",
    "analytics_engine",
    "inherit",
    "future_binding",
  ])("names a refused %s binding", async (type) => {
    await refused(
      "PUT",
      script,
      upload({ bindings: [...captured.bindings, { type, name: "UNSAFE" }] }),
      "UNSAFE",
    );
  });

  it("checks all upload and settings formats, including file parts", async () => {
    const metadata = {
      bindings: [{ type: "r2_bucket", name: "FILES", bucket_name: "cloud-agents-files" }],
    };
    const form = new FormData();
    form.set("metadata", new File([JSON.stringify(metadata)], "metadata.json"));
    await refused("PUT", script, form, "FILES");
    await refused("POST", `${script}/versions`, upload(metadata), "FILES");
    await refused("PATCH", `${script}/settings`, upload(metadata, "settings"), "FILES");
    for (const path of ["settings", "script-settings", "bindings"]) {
      await refused("PATCH", `${script}/${path}`, JSON.stringify(metadata), "FILES");
    }
    await refused(
      "PUT",
      script,
      upload({
        bindings: [
          { type: "durable_object_namespace", name: "CONTROL", script_name: "cloud-agents" },
        ],
      }),
      "CONTROL",
    );
    await refused(
      "PUT",
      script,
      upload({ bindings: [{ type: "assets", name: "BAD", namespace_id: id }] }),
      "BAD",
    );
  });

  it("refuses ambiguous uploads and indirect links to other resources", async () => {
    const duplicate = upload(captured);
    duplicate.append("metadata", "{}");
    await refused("PUT", script, duplicate);
    await refused("PUT", script, new FormData());
    await refused("PUT", script, upload({}), "Missing bindings");
    await refused("PUT", `${script}?bindings_inherit=loose`, upload(captured));
    await refused("PUT", script, "not multipart");
    await refused("PATCH", `${script}/settings`, "not JSON");
    for (const metadata of [
      { bindings: {} },
      { keep_bindings: ["r2_bucket"] },
      { migrations: { transferred_classes: [] } },
      { tail_consumers: [{ service: "other" }] },
      { streaming_tail_consumers: [{ service: "other" }] },
      { exports: { Agent: { type: "durable-object", container: "cloud-agents-agent" } } },
      { containers: [{ ...captured.containers[0], name: "cloud-agents-agent" }] },
      { containers: [{ ...captured.containers[0], images: { sandbox: "other" } }] },
      { observability: { logs: { destinations: ["external"] } } },
      { routes: [] },
      { schedules: [] },
      { unknown: [] },
    ]) {
      await refused("PUT", script, upload({ bindings: [], ...metadata }));
    }
  });

  it("keeps reads and copy management but refuses unrecognized writes, live targets and routing", async () => {
    await allowed("GET", "workers/scripts/cloud-agents/settings");
    await allowed("HEAD", "containers/applications");
    await allowed("POST", `${script}/subdomain`, '{"enabled":true}');
    await allowed("POST", `${script}/assets-upload-session`, '{"manifest":{}}');
    await allowed("POST", `${script}/tails`, "{}");
    await allowed("DELETE", `${script}/tails/${id}`);
    await allowed("DELETE", script);
    const secret = JSON.stringify({ type: "secret_text", name: "API_TOKEN", text: "for-test" });
    await allowed("PUT", `${script}/secrets`, secret);
    await allowed("PATCH", `${script}/secrets-bulk`, `{"secrets":{"API_TOKEN":${secret}}}`);
    for (const path of [
      "workers/scripts/cloud-agents",
      "workers/scripts/cloud-agents-pagetest",
      "workers/services/cloud-agents",
      "workers/domains",
      "workers/routes",
      `${script}/routes`,
      `${script}/schedules`,
      `${script}/secrets%2Fother`,
      `workers/dispatch/namespaces/ns/scripts/${worker}`,
      `${script}%2Fother`,
      "other",
    ]) {
      await refused("PUT", path, upload(captured));
    }
    await refused("PUT", "workers/scripts/cloud-agents/secrets", secret);
    await refused("PATCH", "workers/scripts/cloud-agents/secrets-bulk", "{}");
    await refused("DELETE", "workers/scripts/cloud-agents");
    await refused("POST", `${script}/deployments`, "{}");
    await refused("POST", `workers/workers/${id}/versions`, "{}");
  });

  it("lets agents deploy, change and delete the owner's other Workers, but not reach into cloud-agents", async () => {
    const other = "workers/scripts/other-app";
    const metadata = {
      main_module: "index.js",
      bindings: [
        { name: "DB", type: "d1", id: "x" },
        { name: "MEDIA", type: "r2_bucket", bucket_name: "other-app-media" },
      ],
    };
    const request = await allowed("PUT", other, upload(metadata));
    expect((await request.formData()).get("metadata")).toBe(JSON.stringify(metadata));
    await allowed("PUT", `${other}/content`, upload({ main_module: "index.js" }));
    await allowed("DELETE", `${other}?force=true`);
    const service = other.replace("workers/scripts/", "workers/services/");
    await allowed("DELETE", `${service}?force=true`);
    await refused("DELETE", `${service}/environments/production`);
    await refused("PUT", service, "{}");
    await allowed("PUT", `${other}/secrets`, '{"type":"secret_text","name":"K","text":"v"}');
    await allowed("POST", `${other}/deployments`, "{}");
    await allowed("PUT", `${other}/schedules`, "[]");
    await allowed(
      "PATCH",
      `${other}/settings`,
      upload({ bindings: metadata.bindings }, "settings"),
    );
    for (const binding of [
      {
        name: "C",
        type: "durable_object_namespace",
        class_name: "Control",
        script_name: "cloud-agents",
      },
      { name: "S", type: "service", service: "cloud-agents" },
      { name: "F", type: "r2_bucket", bucket_name: "cloud-agents-files" },
    ]) {
      await refused(
        "PUT",
        other,
        upload({ main_module: "index.js", bindings: [binding] }),
        "cloud-agents",
      );
      await refused(
        "PATCH",
        `${other}/bindings`,
        JSON.stringify({ bindings: [binding] }),
        "cloud-agents",
      );
    }
    await refused(
      "PUT",
      other,
      upload({
        main_module: "index.js",
        bindings: [],
        migrations: {
          transferred_classes: [{ from: "Control", from_script: "cloud-agents", to: "C" }],
        },
      }),
      "cloud-agents",
    );
    await refused("PUT", `${other}/routes`, "{}");
    await refused(
      "DELETE",
      `workers/scripts/cloud-agents?force=true`,
      undefined,
      "cloud-agents itself",
    );
  });

  it("requires canonical API paths for credentialed reads and writes", async () => {
    for (const path of [
      "workers//scripts/other",
      "workers/scripts/other/",
      "workers/scripts/%6fther",
      "workers/scripts/other%252Fsettings",
      "workers/scripts/other;param",
      "workers/scripts/other#fragment",
    ]) {
      for (const method of ["GET", "HEAD", "DELETE"]) {
        await refused(method, path);
      }
    }
    await refused("DELETE", "workers/scripts/CLOUD-AGENTS");
    await refused("DELETE", "workers/services/CLOUD-AGENTS");
    await refused("DELETE", "workers/services/cloud-agents?force=true");
    await allowed("GET", "workers/scripts/other/versions?page=1");
  });

  it("checks other Worker resource references across upload and settings formats", async () => {
    const other = "workers/scripts/other";
    await allowed(
      "POST",
      `${other}/versions`,
      upload({
        bindings: [
          { name: "API", type: "service", service: "backend" },
          { name: "CACHE", type: "kv_namespace", namespace_id: id },
          { name: "SELF", type: "durable_object_namespace", class_name: "State" },
          { name: "MODEL", type: "ai" },
        ],
        migrations: { steps: [{ new_sqlite_classes: ["State"] }] },
        tail_consumers: [{ service: "logs" }],
      }),
    );
    for (const binding of [
      { type: "future_binding" },
      { type: "inherit" },
      { type: "service", service: "CLOUD-AGENTS" },
      { type: "service", service: "backend", namespace_id: id },
      { type: "durable_object_namespace", namespace_id: "bad" },
      { type: "kv_namespace", namespace_id: "bad" },
      { type: "r2_bucket", bucket_name: "cloud-agents-kb" },
      { type: "workflow", script_name: "cloud-agents-preview" },
    ]) {
      const settings = { bindings: [{ name: "RESOURCE", ...binding }] };
      await refused("POST", `${other}/versions`, upload(settings));
      await refused("PATCH", `${other}/settings`, upload(settings, "settings"));
      await refused("PATCH", `${other}/bindings`, JSON.stringify(settings));
    }
    for (const metadata of [
      { migrations: { steps: [{ transferred_classes: [{ from_script: "cloud-agents" }] }] } },
      { streaming_tail_consumers: [{ service: "cloud-agents" }] },
      { containers: [{ name: "cloud-agents-agent", images: {} }] },
      { exports: { State: { type: "durable-object", container: "cloud-agents-jobs" } } },
      { keep_bindings: ["service"] },
      { unknown: [] },
    ]) {
      await refused("PUT", other, upload(metadata));
    }
  });

  it("lets a Worker keep the email binding it has, but not get one or change to whom it writes", async () => {
    const path = "workers/scripts/family-site/settings";
    const mail = { name: "MAIL", type: "send_email", destination_address: "owner@example.com" };
    liveBindings([mail]);
    await allowed("PATCH", path, withBinding(mail));
    await allowed("POST", "workers/scripts/family-site/versions", upload({ bindings: [mail] }));
    for (const changed of [
      { name: "MAIL", type: "send_email" },
      { ...mail, destination_address: "someone@example.com" },
      { ...mail, name: "OTHER" },
      { ...mail, allowed_sender_addresses: ["ceo@example.com"] },
    ]) {
      await refused("PATCH", path, withBinding(changed));
    }
    liveBindings([]);
    await refused("PATCH", path, withBinding(mail));
    liveBindings([mail]);
    await refused("PATCH", `${script}/settings`, withBinding(mail));
  });

  it("resolves Durable Object namespace IDs and requires a matching, unprotected owner", async () => {
    const read = vi.fn();
    vi.stubGlobal("fetch", read);
    const path = "workers/scripts/other/bindings";
    const body = (script_name?: string) =>
      JSON.stringify({
        bindings: [
          { type: "durable_object_namespace", name: "STATE", namespace_id: id, script_name },
        ],
      });
    read.mockResolvedValueOnce(Response.json({ result: { script: "backend", id } }));
    await allowed("PATCH", path, body("backend"));
    expect(read).toHaveBeenCalledWith(`${root}workers/durable_objects/namespaces/${id}`, {
      headers: { authorization: "Bearer test-token" },
      redirect: "manual",
    });
    for (const result of [
      { script: "cloud-agents" },
      { script: "cloud-agents-staging" },
      { script: "backend", id: "b".repeat(32) },
      {},
    ]) {
      read.mockResolvedValueOnce(Response.json({ result }));
      await refused("PATCH", path, body());
    }
    read.mockResolvedValueOnce(Response.json({ result: { script: "different" } }));
    await refused("PATCH", path, body("backend"));
    read.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await refused("PATCH", path, body());
    read.mockResolvedValueOnce(Response.json({ result: {} }));
    await refused("DELETE", `workers/workers/${id}`);
  });

  it("sends canonical settings and refuses changes in another account", async () => {
    const result = await allowed(
      "PATCH",
      `${script}/settings`,
      '{"bindings":[{"name":"OTHER","type":"service"}],"bindings":[]}',
    );
    expect(await result.text()).toBe('{"bindings":[]}');
    await refused("PUT", `../another/${script}`, upload(captured), "Not this account");
  });

  it("checks Worker and application IDs with Cloudflare and fails closed on lookup errors", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { name: worker } }))
      .mockResolvedValueOnce(Response.json({ result: { name: "cloud-agents" } }))
      .mockResolvedValueOnce(Response.json({ result: { name: `${worker}-agent` } }))
      .mockResolvedValueOnce(Response.json({ result: { name: "cloud-agents-jobs" } }))
      .mockResolvedValueOnce(Response.json({ result: { name: "other-app" } }))
      .mockResolvedValueOnce(Response.json({ result: { name: "recipes-app" } }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", read);
    await allowed("DELETE", `workers/workers/${id}`);
    await refused("DELETE", `workers/workers/${id}`);
    await allowed("DELETE", `containers/applications/${id}`);
    await refused("DELETE", `containers/applications/${id}`);
    await allowed("DELETE", `workers/workers/${id}`);
    await allowed("DELETE", `containers/applications/${id}`);
    await refused("DELETE", `containers/applications/${id}`);
    await refused("PATCH", `containers/applications/${id}`, "{}");
    expect(read).toHaveBeenCalledTimes(7);
  });

  it("creates only containers for the copy that owns the namespace", async () => {
    const body = JSON.stringify({
      name: `${worker}-agent`,
      scheduling_policy: "durable_object",
      durable_objects: { namespace_id: id },
    });
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { script: worker } }))
      .mockResolvedValueOnce(Response.json({ result: { script: "cloud-agents" } }));
    vi.stubGlobal("fetch", read);
    await allowed("POST", "containers/applications", body);
    expect(read).toHaveBeenCalledWith(`${root}workers/durable_objects/namespaces/${id}`, {
      headers: { authorization: "Bearer test-token" },
      redirect: "manual",
    });
    await refused("POST", "containers/applications", body);
    await refused("POST", "containers/applications", '{"name":"cloud-agents-agent"}');
  });

  it("allows registry pull and preparation, never push or deletion", async () => {
    const path = "containers/registries/registry.cloudflare.com/credentials";
    await allowed("POST", path, '{"expiration_minutes":15,"permissions":["pull"]}');
    await refused("POST", path, '{"permissions":["pull","push"]}');
    await refused("POST", path, "{}");
    await refused("DELETE", "containers/images/cloud-agents-sandbox");
    await allowed(
      "POST",
      "containers/image-preparations",
      JSON.stringify({ image: captured.containers[0]?.images.sandbox }),
    );
    await refused("POST", "containers/image-preparations", '{"image":"unrelated"}');
  });

  it("blocks reads of other accounts, live buckets, container SSH, KV values and protected Worker code", async () => {
    const otherAccount = await cloudflareRequest(
      new Request("https://api.cloudflare.com/client/v4/accounts/OTHER/workers/scripts", {
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
    );
    expect("status" in otherAccount && otherAccount.status).toBe(403);
    await refused("GET", "r2/buckets/cloud-agents-files/objects/backup.tar", undefined, "R2");
    await refused("GET", "r2/buckets/cloud-agents-kb/objects/index", undefined, "R2");
    await refused("GET", `containers/instances/${id}/ssh`, undefined, "SSH");
    await refused("GET", `storage/kv/namespaces/${id}/values/secret`, undefined, "KV");
    await refused("GET", "workers/scripts/cloud-agents/content", undefined, "protected Worker");
    await refused("GET", "workers/scripts/cloud-agents/secrets", undefined, "protected Worker");
    await allowed("GET", "workers/scripts/cloud-agents/settings");
    await allowed("GET", "r2/buckets/other-bucket/objects/a");
  });

  it("restricts observability queries to unprotected Workers and protects the live VISITS D1", async () => {
    await refused(
      "POST",
      "workers/observability/telemetry/query",
      JSON.stringify({ parameters: { filters: [] } }),
      "unprotected Worker",
    );
    await refused(
      "POST",
      "workers/observability/telemetry/query",
      JSON.stringify({
        parameters: {
          filters: [
            { key: "$metadata.service", operation: "eq", type: "string", value: "cloud-agents" },
          ],
        },
      }),
      "protected",
    );
    const serviceRepoLogs = await cloudflareRequest(
      new Request(`${root}workers/observability/telemetry/query`, {
        method: "POST",
        headers: {
          authorization: CLOUDFLARE_PLACEHOLDER,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          parameters: {
            filters: [
              { key: "$metadata.service", operation: "eq", type: "string", value: "cloud-agents" },
            ],
          },
        }),
      }),
      account,
      "test-token",
      { allowProtectedLogs: async () => true },
    );
    expect("status" in serviceRepoLogs).toBe(false);
    await allowed(
      "POST",
      "workers/observability/telemetry/query",
      JSON.stringify({
        parameters: {
          filters: [
            { key: "$metadata.service", operation: "eq", type: "string", value: "other-app" },
          ],
        },
      }),
    );
    await refused("GET", "workers/observability/issues", undefined, "observability");
    await refused(
      "GET",
      "workers/observability/issues/issue-1/occurrences",
      undefined,
      "observability",
    );
    await refused(
      "GET",
      "workers/observability/agents/traces/trace-1/events",
      undefined,
      "observability",
    );
    const serviceRepoIssues = await cloudflareRequest(
      new Request(`${root}workers/observability/issues`, {
        method: "GET",
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      { allowProtectedLogs: async () => true },
    );
    expect("status" in serviceRepoIssues).toBe(false);
    for (const id of [
      "11111111-1111-1111-1111-1111111111aa",
      "11111111-1111-1111-1111-1111111111AA",
    ]) {
      const protectedD1 = await cloudflareRequest(
        new Request(`${root}workers/scripts/other`, {
          method: "PUT",
          body: upload({
            main_module: "index.js",
            bindings: [{ name: "VISITS", type: "d1", id }],
          }),
          headers: { authorization: CLOUDFLARE_PLACEHOLDER },
        }),
        account,
        "test-token",
        { protectedD1Ids: new Set(["11111111-1111-1111-1111-1111111111aa"]) },
      );
      expect("status" in protectedD1 && protectedD1.status).toBe(403);
    }
  });

  it("prevents another agent from overwriting an owned test copy, while allowing stale e2e cleanup", async () => {
    const now = Date.now();
    const ownedByOther = async () => ({ agentId: "agent-owner", deployedAt: now });
    const overwrite = await cloudflareRequest(
      new Request(root + script, {
        method: "PUT",
        body: upload(captured),
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      { agentId: "agent-attacker", testCopyOwner: ownedByOther },
    );
    expect("status" in overwrite && overwrite.status).toBe(403);
    const sameAgent = await cloudflareRequest(
      new Request(root + script, {
        method: "PUT",
        body: upload(captured),
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      { agentId: "agent-owner", testCopyOwner: ownedByOther },
    );
    expect("status" in sameAgent).toBe(false);
    const staleDelete = await cloudflareRequest(
      new Request(`${root}workers/scripts/cloud-agents-test-e2e-old`, {
        method: "DELETE",
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      {
        agentId: "agent-cleaner",
        testCopyOwner: async () => ({
          agentId: "agent-owner",
          deployedAt: Date.now() - 25 * 60 * 60 * 1000,
          active: true,
        }),
      },
    );
    expect("status" in staleDelete).toBe(false);
    for (const kind of ["scripts", "services"]) {
      const activeDelete = await cloudflareRequest(
        new Request(`${root}workers/${kind}/cloud-agents-test-named`, {
          method: "DELETE",
          headers: { authorization: CLOUDFLARE_PLACEHOLDER },
        }),
        account,
        "test-token",
        {
          agentId: "agent-cleaner",
          testCopyOwner: async () => ({ agentId: "agent-owner", deployedAt: now, active: true }),
        },
      );
      expect("status" in activeDelete && activeDelete.status).toBe(403);
    }
    const read = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ result: { name: "cloud-agents-test-named-sandbox" } }))
      .mockResolvedValueOnce(Response.json({ result: { script: "cloud-agents-test-named" } }));
    vi.stubGlobal("fetch", read);
    const activeAppDelete = await cloudflareRequest(
      new Request(`${root}containers/applications/${"a".repeat(32)}`, {
        method: "DELETE",
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      {
        agentId: "agent-cleaner",
        testCopyOwner: async () => ({ agentId: "agent-owner", deployedAt: now, active: true }),
      },
    );
    expect("status" in activeAppDelete && activeAppDelete.status).toBe(403);
    const activeAppCreate = await cloudflareRequest(
      new Request(`${root}containers/applications`, {
        method: "POST",
        headers: {
          authorization: CLOUDFLARE_PLACEHOLDER,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "cloud-agents-test-named-sandbox",
          scheduling_policy: "durable_object",
          durable_objects: { namespace_id: "b".repeat(32) },
        }),
      }),
      account,
      "test-token",
      {
        agentId: "agent-attacker",
        testCopyOwner: async () => ({ agentId: "agent-owner", deployedAt: now, active: true }),
      },
    );
    expect("status" in activeAppCreate && activeAppCreate.status).toBe(403);
    const lookupFailed = await cloudflareRequest(
      new Request(`${root}workers/scripts/cloud-agents-test-named`, {
        method: "DELETE",
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      {
        agentId: "agent-cleaner",
        testCopyOwner: async () => {
          throw new Error("RPC unavailable");
        },
      },
    );
    expect("status" in lookupFailed && lookupFailed.status).toBe(403);
    const inactiveDelete = await cloudflareRequest(
      new Request(`${root}workers/scripts/cloud-agents-test-named`, {
        method: "DELETE",
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      {
        agentId: "agent-cleaner",
        testCopyOwner: async () => ({ agentId: "agent-owner", deployedAt: now, active: false }),
      },
    );
    expect("status" in inactiveDelete).toBe(false);
    const inactiveOverwrite = await cloudflareRequest(
      new Request(root + script, {
        method: "PUT",
        body: upload(captured),
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
      account,
      "test-token",
      {
        agentId: "agent-attacker",
        testCopyOwner: async () => ({ agentId: "agent-owner", deployedAt: now, active: false }),
      },
    );
    expect("status" in inactiveOverwrite && inactiveOverwrite.status).toBe(403);
  });
});
