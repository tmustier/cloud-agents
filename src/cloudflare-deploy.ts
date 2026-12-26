import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse";
import { isTestCopyName } from "./test-copy";
import testStorage from "./test-storage.json";

class Refused extends Error {
  readonly refusal = this.message;
}

function ensureAllowed(condition: boolean, reason: string): asserts condition {
  if (!condition) {
    throw new Refused(reason);
  }
}

function onlyFields(value: JsonObject, fields: Array<string>, subject: string): void {
  for (const key of Object.keys(value)) {
    ensureAllowed(fields.includes(key), `${subject}: unsupported ${key}`);
  }
}

function checkBinding(binding: unknown, worker: string): void {
  ensureAllowed(isJsonObject(binding) && typeof binding["name"] === "string", "Invalid binding");
  const type = binding["type"];
  const subject = `Binding ${binding["name"]} (${String(type)})`;
  const fields = ["type", "name"];
  switch (type) {
    case "plain_text":
    case "secret_text":
      fields.push("text");
      break;
    case "json":
      fields.push("json");
      break;
    case "assets":
      break;
    case "r2_bucket": {
      const bucket = binding["bucket_name"];
      ensureAllowed(
        bucket === testStorage.FILES || bucket === testStorage.KB,
        `${subject}: not a test bucket`,
      );
      fields.push("bucket_name");
      break;
    }
    case "durable_object_namespace":
      ensureAllowed(
        binding["script_name"] === undefined || binding["script_name"] === worker,
        `${subject}: must belong to this copy`,
      );
      fields.push("class_name", "script_name");
      break;
    default:
      throw new Refused(`${subject} is not a test binding`);
  }
  onlyFields(binding, fields, subject);
}

function isImage(image: unknown, account: string): image is string {
  const prefix = `registry.cloudflare.com/${account}/cloud-agents-`;
  return (
    typeof image === "string" &&
    image.startsWith(prefix) &&
    /^(sandbox|jobs)@sha256:[0-9a-f]{64}$/.test(image.slice(prefix.length))
  );
}

/** The Workers of cloud-agents itself, which no agent may change: the live one and any of its copies but test copies. */
function isProtected(name: unknown): boolean {
  return (
    typeof name === "string" &&
    (name === "cloud-agents" || (name.startsWith("cloud-agents-") && !isTestCopyName(name)))
  );
}

const LIVE_BUCKETS = new Set(["cloud-agents-files", "cloud-agents-kb"]);
const NAMING_KEYS = new Set(["script_name", "service", "from_script", "script"]);

/** Refuses another Worker's settings that would reach into cloud-agents: its objects, services or buckets. */
function checkOtherWorker(value: unknown, subject: string): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      checkOtherWorker(item, subject);
    }
    return;
  }
  if (!isJsonObject(value)) {
    return;
  }
  for (const [key, inner] of Object.entries(value)) {
    ensureAllowed(
      !(NAMING_KEYS.has(key) && isProtected(inner)),
      `${subject}: may not reach cloud-agents (${key})`,
    );
    ensureAllowed(
      !(key === "bucket_name" && typeof inner === "string" && LIVE_BUCKETS.has(inner)),
      `${subject}: may not bind cloud-agents' bucket ${String(inner)}`,
    );
    checkOtherWorker(inner, subject);
  }
}

async function uploadOther(request: Request, part: string): Promise<Request> {
  ensureAllowed(
    request.headers.get("content-type")?.startsWith("multipart/form-data;") === true,
    "Expected multipart upload",
  );
  const form = await request.formData();
  const values = form.getAll(part);
  const value = values[0];
  ensureAllowed(values.length === 1 && value !== undefined, `Expected exactly one ${part} part`);
  const metadata = parseJsonObject(typeof value === "string" ? value : await value.text());
  checkOtherWorker(metadata, "Worker metadata");
  form.set(part, JSON.stringify(metadata));
  return new Request(request.url, { method: request.method, body: form });
}

