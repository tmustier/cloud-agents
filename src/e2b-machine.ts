import { adaptive, allocation, memoryTier } from "./sandbox-size";
import { SAMPLE_MEMORY } from "./sandbox-usage";
import { GuestNetwork } from "./guest-network";
import { E2B_BOOTSTRAP } from "./e2b-bootstrap";
import { e2bExec } from "./e2b-process";
import type { E2bCall } from "./e2b-api";
import { parseJsonObject } from "./parse";
import { IMAGE, READY, CA } from "./sandbox-machine";
import type {
  MachineNetwork,
  ProcessOptions,
  RangeSource,
  SandboxMachine,
} from "./sandbox-machine";
import { E2B_UNSUPPORTED } from "./sandbox-provider";
import zstd from "./e2b-zstd.py?raw";

export type E2bLease = { id: string; until: number; cpu: number; memory: number };
type E2bOptions = {
  load: () => E2bLease | undefined;
  save: (lease: E2bLease | undefined) => void;
  call: (call: E2bCall) => Promise<Response>;
  daemon: () => Promise<Response>;
  proxy?: boolean;
};

// agent-default (not a user rule): 2026-12-30 — renew the crash backstop from the durable idle check, not every command.
const LEASE_SECONDS = 300;
const RENEW_BEFORE_MS = (LEASE_SECONDS * 1000) / 2;

// agent-default (not a user rule): 2026-12-30 — four independent envd streams delivered 128 MiB in 9.5s, vs 37s serially.
const UPLOAD_LANES = 4;
const WRITE_RANGE = `import os, shutil, sys
path, offset, length = sys.argv[1:]
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600), 'wb') as output:
    output.seek(int(offset))
    shutil.copyfileobj(sys.stdin.buffer, output)
    if output.tell() != int(offset) + int(length):
        sys.exit('short or oversized input')`;

