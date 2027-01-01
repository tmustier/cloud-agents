import type { JsonObject } from "@earendil-works/pi-durable";
import { NO_DEPLOY_LOGIN } from "./egress-policy";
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

type ReadResource = (resource: string) => Promise<JsonObject>;

function resourceName(name: unknown): name is string {
  return typeof name === "string" && /^[a-zA-Z0-9_-]+$/.test(name);
}

function checkWorker(name: unknown, subject: string): void {
  ensureAllowed(
    resourceName(name) && !isProtected(name.toLowerCase()),
    `${subject}: invalid Worker or cloud-agents itself`,
  );
}

function namespaceId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
}

async function namespaceOwner(id: unknown, read: ReadResource): Promise<string> {
  ensureAllowed(namespaceId(id), "Invalid namespace ID");
  const namespace = await read(`workers/durable_objects/namespaces/${id}`);
  const owner = namespace["script"];
  ensureAllowed(
    resourceName(owner) && (namespace["id"] === undefined || namespace["id"] === id),
    "Invalid namespace owner",
  );
  return owner;
}

function isSameBinding(kept: unknown, given: JsonObject): boolean {
  return (
    isJsonObject(kept) &&
    Object.keys(kept).length === Object.keys(given).length &&
    Object.entries(given).every(
      ([key, value]) => JSON.stringify(kept[key]) === JSON.stringify(value),
    )
  );
}

// agent-rule (not a user rule): 2026-12-27 — Thomas agreed to isolate production while keeping other Workers manageable.
async function checkBinding(
  binding: unknown,
  worker: string,
  read: ReadResource,
  protectedD1Ids?: ReadonlySet<string>,
): Promise<void> {
  ensureAllowed(isJsonObject(binding) && typeof binding["name"] === "string", "Invalid binding");
  const type = binding["type"];
  const subject = `Binding ${binding["name"]} (${String(type)})`;
  const fields = ["type", "name"];
  const copy = isTestCopyName(worker);
  switch (type) {
    case "plain_text":
    case "secret_text":
      ensureAllowed(typeof binding["text"] === "string", `${subject}: invalid text`);
      fields.push("text");
      break;
    case "json":
      fields.push("json");
      break;
    case "assets":
      break;
    // agent-rule (not a user rule): 2026-12-30 — Thomas agreed that test copies may use Cloudflare's video tool, which only reads what it is handed.
    case "media":
      ensureAllowed(copy, `${subject}: unsupported binding`);
      break;
    case "r2_bucket": {
      const bucket = binding["bucket_name"];
      if (copy) {
        ensureAllowed(
          bucket === testStorage.FILES || bucket === testStorage.KB,
          `${subject}: not a test bucket`,
        );
      } else {
        ensureAllowed(
          typeof bucket === "string" && /^[a-z0-9-]+$/.test(bucket) && !LIVE_BUCKETS.has(bucket),
          `${subject}: invalid bucket or cloud-agents bucket`,
        );
        fields.push("jurisdiction");
      }
      fields.push("bucket_name");
      break;
    }
    case "durable_object_namespace": {
      const script = binding["script_name"];
      if (copy) {
        ensureAllowed(
          script === undefined || script === worker,
          `${subject}: must belong to this copy`,
        );
      } else {
        if (script !== undefined) {
          checkWorker(script, subject);
        }
        const id = binding["namespace_id"];
        if (id !== undefined) {
          const owner = await namespaceOwner(id, read);
          checkWorker(owner, subject);
          ensureAllowed(
            script === undefined || owner === script,
            `${subject}: namespace owner mismatch`,
          );
        }
        fields.push("namespace_id", "environment");
      }
      ensureAllowed(
        binding["namespace_id"] !== undefined || typeof binding["class_name"] === "string",
        `${subject}: expected class or namespace ID`,
      );
      fields.push("class_name", "script_name");
      break;
    }
    default:
      ensureAllowed(!copy, `${subject} is not a test binding`);
      switch (type) {
        case "service":
        case "tail_consumer":
          checkWorker(binding["service"], subject);
          fields.push("service", "environment", "entrypoint");
          break;
        case "workflow":
          if (binding["script_name"] !== undefined) {
            checkWorker(binding["script_name"], subject);
          }
          fields.push("workflow_name", "script_name", "class_name");
          break;
        case "kv_namespace":
          ensureAllowed(namespaceId(binding["namespace_id"]), `${subject}: invalid KV namespace`);
          fields.push("namespace_id");
          break;
        case "d1": {
          const d1Id = binding["id"];
          const normalized =
            protectedD1Ids === undefined
              ? undefined
              : new Set([...protectedD1Ids].map((id) => id.toLowerCase()));
          ensureAllowed(
            resourceName(d1Id) && !(normalized?.has(d1Id.toLowerCase()) ?? false),
            `${subject}: invalid or protected D1 ID`,
          );
          fields.push("id");
          break;
        }
        case "hyperdrive":
          ensureAllowed(resourceName(binding["id"]), `${subject}: invalid ID`);
          fields.push("id");
          break;
        case "analytics_engine":
          fields.push("dataset");
          break;
        case "queue":
          fields.push("queue_name", "delivery_delay");
          break;
        case "vectorize":
          fields.push("index_name");
          break;
        case "data_blob":
        case "text_blob":
        case "wasm_module":
          fields.push("part");
          break;
        case "send_email": {
          const live = (await read(`workers/scripts/${worker}/settings`))["bindings"];
          ensureAllowed(
            Array.isArray(live) && live.some((kept) => isSameBinding(kept, binding)),
            `${subject}: may only stay as it is on the live Worker`,
          );
          return;
        }
        case "ai":
        case "browser":
        case "images":
        case "version_metadata":
          break;
        default:
          throw new Refused(`${subject}: unsupported binding`);
      }
  }
  onlyFields(binding, fields, subject);
  for (const [key, value] of Object.entries(binding)) {
    if (key !== "json" && key !== "delivery_delay") {
      ensureAllowed(typeof value === "string", `${subject}: invalid ${key}`);
    }
  }
}