/** What an agent may do to a Worker that is not cloud-agents: deploy it, change its settings and secrets, delete it. */
async function otherWorkerRequest(request: Request, url: URL, action: string): Promise<Request> {
  const { method } = request;
  if (action === "PUT /" || action === "POST /versions") {
    return uploadOther(request, "metadata");
  }
  if (
    action === "PATCH /settings" &&
    request.headers.get("content-type")?.startsWith("multipart/")
  ) {
    return uploadOther(request, "settings");
  }
  if (["PATCH /settings", "PATCH /script-settings", "PATCH /bindings"].includes(action)) {
    const metadata = parseJsonObject(await request.text());
    checkOtherWorker(metadata, "Worker settings");
    return new Request(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(metadata),
    });
  }
  const plain = [
    "DELETE /",
    "PUT /secrets",
    "PATCH /secrets-bulk",
    "POST /deployments",
    "PUT /schedules",
    "POST /subdomain",
    "POST /assets-upload-session",
    "PUT /content",
    "POST /tails",
  ];
  if (plain.includes(action) || /^DELETE \/(secrets|tails)\/[\w-]+$/.test(action)) {
    const type = request.headers.get("content-type");
    return new Request(url, {
      method,
      headers: type === null ? {} : { "content-type": type },
      body: method === "DELETE" ? null : await request.arrayBuffer(),
    });
  }
  throw new Refused(`Unsupported change to a Worker: ${action}`);
}

function applicationOwner(name: unknown): string | undefined {
  const match = typeof name === "string" && /^(.+)-(agent|jobs)$/.exec(name);
  return match && isTestCopyName(match[1]) ? match[1] : undefined;
}

function checkMetadata(metadata: JsonObject, worker: string, account: string): void {
  onlyFields(
    metadata,
    [
      "main_module",
      "body_part",
      "bindings",
      "keep_bindings",
      "containers",
      "exports",
      "compatibility_date",
      "compatibility_flags",
      "annotations",
      "assets",
      "observability",
      "package_dependencies",
      "tags",
      "logpush",
      "code_update_strategy",
    ],
    "Worker metadata",
  );
  const observability = metadata["observability"];
  if (observability !== undefined) {
    ensureAllowed(isJsonObject(observability), "Invalid observability settings");
    onlyFields(observability, ["enabled", "issues"], "Observability");
  }
  const bindings = metadata["bindings"];
  if (bindings !== undefined) {
    ensureAllowed(Array.isArray(bindings), "Invalid bindings");
    for (const binding of bindings) {
      checkBinding(binding, worker);
    }
  }
  const keep = metadata["keep_bindings"];
  if (keep !== undefined) {
    ensureAllowed(
      Array.isArray(keep) &&
        keep.every(
          (type) =>
            typeof type === "string" &&
            ["plain_text", "json", "secret_text", "secret_key"].includes(type),
        ),
      "Cannot retain resource bindings",
    );
  }
  const classes = metadata["exports"];
  if (classes !== undefined) {
    ensureAllowed(isJsonObject(classes), "Invalid exports");
    for (const [name, value] of Object.entries(classes)) {
      ensureAllowed(
        isJsonObject(value) && value["type"] === "durable-object",
        `Unsupported export ${name}`,
      );
      onlyFields(value, ["type", "storage", "container"], `Export ${name}`);
      ensureAllowed(
        value["container"] === undefined || applicationOwner(value["container"]) === worker,
        `Export ${name}: not this copy's container`,
      );
    }
  }
  const containers = metadata["containers"];
  if (containers !== undefined) {
    ensureAllowed(Array.isArray(containers), "Invalid containers");
    for (const app of containers) {
      ensureAllowed(
        isJsonObject(app) && applicationOwner(app["name"]) === worker,
        "Not this copy's container",
      );
      onlyFields(app, ["name", "class_name", "images"], "Container");
      const images = app["images"];
      ensureAllowed(
        isJsonObject(images) && Object.values(images).every((image) => isImage(image, account)),
        "Unsupported container image",
      );
    }
  }
}

