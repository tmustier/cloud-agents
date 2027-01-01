import { KB_BOOTSTRAP } from "./remote-bootstrap";
import { adaptive, allocation, memoryTier, within } from "./sandbox-size";
import type { Ladder, Size } from "./sandbox-size";
import { CPU_BUSY, SAMPLE_USAGE } from "./sandbox-usage";
import { GuestNetwork } from "./guest-network";
import { parseJsonObject } from "./parse";
import { IMAGE, READY, CA } from "./sandbox-machine";
import type {
  GuestAddress,
  MachineNetwork,
  MachineProcess,
  ProcessOptions,
  RangeSource,
  SandboxMachine,
} from "./sandbox-machine";

export type LegacyRemoteLease = {
  readonly id: string;
  readonly until: number | null;
  readonly cpu: number;
  readonly memory: number;
  readonly phase?: undefined;
};

export type RemoteLeaseState =
  | {
      readonly phase: "starting";
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
      readonly until: number | null;
    }
  | {
      readonly phase: "running";
      readonly capped?: boolean;
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
      readonly until: number | null;
    }
  | {
      readonly phase: "paused";
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
    }
  | {
      readonly phase: "dead";
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
    };

export type RemoteLease = RemoteLeaseState | LegacyRemoteLease;

export type RemoteLeaseEvent =
  | {
      readonly kind: "created";
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
      readonly until: number | null;
    }
  | { readonly kind: "installed" }
  | {
      readonly kind: "resumed";
      readonly capped?: boolean;
      readonly id: string;
      readonly cpu: number;
      readonly memory: number;
      readonly until: number | null;
    }
  | { readonly kind: "renewed"; readonly until: number; readonly capped?: boolean }
  | { readonly kind: "renewFailed"; readonly status: number }
  | { readonly kind: "paused" }
  | { readonly kind: "died" };

/** Lazily migrates a stored legacy `{ id, cpu, memory, until }` record into an explicit lease phase. */
export function normalizeRemoteLease(
  raw: RemoteLease | undefined,
  now = Date.now(),
): RemoteLeaseState | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw.phase !== undefined) {
    return raw;
  }
  if (raw.until === null || raw.until > now) {
    return {
      phase: "running",
      id: raw.id,
      cpu: raw.cpu,
      memory: raw.memory,
      until: raw.until,
    };
  }
  return {
    phase: "paused",
    id: raw.id,
    cpu: raw.cpu,
    memory: raw.memory,
  };
}

export function isRemoteLeaseRunning(
  lease: RemoteLeaseState | undefined,
  now = Date.now(),
): boolean {
  return lease?.phase === "running" && (lease.until === null || lease.until > now);
}

export function isRemoteLeasePaused(
  lease: RemoteLeaseState | undefined,
  now = Date.now(),
): boolean {
  return (
    lease?.phase === "paused" ||
    (lease?.phase === "running" && lease.until !== null && lease.until <= now)
  );
}

export function remoteLeaseRenewAt(
  lease: RemoteLeaseState | undefined,
  renewalSeconds: number | undefined,
  now = Date.now(),
): number | undefined {
  return lease?.phase === "running" &&
    !lease.capped &&
    lease.until !== null &&
    lease.until > now &&
    renewalSeconds !== undefined
    ? lease.until - renewalSeconds * 500
    : undefined;
}