function isImage(image: unknown, account: string): image is string {
  const prefix = `registry.cloudflare.com/${account}/cloud-agents-`;
  return (
    typeof image === "string" &&
    image.startsWith(prefix) &&
    /^(sandbox|jobs|speech)@sha256:[0-9a-f]{64}$/.test(image.slice(prefix.length))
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
// agent-default (not a user rule): 2026-12-30 — matches scripts/e2e-old-copies.mjs 24h cleanup window.
const STALE_E2E_COPY_MS = 24 * 60 * 60 * 1000;

export type TestCopyOwner = { agentId: string; deployedAt: number | null; active?: boolean };

export type CloudflareRequestOptions = {
  agentId?: string;
  testCopyOwner?: (worker: string) => Promise<TestCopyOwner | undefined>;
  /** Told which test copy a request would delete. */
  deletes?: (worker: string) => void;
  allowProtectedLogs?: () => Promise<boolean>;
  protectedD1Ids?: ReadonlySet<string>;
};

async function checkReadPath(
  pathname: string,
  account: string,
  options?: CloudflareRequestOptions,
): Promise<void> {
  if (pathname === "/client/v4/user" || pathname === "/client/v4/accounts") {
    return;
  }
  const accountMatch = /^\/client\/v4\/accounts\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (accountMatch === null) {
    return;
  }
  ensureAllowed(account !== "" && accountMatch[1] === account, "Not this account");
  const path = accountMatch[2] ?? "";
  const bucket = /^r2\/buckets\/([^/]+)(?:\/|$)/.exec(path)?.[1];
  ensureAllowed(
    bucket === undefined || !LIVE_BUCKETS.has(bucket.toLowerCase()),
    "Cannot read cloud-agents R2 buckets",
  );
  ensureAllowed(
    !/^containers\/instances\/[^/]+\/ssh(?:\/|$)/i.test(path),
    "Cannot read container SSH access",
  );
  ensureAllowed(
    !/^storage\/kv\/namespaces\/[^/]+\/values(?:\/|$)/i.test(path),
    "Cannot read KV namespace values",
  );
  if (/^workers\/observability(?:\/|$)/i.test(path)) {
    ensureAllowed(
      (await options?.allowProtectedLogs?.()) === true,
      "Cannot read protected observability data",
    );
  }
  const scriptRead = /^workers\/scripts\/([^/]+)\/([^/]+)/.exec(path);
  if (scriptRead?.[1] !== undefined && isProtected(scriptRead[1].toLowerCase())) {
    // `scripts/live-settings.mjs` reads plain-text bindings from `/settings` when creating test copies.
    ensureAllowed(
      scriptRead[2] === "settings" && path === `workers/scripts/${scriptRead[1]}/settings`,
      "Cannot read protected Worker contents or secrets",
    );
  }
}

// agent-rule (not a user rule): 2026-12-30 — block sandboxes outside the service repo from querying live cloud-agents logs.
function checkObservabilityQuery(operation: string, body: JsonObject): void {
  if (operation.endsWith("live-tail")) {
    const scriptName = body["scriptName"];
    ensureAllowed(
      resourceName(scriptName) && !isProtected(scriptName.toLowerCase()),
      "Live tail must target an unprotected Worker",
    );
    return;
  }
  if (operation.endsWith("live-tail/heartbeat")) {
    return;
  }
  const params = body["parameters"];
  const filters = isJsonObject(params) ? params["filters"] : undefined;
  ensureAllowed(
    Array.isArray(filters),
    "Observability queries must filter by an unprotected service",
  );
  const combination = isJsonObject(params) ? params["filterCombination"] : undefined;
  ensureAllowed(
    combination === undefined ||
      (typeof combination === "string" && combination.toLowerCase() === "and"),
    "Observability queries must use AND filterCombination",
  );
  let hasUnprotectedService = false;
  for (const filter of filters) {
    ensureAllowed(isJsonObject(filter), "Invalid observability filter");
    const key = filter["key"];
    const op = filter["operation"];
    const value = filter["value"];
    if (typeof value === "string" && isProtected(value.toLowerCase())) {
      throw new Refused("Cannot query logs of protected cloud-agents Workers");
    }
    if (
      Array.isArray(value) &&
      value.some((item) => typeof item === "string" && isProtected(item.toLowerCase()))
    ) {
      throw new Refused("Cannot query logs of protected cloud-agents Workers");
    }
    if (
      key === "$metadata.service" &&
      op === "eq" &&
      resourceName(value) &&
      !isProtected(value.toLowerCase())
    ) {
      hasUnprotectedService = true;
    }
  }
  ensureAllowed(
    hasUnprotectedService,
    "Observability queries must filter $metadata.service to an unprotected Worker",
  );
}

// agent-rule (not a user rule): 2026-12-30 — prevent one sandbox from overwriting another agent's test copy or deleting an active run's copy.
async function checkTestCopyOwnership(
  worker: string,
  method: string,
  options: CloudflareRequestOptions | undefined,
): Promise<void> {
  if (!isTestCopyName(worker) || options?.testCopyOwner === undefined) {
    return;
  }
  const owner = await options.testCopyOwner(worker);
  if (owner === undefined || owner.agentId === options.agentId) {
    return;
  }
  const isInactiveDelete = method === "DELETE" && owner.active === false;
  const isStaleE2eDelete =
    method === "DELETE" &&
    worker.startsWith("cloud-agents-test-e2e-") &&
    owner.deployedAt !== null &&
    Date.now() - owner.deployedAt >= STALE_E2E_COPY_MS;
  ensureAllowed(
    isInactiveDelete || isStaleE2eDelete,
    `Test copy ${worker} belongs to another agent`,
  );
}

function checkMigrations(value: unknown): void {
  ensureAllowed(isJsonObject(value), "Invalid migrations");
  onlyFields(
    value,
    [
      "old_tag",
      "new_tag",
      "steps",
      "new_classes",
      "new_sqlite_classes",
      "renamed_classes",
      "deleted_classes",
      "transferred_classes",
    ],
    "Migrations",
  );
  const steps = value["steps"];
  if (steps !== undefined) {
    ensureAllowed(Array.isArray(steps), "Invalid migration steps");
    for (const step of steps) {
      checkMigrations(step);
    }
  }
  const transfers = value["transferred_classes"];
  if (transfers !== undefined) {
    ensureAllowed(Array.isArray(transfers), "Invalid transfers");
    for (const transfer of transfers) {
      ensureAllowed(isJsonObject(transfer), "Invalid transfer");
      onlyFields(transfer, ["from", "from_script", "to"], "Transfer");
      checkWorker(transfer["from_script"], "Transfer");
    }
  }
}

function applicationOwner(name: unknown): string | undefined {
  const match = typeof name === "string" && /^(.+)-(agent|jobs|speech)$/.exec(name);
  return match && isTestCopyName(match[1]) ? match[1] : undefined;
}

function allowedApplication(name: unknown, worker: string): boolean {
  return isTestCopyName(worker)
    ? applicationOwner(name) === worker
    : resourceName(name) && !name.toLowerCase().startsWith("cloud-agents");
}

async function checkMetadata(
  metadata: JsonObject,
  worker: string,
  account: string,
  read: ReadResource,
  protectedD1Ids?: ReadonlySet<string>,
): Promise<void> {
  const copy = isTestCopyName(worker);
  const otherFields = [
    "migrations",
    "tail_consumers",
    "streaming_tail_consumers",
    "limits",
    "usage_model",
    "keep_assets",
    "smart_placement",
    "capnp_schema",
    "cache_options",
  ];
  if (!copy) {
    if (metadata["migrations"] !== undefined) {
      checkMigrations(metadata["migrations"]);
    }
    for (const field of ["tail_consumers", "streaming_tail_consumers"]) {
      const consumers = metadata[field];
      if (consumers !== undefined) {
        ensureAllowed(Array.isArray(consumers), "Invalid tail consumers");
        for (const consumer of consumers) {
          ensureAllowed(isJsonObject(consumer), "Invalid tail consumer");
          onlyFields(consumer, ["service", "environment", "entrypoint"], "Tail consumer");
          checkWorker(consumer["service"], "Tail consumer");
        }
      }
    }
  }
  onlyFields(
    metadata,
    [
      ...(copy ? [] : otherFields),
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
      "placement",
    ],
    "Worker metadata",
  );
  const placement = metadata["placement"];
  if (copy && placement !== undefined) {
    ensureAllowed(isJsonObject(placement), "Invalid placement");
    onlyFields(placement, ["mode", "region", "host", "hostname"], "Placement");
    ensureAllowed(
      Object.values(placement).every((value) => typeof value === "string"),
      "Invalid placement",
    );
  }
  const observability = metadata["observability"];
  if (copy && observability !== undefined) {
    ensureAllowed(isJsonObject(observability), "Invalid observability settings");
    onlyFields(observability, ["enabled", "issues"], "Observability");
  }
  const bindings = metadata["bindings"];
  if (bindings !== undefined) {
    ensureAllowed(Array.isArray(bindings), "Invalid bindings");
    for (const binding of bindings) {
      await checkBinding(binding, worker, read, protectedD1Ids);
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
        value["container"] === undefined || allowedApplication(value["container"], worker),
        `Export ${name}: not this copy's container`,
      );
    }
  }
  const containers = metadata["containers"];
  if (containers !== undefined) {
    ensureAllowed(Array.isArray(containers), "Invalid containers");
    for (const app of containers) {
      ensureAllowed(
        isJsonObject(app) && allowedApplication(app["name"], worker),
        "Not this copy's container",
      );
      onlyFields(app, ["name", "class_name", "images"], "Container");
      const images = app["images"];
      ensureAllowed(
        isJsonObject(images) &&
          Object.values(images).every((image) => !copy || isImage(image, account)),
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
  read: ReadResource,
  protectedD1Ids?: ReadonlySet<string>,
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
  await checkMetadata(metadata, worker, account, read, protectedD1Ids);
  ensureAllowed(
    !isTestCopyName(worker) || part !== "metadata" || metadata["bindings"] !== undefined,
    "Missing bindings",
  );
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
  ensureAllowed(response.ok, "Cannot verify resource ownership");
  const data: unknown = await response.json();
  ensureAllowed(
    isJsonObject(data) && data["success"] !== false && isJsonObject(data["result"]),
    "Missing resource owner",
  );
  return data["result"];
}

async function checkedRequest(
  request: Request,
  account: string,
  token: string,
  options?: CloudflareRequestOptions,
): Promise<Request> {
  const { method } = request;
  const url = new URL(request.url);
  ensureAllowed(url.origin === "https://api.cloudflare.com", "Not the Cloudflare API");
  ensureAllowed(
    /^\/client\/v4(?:\/[\w-]+(?:\.[\w-]+)*)+$/.test(url.pathname) && !url.hash,
    "Noncanonical API path",
  );
  if (method === "GET" || method === "HEAD") {
    await checkReadPath(url.pathname, account, options);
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
  // `wrangler delete` names a Worker by its service, which is the same Worker as the script of that name.
  const script =
    /^workers\/scripts\/([^/]+)(.*)$/.exec(path) ??
    (method === "DELETE" ? /^workers\/services\/([^/]+)()$/.exec(path) : null);
  const worker = script?.[1];
  if (worker !== undefined) {
    checkWorker(worker, worker);
    const copy: boolean = isTestCopyName(worker);
    ensureAllowed(copy || !isTestCopyName(worker.toLowerCase()), "Noncanonical copy name");
    if (copy) {
      await checkTestCopyOwnership(worker, method, options);
    }
    const action = `${method} ${script?.[2] || "/"}`;
    if (action === "PUT /" || action === "POST /versions" || (!copy && action === "PUT /content")) {
      return upload(request, worker, account, "metadata", read, options?.protectedD1Ids);
    }
    if (
      action === "PATCH /settings" &&
      request.headers.get("content-type")?.startsWith("multipart/")
    ) {
      return upload(request, worker, account, "settings", read, options?.protectedD1Ids);
    }
    if (
      action === "PATCH /settings" ||
      action === "PATCH /script-settings" ||
      action === "PATCH /bindings"
    ) {
      const metadata = parseJsonObject(await request.text());
      await checkMetadata(metadata, worker, account, read, options?.protectedD1Ids);
      return json(metadata);
    }
    if (action === "DELETE /" && copy) {
      options?.deletes?.(worker);
    }
    if (action === "DELETE /" || /^DELETE \/(secrets|tails)\/[\w-]+$/.test(action)) {
      return empty();
    }
    if (action === "PUT /secrets") {
      const secret = parseJsonObject(await request.text());
      ensureAllowed(secret["type"] === "secret_text", "Expected a text secret");
      await checkBinding(secret, worker, read);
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
          await checkBinding(secret, worker, read);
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
    if (!copy && (action === "POST /deployments" || action === "PUT /schedules")) {
      const type = request.headers.get("content-type");
      return new Request(url, {
        method,
        headers: type === null ? {} : { "content-type": type },
        body: await request.arrayBuffer(),
      });
    }
  }
  if (
    /^POST workers\/observability\/telemetry\/(query|keys|values|live-tail|live-tail\/heartbeat)$/.test(
      operation,
    )
  ) {
    const body = parseJsonObject(await request.text());
    if (!(await options?.allowProtectedLogs?.())) {
      checkObservabilityQuery(operation, body);
    }
    return json(body);
  }
  // `cf workers delete` resolves names to IDs, then deletes the Worker before its applications.
  if (/^DELETE workers\/workers\/[a-f0-9]{32}$/.test(operation)) {
    const target = await read(path);
    checkWorker(target["name"], "Worker deletion");
    if (typeof target["name"] === "string") {
      await checkTestCopyOwnership(target["name"], method, options);
      if (isTestCopyName(target["name"])) {
        options?.deletes?.(target["name"]);
      }
    }
    return empty();
  }
  if (/^DELETE containers\/applications\/[a-f0-9]{32}$/.test(operation)) {
    const target = await read(path);
    const name = target["name"];
    const owner = applicationOwner(name);
    ensureAllowed(
      owner !== undefined || (resourceName(name) && !name.toLowerCase().startsWith("cloud-agents")),
      "Not an application an agent may delete",
    );
    if (owner !== undefined) {
      await checkTestCopyOwnership(owner, method, options);
    }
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
    const owner = await namespaceOwner(id, read);
    ensureAllowed(
      isTestCopyName(owner) && applicationOwner(body["name"]) === owner,
      "Container namespace must belong to this test copy",
    );
    await checkTestCopyOwnership(owner, method, options);
    return json(body);
  }
  if (operation === "POST containers/image-preparations") {
    const image = parseJsonObject(await request.text())["image"];
    ensureAllowed(isImage(image, account), "Expected a pinned sandbox, jobs or speech image");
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
  throw new Refused("Not a change agents may make");
}

/** The test copy that `request` uploads. */
export function deployedTestCopy({ method, url }: Request): string | undefined {
  const [, worker, rest] =
    /\/workers\/scripts\/([^/]+)(\/versions)?$/.exec(new URL(url).pathname) ?? [];
  return isTestCopyName(worker) && method === (rest === undefined ? "PUT" : "POST")
    ? worker
    : undefined;
}

/** Validate a placeholder request before attaching the deploy credential. */
export async function cloudflareRequest(
  request: Request,
  account: string,
  token: string | undefined,
  options?: CloudflareRequestOptions,
): Promise<Request | Response> {
  try {
    ensureAllowed(token !== undefined && token !== "", NO_DEPLOY_LOGIN);
    const checked = await checkedRequest(request, account, token, options);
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
