// What the server costs an isolate that runs it, as workerd runs the offline build: the files it loads before it answers
// anything, how long it takes to start, and what its heap holds with no agents and once some have worked.
// npm run server:cost -- [--agents 8] [--build folder] [--snapshots folder] [--texts 5]
// The heap is what a snapshot of it holds after a collection, texts of the code included, which V8 keeps outside what
// `Runtime.getHeapUsage` counts. --build measures a folder of `buildOffline` instead of what the source is by now,
// --snapshots keeps the snapshots for Chrome's Memory panel, --texts lists the largest texts in the heap.
// A collection drops the bytecode of functions that haven't run lately, so `code` is lower than a busy isolate's.
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { setTimeout as rest } from "node:timers/promises";
import { parseArgs, parseEnv, promisify } from "node:util";
import { Miniflare, MiniflareWorkerConfigSchema } from "miniflare";
import { parseAst } from "rolldown/parseAst";
import { buildOffline } from "../offline/built.ts";

const ROOT = join(import.meta.dirname, "..");
const WORKER = ".cloudflare/output/v1/workers/default";
const { values } = parseArgs({
  options: {
    agents: { type: "string", default: "8" },
    build: { type: "string" },
    snapshots: { type: "string" },
    texts: { type: "string", default: "0" },
  },
});
const build = values.build ?? (await buildOffline());
const bundle = join(build, WORKER, "bundle");
const mb = (bytes) => (bytes / 1e6).toFixed(2);

function loadedAtStart() {
  const sizes = new Map();
  const visit = (file) => {
    if (sizes.has(file)) {
      return;
    }
    sizes.set(file, statSync(file).size);
    for (const node of parseAst(readFileSync(file, "utf8")).body) {
      const from = "source" in node ? node.source?.value : undefined;
      if (typeof from === "string" && from.startsWith(".")) {
        visit(join(dirname(file), from));
      }
    }
  };
  visit(join(bundle, "index.js"));
  const all = readdirSync(bundle, { recursive: true }).filter((file) => file.endsWith(".js"));
  const total = all.reduce((sum, file) => sum + statSync(join(bundle, file)).size, 0);
  const atStart = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  console.log(
    `Loaded before the first answer: ${mb(atStart)} MB in ${sizes.size} files, of ${mb(total)} MB in ${all.length}`,
  );
  for (const [file, size] of [...sizes].toSorted((a, b) => b[1] - a[1]).slice(0, 4)) {
    console.log(`  ${mb(size).padStart(6)} MB ${relative(bundle, file)}`);
  }
}

async function startup() {
  const profile = join(mkdtempSync(join(tmpdir(), "server-cost-")), "start.cpuprofile");
  // agent-default (not a user rule): 2027-01-02 — five starts, of which the middle one is reported.
  const runs = [];
  for (let run = 0; run < 5; run++) {
    const { stdout } = await promisify(execFile)(
      join(ROOT, "node_modules/.bin/cf"),
      ["workers", "check", "--prebuilt", "--mode", "offline", "--outfile", profile],
      { cwd: build, env: { ...process.env, CLOUD_AGENTS_OFFLINE: "1" } },
    );
    runs.push(JSON.parse(stdout.slice(stdout.indexOf("{"))).startup.activeTimeMs);
  }
  rmSync(dirname(profile), { recursive: true, force: true });
  runs.sort((a, b) => a - b);
  console.log(
    `Start under workerd: ${runs[2].toFixed(0)} ms (${runs[0].toFixed(0)} to ${runs[4].toFixed(0)} in five); Cloudflare allows a second on its machines`,
  );
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

function modules() {
  const files = readdirSync(bundle, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && !entry.name.endsWith(".map"),
  );
  return Object.fromEntries(
    files.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const contents = readFileSync(path);
      return [
        relative(bundle, path),
        entry.name.endsWith(".wasm")
          ? { type: "wasm", contents: new Uint8Array(contents) }
          : { type: "esm", contents: contents.toString("utf8") },
      ];
    }),
  );
}