/** Pure transition function for remote VM lease phases (`starting | running | paused | dead`). */
export function transitionRemoteLease(
  lease: RemoteLeaseState | undefined,
  event: RemoteLeaseEvent,
): RemoteLeaseState | undefined {
  switch (event.kind) {
    case "created":
      return {
        phase: "starting",
        id: event.id,
        cpu: event.cpu,
        memory: event.memory,
        until: event.until,
      };
    case "installed":
      if (lease?.phase !== "starting") {
        return lease;
      }
      return {
        phase: "running",
        id: lease.id,
        cpu: lease.cpu,
        memory: lease.memory,
        until: lease.until,
      };
    case "resumed":
      return {
        phase: "running",
        id: event.id,
        cpu: event.cpu,
        memory: event.memory,
        until: event.until,
        capped: event.capped,
      };
    case "renewed":
      if (lease?.phase !== "running") {
        return lease;
      }
      return { ...lease, until: event.until, capped: event.capped };
    case "renewFailed":
      if (lease?.phase !== "running") {
        return lease;
      }
      if (event.status === 404) {
        return { phase: "dead", id: lease.id, cpu: lease.cpu, memory: lease.memory };
      }
      if (event.status === 409) {
        return { phase: "paused", id: lease.id, cpu: lease.cpu, memory: lease.memory };
      }
      return lease;
    case "paused":
      if (lease === undefined || lease.phase === "dead") {
        return lease;
      }
      return { phase: "paused", id: lease.id, cpu: lease.cpu, memory: lease.memory };
    case "died":
      if (lease === undefined) {
        return undefined;
      }
      return { phase: "dead", id: lease.id, cpu: lease.cpu, memory: lease.memory };
  }
}

// Sailbox's edge answers 413 to a whole knowledge base.
// agent-default (not a user rule): 2027-01-01 — each connection carried 4 to 5 MB/s from Europe to E2B: 422 MB took 25 s
// over four and 15 s over seven.
const PART_BYTES = 64 * 1024 * 1024;
const UPLOAD_LANES = 8;

export type RemoteSize = { cpu: number; memoryMib: number; diskGb: number };

export type RemoteOptions = {
  load: () => RemoteLease | undefined;
  save: (lease: RemoteLease | undefined) => void;
  call: (
    call:
      | ({ action: "create"; attempt: string } & RemoteSize)
      | { action: "connect"; id: string; atLeast?: RemoteSize }
      | { action: "pause" | "remove"; id: string }
      | { action: "process"; id: string; request: Request },
  ) => Promise<Response>;
  daemon: () => Promise<Response>;
  proxy?: boolean;
  renewal?: { seconds: number; renew: (id: string) => Promise<Response> };
  /** To measure whether smaller parts, more at once, get there sooner; removed once that is decided. */
  measured?: { bytes: number; lanes: number };
};
export type RemoteExec = (
  request: (path: string, init: RequestInit) => Promise<Response>,
  argv: Array<string>,
  options?: ProcessOptions,
) => Promise<MachineProcess>;

export abstract class RemoteMachine implements SandboxMachine {
  abstract readonly instance: GuestAddress["provider"];
  abstract readonly image: string;
  abstract readonly label: string;
  abstract readonly unsupported: string;
  abstract readonly sizes: Ladder;
  /** Whether a machine that exists can be given a larger size. */
  protected readonly resizes: boolean = false;
  protected abstract install(): Promise<void>;
  protected abstract run: RemoteExec;
  abstract allocation(instance: string, ms: number): number | undefined;