async function upload(
  request: Request,
  worker: string,
  account: string,
  part: string,
): Promise<Request> {
  ensureAllowed(
    request.headers.get("content-type")?.startsWith("multipart/form-data;") === true,
    "Expected multipart upload",
  );
  const form = await request.formData();
  const values = form.getAll(part);
  const value = values[0];
  ensureAllowed(values.length === 1 && value !== undefined, `Expected exactly one ${part} part`);
  const metadata = parseJsonObject(typeof value === "string" ? value : await value.text());
  checkMetadata(metadata, worker, account);
  ensureAllowed(part !== "metadata" || metadata["bindings"] !== undefined, "Missing bindings");
  for (const [name, file] of form) {
    ensureAllowed(
      name === part ||
        (part === "metadata" &&
          typeof file !== "string" &&
          /^[\w./-]+$/.test(name) &&
          name.toLowerCase() !== part),
      `Unexpected upload part ${name}`,
    );
  }
  // Cloudflare must parse the same metadata we checked, even with ambiguous JSON or multipart boundaries.
  form.set(part, JSON.stringify(metadata));
  return new Request(request.url, { method: request.method, body: form });
}

async function lookup(url: string, token: string): Promise<JsonObject> {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "manual",
  });
  ensureAllowed(response.ok, "Cannot verify test resource ownership");
  const data: unknown = await response.json();
  ensureAllowed(isJsonObject(data) && isJsonObject(data["result"]), "Missing resource owner");
  return data["result"];
}