async function served() {
  const worker = join(build, WORKER);
  const {
    manifest: _,
    assets,
    env,
    ...config
  } = JSON.parse(readFileSync(join(worker, "worker.config.json"), "utf8"));
  const bindings = { ...env };
  for (const [name, value] of Object.entries(
    parseEnv(readFileSync(join(ROOT, ".dev.vars.offline"), "utf8")),
  )) {
    bindings[name] = { type: "text", value: value ?? "" };
  }
  const state = mkdtempSync(join(tmpdir(), "server-cost-"));
  const [port, inspectorPort] = [await freePort(), await freePort()];
  const server = new Miniflare({
    port,
    inspectorPort,
    resourcePersistencePath: state,
    telemetry: { enabled: false },
    workers: [
      {
        config: MiniflareWorkerConfigSchema.parse({
          ...config,
          env: bindings,
          assets: { ...assets, directory: join(worker, "assets"), hasUserWorker: true },
          manifest: { mainModule: "index.js", modulesRoot: bundle, modules: modules() },
        }),
      },
    ],
  });
  await server.ready;
  return {
    url: `http://127.0.0.1:${port}`,
    inspectorPort,
    stop: async () => {
      await server.dispose();
      rmSync(state, { recursive: true, force: true });
    },
  };
}

async function inspector(port, url) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = targets.find(({ id }) => id.startsWith("core:user:")) ?? targets[0];
  const socket = new WebSocket(target.webSocketDebuggerUrl.replace("localhost", "127.0.0.1"));
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  const waiting = new Map();
  let chunks = [];
  let calls = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.method === "HeapProfiler.addHeapSnapshotChunk") {
      chunks.push(message.params.chunk);
    } else if (message.id !== undefined) {
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++calls;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("HeapProfiler.enable");
  return {
    snapshot: async () => {
      // workerd answers a collection only once its isolate next runs, which a request makes it do.
      for (let round = 0; round < 3; round++) {
        let isCollected = false;
        const collected = send("HeapProfiler.collectGarbage").then(() => (isCollected = true));
        while (!isCollected) {
          await fetch(url);
          await rest(20);
        }
        await collected;
      }
      chunks = [];
      await send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
      return chunks.join("");
    },
    close: () => socket.close(),
  };
}

function report(when, text) {
  const { snapshot, nodes, strings } = JSON.parse(text);
  const fields = snapshot.meta.node_fields;
  const types = snapshot.meta.node_types[0];
  const [type, name, size] = ["type", "name", "self_size"].map((field) => fields.indexOf(field));
  const kinds = new Map();
  const texts = [];
  let all = 0;
  for (let at = 0; at < nodes.length; at += fields.length) {
    const kind = types[nodes[at + type]].replace(/^(?:concatenated |sliced )/, "");
    kinds.set(kind, (kinds.get(kind) ?? 0) + nodes[at + size]);
    all += nodes[at + size];
    // agent-default (not a user rule): 2027-01-02 — a text this large is a file of the build or a list read from one.
    if (kind === "string" && nodes[at + size] > 100_000) {
      texts.push([nodes[at + size], strings[nodes[at + name]].slice(0, 60).replaceAll("\n", " ")]);
    }
  }
  const most = [...kinds].toSorted((a, b) => b[1] - a[1]).slice(0, 6);
  console.log(
    `${when}: ${mb(all)} MB in the heap (${most.map(([kind, bytes]) => `${kind} ${mb(bytes)}`).join(", ")}); texts over 100 KB ${mb(texts.reduce((sum, [bytes]) => sum + bytes, 0))} MB`,
  );
  for (const [bytes, start] of texts
    .toSorted((a, b) => b[0] - a[0])
    .slice(0, Number(values.texts))) {
    console.log(`  ${mb(bytes).padStart(6)} MB ${start}`);
  }
  if (values.snapshots !== undefined) {
    writeFileSync(join(values.snapshots, `${when.replaceAll(/\W+/g, "-")}.heapsnapshot`), text);
  }
}

loadedAtStart();
await startup();
const server = await served();
const api = async (method, path, body) => {
  const response = await fetch(`${server.url}${path}`, {
    method,
    headers: { authorization: "Bearer offline", "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return response.json();
};
await fetch(server.url);
const heap = await inspector(server.inspectorPort, server.url);
report("No threads yet", await heap.snapshot());
const agents = Number(values.agents);
if (agents > 0) {
  await api("PUT", "/credentials/anthropic", { type: "api_key", key: "offline" });
  const ids = [];
  for (let at = 1; at <= agents; at++) {
    const started = await api("POST", "/agents", {
      task: `number ${at}\n/tool_search {"query":"schedule 1"}`,
    });
    ids.push(started.id);
  }
  for (const id of ids) {
    for (;;) {
      const transcript = await api("GET", `/agents/${id}/transcript`);
      if (Array.isArray(transcript) && transcript.at(-1)?.role === "assistant") {
        break;
      }
      await rest(100);
    }
  }
  report(`${agents} agents worked`, await heap.snapshot());
}
heap.close();
await server.stop();
process.exit();