  #proxy?: GuestNetwork;
  readonly network: "proxy" | "offline";
  get builtInSkills() {
    return this.network === "proxy";
  }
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
      CHROME_PATH: "/usr/bin/google-chrome",
      PUPPETEER_EXECUTABLE_PATH: "/usr/bin/google-chrome",
      BASH_ENV: "/run/agent-environment",
      GH_TOKEN: "added-by-egress",
      GIT_TERMINAL_PROMPT: "0",
    };
  }
  protected readonly options: RemoteOptions;
  lastStart?: { from: "memory" | "image"; machineId?: string };
  protected lease: RemoteLeaseState | undefined;
  protected last: RemoteLeaseState | undefined;
  constructor(options: RemoteOptions) {
    this.options = options;
    this.network = options.proxy ? "proxy" : "offline";
    const initial = normalizeRemoteLease(options.load());
    this.last = initial;
    this.lease = initial?.phase === "dead" ? undefined : initial;
  }
  get memoryTier() {
    const memoryMib = this.lease?.memory ?? 2048;
    return { size: memoryTier(memoryMib), memoryMib, vcpu: this.lease?.cpu ?? 2 };
  }
  get running() {
    return isRemoteLeaseRunning(this.lease);
  }
  #capped(until: number | null) {
    return (
      until !== null &&
      this.options.renewal !== undefined &&
      until <= Date.now() + this.options.renewal.seconds * 500
    );
  }
  get renewAt() {
    return remoteLeaseRenewAt(this.lease, this.options.renewal?.seconds);
  }
  get paused() {
    return isRemoteLeasePaused(this.lease);
  }
  protected get execLease():
    | Extract<RemoteLeaseState, { phase: "starting" | "running" }>
    | undefined {
    const lease = this.lease;
    if (lease === undefined) {
      return undefined;
    }
    if (lease.phase === "starting" || (lease.phase === "running" && isRemoteLeaseRunning(lease))) {
      return lease;
    }
    return undefined;
  }
  #keep(next: RemoteLeaseState | undefined) {
    if (next !== undefined) {
      this.last = next;
    }
    if (next === undefined || next.phase === "dead") {
      this.lease = undefined;
      this.options.save(undefined);
    } else {
      this.lease = next;
      this.options.save(next);
    }
  }
  async configure({ egress, routed, allowedDomains }: MachineNetwork) {
    if (routed || (this.network === "offline" && allowedDomains !== undefined)) {
      throw new Error(this.unsupported);
    }
    if (this.network === "proxy") {
      this.#proxy ??= new GuestNetwork(
        async (id) => {
          const binding = egress();
          if (!binding.guestTunnel) {
            throw new Error("This Worker cannot tunnel a guest network");
          }
          return binding.guestTunnel({ provider: this.instance, id });
        },
        async (id) => egress().guestTunnelClose?.({ provider: this.instance, id }),
      );
    }
  }
  get networkFailure() {
    return this.#proxy?.failure;
  }
  async ensureNetwork() {
    if (this.lease?.phase === "running" && this.running && this.network === "proxy") {
      if (!this.#proxy) {
        throw new Error("Guest network not configured");
      }
      const lease = this.lease;
      try {
        await this.#proxy.ensure(lease.id);
      } catch (error) {
        if (lease.until === null && this.lease === lease && this.#proxy.failure?.aborted) {
          const result = await this.options.call({ action: "connect", id: lease.id });
          await result.body?.cancel();
          if (result.status === 404 && this.lease === lease) {
            this.#keep(transitionRemoteLease(lease, { kind: "died" }));
          }
        }
        throw error;
      }
    }
  }
  async start(instance = "compact"): Promise<"fresh" | "resumed"> {
    if (this.lease?.phase === "starting") {
      await this.destroy();
    }
    this.lastStart = this.lease ? { from: "memory", machineId: this.lease.id } : { from: "image" };
    const wanted = this.#wanted(adaptive(instance) ? instance : "compact");
    const outgrown = adaptive(instance) && this.#isSmaller(this.lease, wanted);
    if (outgrown && !this.resizes) {
      await this.destroy();
    }
    const prior = this.lease;
    // A machine that its provider paused may have left the relay a tunnel that no longer carries anything.
    await this.#proxy?.disconnect(prior?.id);
    const until = this.options.renewal ? Date.now() + 1000 * this.options.renewal.seconds : null;
    const resumed =
      prior &&
      (await this.options.call({
        action: "connect",
        id: prior.id,
        ...(outgrown && { atLeast: wanted }),
      }));
    if (resumed?.status === 404) {
      this.#keep(transitionRemoteLease(prior, { kind: "died" }));
    }
    if (!resumed || resumed.status === 404) {
      this.lastStart = { from: "image" };
    }
    const response =
      resumed && resumed.status !== 404
        ? resumed
        : await this.options.call({
            action: "create",
            ...wanted,
            attempt: crypto.randomUUID(),
          });
    const { id, cpu, memory, until: endAt } = parseJsonObject(await response.text());
    if (typeof id !== "string" || typeof cpu !== "number" || typeof memory !== "number") {
      throw new Error(`${this.label} did not report its machine size`);
    }
    this.lastStart.machineId = id;
    if (resumed?.ok) {
      const expiry = typeof endAt === "number" && until !== null ? Math.min(endAt, until) : until;
      this.#keep(
        transitionRemoteLease(this.lease, {
          kind: "resumed",
          id,
          cpu,
          memory,
          until: expiry,
          capped: this.#capped(expiry),
        }),
      );
      if (outgrown && !this.#isSmaller(this.lease, wanted)) {
        await this.#countAnew();
      }
      return "resumed";
    }
    this.#keep(transitionRemoteLease(this.lease, { kind: "created", id, cpu, memory, until }));
    try {
      if (cpu !== wanted.cpu || memory !== wanted.memoryMib) {
        throw new Error(
          `${this.label} allocated ${cpu} vCPUs and ${memory} MiB instead of ${wanted.cpu} vCPUs and ${wanted.memoryMib} MiB`,
        );
      }
      await this.install();
      this.#keep(transitionRemoteLease(this.lease, { kind: "installed" }));
      return "fresh";
    } catch (error) {
      await this.destroy();
      throw error;
    }
  }
  #wanted(size: Size): RemoteSize {
    const { vcpu, memoryMib, diskMb } = allocation(within(size, this.sizes), this.sizes);
    return { cpu: vcpu, memoryMib, diskGb: diskMb / 1000 };
  }
  #isSmaller(lease: RemoteLeaseState | undefined, { cpu, memoryMib }: RemoteSize) {
    return lease !== undefined && (lease.memory < memoryMib || lease.cpu < cpu);
  }
  /** What kept the CPUs busy before says nothing about the larger machine. */
  async #countAnew() {
    const process = await this.process(["rm", "-f", CPU_BUSY]);
    await process.exitCode;
  }
  async grow(size: Size): Promise<boolean> {
    const lease = this.lease;
    const wanted = this.#wanted(size);
    if (!this.resizes || lease?.phase !== "running" || !this.#isSmaller(lease, wanted)) {
      return false;
    }
    const response = await this.options.call({ action: "connect", id: lease.id, atLeast: wanted });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const { cpu, memory } = parseJsonObject(await response.text());
    if (typeof cpu !== "number" || typeof memory !== "number" || this.lease !== lease) {
      return false;
    }
    const next = { ...lease, cpu, memory };
    this.#keep(next);
    if (this.#isSmaller(next, wanted)) {
      return false;
    }
    await this.#countAnew();
    return true;
  }
  protected async bootstrap(script: string, asset: Response) {
    if (!asset.ok || !asset.body) {
      throw new Error(`Missing ${this.label} bootstrap asset`);
    }
    const install = await this.process(["sh", "-ec", script], { stdin: asset.body });
    const { exitCode, stderr } = await install.output();
    if (exitCode !== 0) {
      throw new Error(`${this.label} setup failed: ${new TextDecoder().decode(stderr)}`);
    }
  }
  protected abstract upload(
    path: string,
    body: ReadableStream<Uint8Array>,
    length: number,
  ): Promise<void>;
  /** Sends a file in parts, several at once, and joins them there: neither provider's file API writes at an offset. */
  async stageFile(path: string, source: RangeSource) {
    const { bytes, lanes } = this.options.measured ?? { bytes: PART_BYTES, lanes: UPLOAD_LANES };
    const count = Math.ceil(source.size / bytes);
    const pieces =
      count > 1 ? Array.from({ length: count }, (_, index) => `${path}.${index}`) : [path];
    const begun = Date.now();
    let next = 0;
    const lane = async () => {
      for (let index = next++; index < pieces.length; index = next++) {
        const offset = index * bytes;
        const length = Math.min(source.size - offset, bytes);
        try {
          await this.upload(pieces[index] ?? path, await source.read(offset, length), length);
        } catch (error) {
          next = pieces.length;
          throw error;
        }
      }
    };
    const writes = await Promise.allSettled(Array.from({ length: lanes }, lane));
    const uploaded = Date.now();
    const failed = writes.find((result) => result.status === "rejected");
    const join = count > 1 ? `trap 'rm -f -- "$@"' EXIT; umask 077; cat -- "$@" > "$0"; ` : "";
    const finish = await this.process(
      failed
        ? ["rm", "-f", "--", ...pieces]
        : [
            "sh",
            "-ec",
            `${join}chmod 600 "$0"; [ "$(stat -c %s "$0")" = ${source.size} ]`,
            path,
            ...(count > 1 ? pieces : []),
          ],
    );
    const code = await finish.exitCode;
    if (failed) {
      throw failed.reason;
    }
    if (code !== 0) {
      throw new Error(`${this.label} got another size of file than was sent`);
    }
    if (this.options.measured) {
      const timed = { uploadMs: uploaded - begun, joinMs: Date.now() - uploaded };
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "file_parts",
          provider: this.instance,
          lanes,
          size: source.size,
          ...timed,
        }),
      );
    }
  }
  protected daemonScript() {
    return `mkdir -p /workspace /usr/local/bin
gzip -dc > /usr/local/bin/pi-env
chmod +x /usr/local/bin/pi-env
${this.network === "proxy" ? KB_BOOTSTRAP : ""}
printf '%s' '${this.image}' > ${IMAGE}
touch ${READY}
${SAMPLE_USAGE}`;
  }
  async exec(argv: Array<string>, options?: ProcessOptions) {
    if (!this.running) {
      throw new Error(`The ${this.label} sandbox is asleep`);
    }
    return this.process(
      argv,
      this.network === "proxy" ? { ...options, env: { ...proxyEnv, ...options?.env } } : options,
    );
  }
  protected async process(argv: Array<string>, options?: ProcessOptions) {
    const lease = this.execLease;
    if (!lease) {
      throw new Error(`The ${this.label} sandbox is asleep`);
    }
    return this.run(
      // Worker RPC cannot serialize an AbortSignal. Each provider cancels via its own API.
      (path, { signal: _, ...init }) =>
        this.options.call({
          action: "process",
          id: lease.id,
          request: new Request(`https://guest.internal${path}`, init),
        }),
      argv,
      options,
    );
  }
  async setInactivityTimeout() {
    const lease = this.lease;
    const renewal = this.options.renewal;
    if (!lease || !renewal || this.renewAt === undefined || this.renewAt > Date.now()) {
      return;
    }
    const requested = Date.now() + renewal.seconds * 1000;
    const response = await renewal.renew(lease.id);
    const { until } = response.ok ? parseJsonObject(await response.text()) : {};
    if (response.ok && typeof until !== "number") {
      throw new Error(`Missing ${this.label} lease expiry`);
    }
    if (this.lease === lease) {
      const next =
        typeof until === "number"
          ? transitionRemoteLease(lease, {
              kind: "renewed",
              until: Math.min(until, requested),
              capped: this.#capped(until),
            })
          : transitionRemoteLease(lease, { kind: "renewFailed", status: response.status });
      if (next !== lease) {
        this.#keep(next);
      }
    }
  }
  async pause() {
    await this.#proxy?.disconnect(this.lease?.id);
    const lease = this.lease;
    if (lease) {
      const response = await this.options.call({ action: "pause", id: lease.id });
      if (!response.ok && response.status !== 404) {
        throw new Error(`${this.label} pause failed (HTTP ${response.status})`);
      }
      this.#keep(
        transitionRemoteLease(lease, { kind: response.status === 404 ? "died" : "paused" }),
      );
    }
  }
  async destroy() {
    await this.#proxy?.disconnect(this.lease?.id);
    if (this.lease) {
      await this.options.call({ action: "remove", id: this.lease.id });
      this.#keep(transitionRemoteLease(this.lease, { kind: "died" }));
    }
  }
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
  NPM_CONFIG_CAFILE: CA,
  NPM_CONFIG_HTTPS_PROXY: proxy,
  NPM_CONFIG_PROXY: proxy,
  NODE_USE_ENV_PROXY: "1",
  SSL_CERT_FILE: CA,
  GIT_SSL_CAINFO: CA,
  REQUESTS_CA_BUNDLE: CA,
  CURL_CA_BUNDLE: CA,
};