export class E2bMachine implements SandboxMachine {
  readonly instance = "e2b";
  readonly image = "e2b/base";
  #proxy?: GuestNetwork;
  readonly network: "proxy" | "offline";
  readonly builtInSkills = false;
  readonly antigravity = false;
  readonly desktop = false;
  get shellEnv(): SandboxMachine["shellEnv"] {
    const root = { HOME: "/root", LANG: "C.UTF-8" };
    if (this.network === "offline") {
      return root;
    }
    return {
      ...root,
      ...proxyEnv,
      BASH_ENV: "/run/agent-environment",
      GH_TOKEN: "added-by-egress",
      GIT_TERMINAL_PROMPT: "0",
    };
  }
  readonly #options: E2bOptions;
  #lease: E2bLease | undefined;
  #rate = 0;
  constructor(options: E2bOptions) {
    this.#options = options;
    this.network = options.proxy ? "proxy" : "offline";
    this.#lease = options.load();
    if (this.#lease) {
      this.#rate = hourly(this.#lease);
    }
  }
  get memoryTier() {
    const memoryMib = this.#lease?.memory ?? 2048;
    return { size: memoryTier(memoryMib), memoryMib, vcpu: this.#lease?.cpu ?? 2 };
  }
  get running() {
    return this.#lease !== undefined && this.#lease.until > Date.now();
  }
  get renewAt() {
    return this.running && this.#lease ? this.#lease.until - RENEW_BEFORE_MS : undefined;
  }
  get paused() {
    return this.#lease !== undefined && !this.running;
  }
  #keep(lease: E2bLease | undefined) {
    this.#lease = lease;
    if (lease) {
      this.#rate = hourly(lease);
    }
    this.#options.save(lease);
  }
  async configure({ egress, routed, allowedDomains }: MachineNetwork) {
    if (routed || (this.network === "offline" && allowedDomains !== undefined)) {
      throw new Error(E2B_UNSUPPORTED);
    }
    if (this.network === "proxy") {
      this.#proxy ??= new GuestNetwork(async (id) => {
        const binding = egress();
        if (!binding.guestTunnel) {
          throw new Error("This Worker cannot tunnel a guest network");
        }
        return binding.guestTunnel({ provider: "e2b", id });
      });
    }
  }
  async ensureNetwork() {
    if (this.#lease && this.running && this.network === "proxy") {
      if (!this.#proxy) {
        throw new Error("Guest network not configured");
      }
      await this.#proxy.ensure(this.#lease.id);
    }
  }
  async start(instance = "compact"): Promise<"fresh" | "resumed"> {
    const memoryMib = allocation(adaptive(instance) ? instance : "compact").memoryMib;
    if (this.#lease && adaptive(instance) && this.#lease.memory < memoryMib) {
      await this.destroy();
    }
    const prior = this.#lease;
    const timeout = LEASE_SECONDS;
    const until = Date.now() + 1000 * timeout;
    const resumed =
      prior && (await this.#options.call({ action: "connect", id: prior.id, timeout }));
    const response =
      resumed && resumed.status !== 404
        ? resumed
        : await this.#options.call({
            action: "create",
            memoryMib,
            attempt: crypto.randomUUID(),
            timeout,
          });
    const { id, cpu, memory } = parseJsonObject(await response.text());
    if (typeof id !== "string" || typeof cpu !== "number" || typeof memory !== "number") {
      throw new Error("E2B did not report its machine size");
    }
    this.#keep({ id, cpu, memory, until });
    if (resumed?.ok) {
      return "resumed";
    }
    try {
      if (cpu !== 2 || memory !== memoryMib) {
        throw new Error(
          `E2B allocated ${cpu} vCPUs and ${memory} MiB instead of 2 vCPUs and ${memoryMib} MiB`,
        );
      }
      const daemon = await this.#options.daemon();
      if (!daemon.ok || !daemon.body) {
        throw new Error("Missing Linux pi-env daemon");
      }
      const install = await this.#process(
        [
          "sh",
          "-ec",
          `mkdir -p /workspace /usr/local/bin
gzip -dc > /usr/local/bin/pi-env
chmod +x /usr/local/bin/pi-env
if ! command -v zstd >/dev/null; then
cat > /usr/local/bin/zstd <<'PY'
${zstd}
PY
chmod +x /usr/local/bin/zstd
fi
${this.network === "proxy" ? E2B_BOOTSTRAP : ""}
printf '%s' '${this.image}' > ${IMAGE}
touch ${READY}
${SAMPLE_MEMORY}`,
        ],
        { stdin: daemon.body },
      );
      const { exitCode, stderr } = await install.output();
      if (exitCode !== 0) {
        throw new Error(`E2B setup failed: ${new TextDecoder().decode(stderr)}`);
      }
      return "fresh";
    } catch (error) {
      await this.destroy();
      throw error;
    }
  }
  async stageFile(path: string, { size, read }: RangeSource) {
    const span = Math.ceil(size / UPLOAD_LANES);
    const writes = Array.from({ length: UPLOAD_LANES }, async (_, index) => {
      const offset = index * span;
      if (offset >= size) {
        return;
      }
      const length = Math.min(span, size - offset);
      const stdin = await read(offset, length);
      const process = await this.#process(
        ["python3", "-I", "-c", WRITE_RANGE, path, String(offset), String(length)],
        { stdin },
      );
      if ((await process.exitCode) !== 0) {
        throw new Error("E2B could not write a file range");
      }
    });
    const failed = (await Promise.allSettled(writes)).find(
      (result) => result.status === "rejected",
    );
    if (failed) {
      throw failed.reason;
    }
  }
  async exec(argv: Array<string>, options?: ProcessOptions) {
    return this.#process(
      argv,
      this.network === "proxy" ? { ...options, env: { ...proxyEnv, ...options?.env } } : options,
    );
  }
  async #process(argv: Array<string>, options?: ProcessOptions) {
    const lease = this.#lease;
    if (!lease || !this.running) {
      throw new Error("The E2B sandbox is asleep");
    }
    return e2bExec(
      // Worker RPC cannot serialize an AbortSignal. Cancellation reaches envd as SendSignal.
      (path, { signal: _, ...init }) =>
        this.#options.call({
          action: "process",
          id: lease.id,
          request: new Request(`https://envd.internal${path}`, init),
        }),
      argv,
      options,
    );
  }
  async setInactivityTimeout() {
    const lease = this.#lease;
    if (!lease || !this.running || lease.until - Date.now() > RENEW_BEFORE_MS) {
      return;
    }
    const until = Date.now() + LEASE_SECONDS * 1000;
    const response = await this.#options.call({
      action: "renew",
      id: lease.id,
      timeout: LEASE_SECONDS,
    });
    if (this.#lease === lease) {
      this.#keep({ ...lease, until: response.ok ? until : 0 });
    }
  }
  async pause() {
    await this.#proxy?.disconnect();
    const lease = this.#lease;
    if (lease) {
      const response = await this.#options.call({ action: "pause", id: lease.id });
      this.#keep(response.status === 404 ? undefined : { ...lease, until: 0 });
    }
  }
  async destroy() {
    await this.#proxy?.disconnect();
    if (this.#lease) {
      await this.#options.call({ action: "remove", id: this.#lease.id });
      this.#keep(undefined);
    }
  }
  allocation(_instance: string, ms: number) {
    return (ms * this.#rate) / 3_600_000;
  }
}

// https://e2b.dev/pricing
function hourly({ cpu, memory }: E2bLease) {
  return cpu * 0.0504 + (memory / 1024) * 0.0162;
}

// agent-default (not a user rule): 2026-12-30 — the guest proxy listens on loopback; local services stay local.
const proxy = "http://127.0.0.1:18443";
const local = "localhost,127.0.0.1,::1";
const proxyEnv = {
  HTTP_PROXY: proxy,
  HTTPS_PROXY: proxy,
  http_proxy: proxy,
  https_proxy: proxy,
  NO_PROXY: local,
  no_proxy: local,
  NODE_EXTRA_CA_CERTS: CA,
  NODE_USE_ENV_PROXY: "1",
  SSL_CERT_FILE: CA,
  GIT_SSL_CAINFO: CA,
  REQUESTS_CA_BUNDLE: CA,
  CURL_CA_BUNDLE: CA,
};