async function checkedRequest(request: Request, account: string, token: string): Promise<Request> {
  const { method } = request;
  const url = new URL(request.url);
  ensureAllowed(url.origin === "https://api.cloudflare.com", "Not the Cloudflare API");
  if (method === "GET" || method === "HEAD") {
    return new Request(url, {
      method,
      headers: { accept: request.headers.get("accept") ?? "*/*" },
    });
  }
  const root = `/client/v4/accounts/${account}/`;
  ensureAllowed(account !== "" && url.pathname.startsWith(root), "Not this account");
  const path = url.pathname.slice(root.length);
  for (const [key, value] of url.searchParams) {
    ensureAllowed(
      (key === "bindings_inherit" && value === "strict") ||
        (key === "excludeScript" && value === "true") ||
        (key === "url_encoded" && value === "true") ||
        (key === "force" && value === "true" && method === "DELETE"),
      `Unsupported deploy parameter ${key}`,
    );
  }
  const operation = `${method} ${path}`;
  const read = (resource: string) => lookup(`${url.origin}${root}${resource}`, token);
  const json = (data: JsonObject, type = "application/json") =>
    new Request(url, { method, headers: { "content-type": type }, body: JSON.stringify(data) });
  const empty = () => new Request(url, { method });
  const script = /^workers\/scripts\/([^/]+)(.*)$/.exec(path);
  const worker = script?.[1];
  if (isTestCopyName(worker)) {
    const action = `${method} ${script?.[2] || "/"}`;
    if (action === "PUT /" || action === "POST /versions") {
      return upload(request, worker, account, "metadata");
    }
    if (
      action === "PATCH /settings" &&
      request.headers.get("content-type")?.startsWith("multipart/")
    ) {
      return upload(request, worker, account, "settings");
    }
    if (
      action === "PATCH /settings" ||
      action === "PATCH /script-settings" ||
      action === "PATCH /bindings"
    ) {
      const metadata = parseJsonObject(await request.text());
      checkMetadata(metadata, worker, account);
      return json(metadata);
    }
    if (action === "DELETE /" || /^DELETE \/(secrets|tails)\/[\w-]+$/.test(action)) {
      return empty();
    }
    if (action === "PUT /secrets") {
      const secret = parseJsonObject(await request.text());
      ensureAllowed(secret["type"] === "secret_text", "Expected a text secret");
      checkBinding(secret, worker);
      return json(secret);
    }
    if (action === "PATCH /secrets-bulk") {
      const body = parseJsonObject(await request.text());
      const secrets = body["secrets"];
      ensureAllowed(isJsonObject(secrets), "Expected secrets");
      for (const secret of Object.values(secrets)) {
        if (secret !== null) {
          ensureAllowed(
            isJsonObject(secret) && secret["type"] === "secret_text",
            "Expected a text secret",
          );
          checkBinding(secret, worker);
        }
      }
      return json({ secrets }, "application/merge-patch+json");
    }
    if (
      action === "POST /assets-upload-session" ||
      action === "POST /subdomain" ||
      action === "POST /tails"
    ) {
      const body = parseJsonObject(await request.text());
      if (action === "POST /subdomain") {
        onlyFields(body, ["enabled", "previews_enabled"], "workers.dev");
      }
      return json(body);
    }
  }
  if (worker !== undefined && !isTestCopyName(worker)) {
    ensureAllowed(!isProtected(worker), `${worker} is cloud-agents itself`);
    return otherWorkerRequest(request, url, `${method} ${script?.[2] || "/"}`);
  }
  if (
    /^POST workers\/observability\/telemetry\/(query|keys|values|live-tail|live-tail\/heartbeat)$/.test(
      operation,
    )
  ) {
    return json(parseJsonObject(await request.text()));
  }
  // `cf workers delete` resolves names to IDs, then deletes the Worker before its applications.
  if (/^DELETE workers\/workers\/[a-f0-9]{32}$/.test(operation)) {
    const target = await read(path);
    ensureAllowed(!isProtected(target["name"]), "Not a Worker an agent may delete");
    return empty();
  }
  if (/^DELETE containers\/applications\/[a-f0-9]{32}$/.test(operation)) {
    const target = await read(path);
    const name = target["name"];
    ensureAllowed(
      applicationOwner(name) !== undefined ||
        (typeof name === "string" && !name.startsWith("cloud-agents")),
      "Not an application an agent may delete",
    );
    return empty();
  }
  if (operation === "POST containers/applications") {
    const body = parseJsonObject(await request.text());
    onlyFields(body, ["name", "scheduling_policy", "durable_objects"], "Container application");
    const objects = body["durable_objects"];
    ensureAllowed(
      body["scheduling_policy"] === "durable_object" && isJsonObject(objects),
      "Expected a Durable Object application",
    );
    onlyFields(objects, ["namespace_id"], "Container namespace");
    const id = objects["namespace_id"];
    ensureAllowed(
      typeof id === "string" && /^[a-f0-9]{32}$/.test(id),
      "Invalid container namespace",
    );
    const namespace = await read(`workers/durable_objects/namespaces/${id}`);
    const owner = namespace["script"];
    ensureAllowed(
      isTestCopyName(owner) && applicationOwner(body["name"]) === owner,
      "Container namespace must belong to this test copy",
    );
    return json(body);
  }
  if (operation === "POST containers/image-preparations") {
    const image = parseJsonObject(await request.text())["image"];
    ensureAllowed(isImage(image, account), "Expected a pinned sandbox or jobs image");
    return json({ image });
  }
  if (operation === "POST containers/registries/registry.cloudflare.com/credentials") {
    const body = parseJsonObject(await request.text());
    const permissions = body["permissions"];
    ensureAllowed(
      Array.isArray(permissions) && permissions.length === 1 && permissions[0] === "pull",
      "Registry access is pull-only",
    );
    onlyFields(body, ["permissions", "expiration_minutes"], "Registry credentials");
    return json(body);
  }
  // Workers Builds: start a build again, cancel one or clear its cache, which change no Worker's settings.
  if (
    /^POST builds\/triggers\/[\w-]+\/(builds|purge_build_cache)$/.test(operation) ||
    /^POST builds\/workers\/[\w-]+\/builds$/.test(operation) ||
    /^PUT builds\/builds\/[\w-]+\/cancel$/.test(operation)
  ) {
    const body = await request.text();
    return body === "" ? empty() : json(parseJsonObject(body));
  }
  throw new Refused("Not a change agents may make");
}

/** Validate a placeholder request before attaching the deploy credential. */
export async function cloudflareRequest(
  request: Request,
  account: string,
  token: string,
): Promise<Request | Response> {
  try {
    const checked = await checkedRequest(request, account, token);
    checked.headers.set("authorization", `Bearer ${token}`);
    return checked;
  } catch (error) {
    const reason =
      typeof error === "object" &&
      error !== null &&
      "refusal" in error &&
      typeof error.refusal === "string"
        ? error.refusal
        : "Malformed or unverifiable request";
    return Response.json(
      { success: false, errors: [{ message: `Cloudflare deploy refused: ${reason}` }] },
      { status: 403 },
    );
  }
}
