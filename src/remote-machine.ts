import { KB_BOOTSTRAP } from "./remote-bootstrap";
import { adaptive, allocation, memoryTier } from "./sandbox-size";
import { SAMPLE_MEMORY } from "./sandbox-usage";
import { GuestNetwork } from "./guest-network";
import { parseJsonObject } from "./parse";
import { IMAGE, READY, CA } from "./sandbox-machine";
import type {
  GuestAddress,
  MachineNetwork,
  MachineProcess,
  ProcessOptions,
  SandboxMachine,
} from "./sandbox-machine";

export type RemoteLease = {
  id: string;
  until: number | null;
  cpu: number;
  memory: number;
  skillsDigest?: string;
};
export type RemoteOptions = {
  load: () => RemoteLease | undefined;
  save: (lease: RemoteLease | undefined) => void;
  call: (
    call:
      | { action: "create"; memoryMib: number; attempt: string }
      | { action: "connect" | "pause" | "remove"; id: string }
      | { action: "process"; id: string; request: Request },
  ) => Promise<Response>;
  daemon: () => Promise<Response>;
  skills?: { digest: string; archive: () => Response };
  proxy?: boolean;
  renewal?: { seconds: number; renew: (id: string) => Promise<Response> };
};
type RemoteExec = (
  request: (path: string, init: RequestInit) => Promise<Response>,
  argv: Array<string>,
  options?: ProcessOptions,
) => Promise<MachineProcess>;

export abstract class RemoteMachine implements SandboxMachine {
  abstract readonly instance: GuestAddress["provider"];
  abstract readonly image: string;
  abstract readonly label: string;
  abstract readonly unsupported: string;
  protected abstract install(): Promise<void>;
  protected abstract run: RemoteExec;
  abstract allocation(instance: string, ms: number): number | undefined;

  #proxy?: GuestNetwork;
  readonly network: "proxy" | "offline";
  get builtInSkills() {
    return this.network === "proxy" && this.options.skills !== undefined;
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
  protected lease: RemoteLease | undefined;
  protected last: RemoteLease | undefined;
  constructor(options: RemoteOptions) {
    this.options = options;
    this.network = options.proxy ? "proxy" : "offline";
    this.lease = this.last = options.load();
  }
  get memoryTier() {
    const memoryMib = this.lease?.memory ?? 2048;
    return { size: memoryTier(memoryMib), memoryMib, vcpu: this.lease?.cpu ?? 2 };
  }
  get running() {
    return this.lease !== undefined && (this.lease.until === null || this.lease.until > Date.now());
  }
  get renewAt() {
    return this.running && this.lease?.until && this.options.renewal
      ? this.lease.until - this.options.renewal.seconds * 500
      : undefined;
  }
  get paused() {
    return this.lease !== undefined && !this.running;
  }
  #keep(lease: RemoteLease | undefined) {
    this.lease = lease;
    if (lease) {
      this.last = lease;
    }
    this.options.save(lease);
  }
  async configure({ egress, routed, allowedDomains }: MachineNetwork) {
    if (routed || (this.network === "offline" && allowedDomains !== undefined)) {
      throw new Error(this.unsupported);
    }
    if (this.network === "proxy") {
      if (this.running) {
        await this.#installSkills();
      }
      this.#proxy ??= new GuestNetwork(async (id) => {
        const binding = egress();
        if (!binding.guestTunnel) {
          throw new Error("This Worker cannot tunnel a guest network");
        }
        return binding.guestTunnel({ provider: this.instance, id });
      });
    }
  }
  get networkFailure() {
    return this.#proxy?.failure;
  }
  async ensureNetwork() {
    if (this.lease && this.running && this.network === "proxy") {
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
            this.#keep(undefined);
          }
        }
        throw error;
      }
    }
  }
  async start(instance = "compact"): Promise<"fresh" | "resumed"> {
    this.lastStart = this.lease ? { from: "memory", machineId: this.lease.id } : { from: "image" };
    const memoryMib = allocation(adaptive(instance) ? instance : "compact").memoryMib;
    if (this.lease && adaptive(instance) && this.lease.memory < memoryMib) {
      await this.destroy();
    }
    const prior = this.lease;
    const until = this.options.renewal ? Date.now() + 1000 * this.options.renewal.seconds : null;
    const resumed = prior && (await this.options.call({ action: "connect", id: prior.id }));
    if (!resumed || resumed.status === 404) {
      this.lastStart = { from: "image" };
    }
    const response =
      resumed && resumed.status !== 404
        ? resumed
        : await this.options.call({
            action: "create",
            memoryMib,
            attempt: crypto.randomUUID(),
          });
    const { id, cpu, memory } = parseJsonObject(await response.text());
    if (typeof id !== "string" || typeof cpu !== "number" || typeof memory !== "number") {
      throw new Error(`${this.label} did not report its machine size`);
    }
    this.lastStart.machineId = id;
    this.#keep({
      id,
      cpu,
      memory,
      until,
      ...(resumed?.ok &&
        prior?.id === id &&
        prior.skillsDigest && { skillsDigest: prior.skillsDigest }),
    });
    if (resumed?.ok) {
      await this.#installSkills();
      return "resumed";
    }
    try {
      if (cpu !== 2 || memory !== memoryMib) {
        throw new Error(
          `${this.label} allocated ${cpu} vCPUs and ${memory} MiB instead of 2 vCPUs and ${memoryMib} MiB`,
        );
      }
      await this.install();
      await this.#installSkills();
      return "fresh";
    } catch (error) {
      await this.destroy();
      throw error;
    }
  }
  async #installSkills() {
    const { skills } = this.options;
    const lease = this.lease;
    if (!skills || !lease || !this.builtInSkills || lease.skillsDigest === skills.digest) {
      return;
    }
    await this.bootstrap(
      `mkdir -p /opt
work=$(mktemp -d /opt/.skills.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
cat > "$work/skills.tar.gz"
cd "$work"
echo '${skills.digest}  skills.tar.gz' | sha256sum -c -
tar --no-same-owner -xzf skills.tar.gz
test -d skills
if [ -f src/browser-parts.json ]; then
  install -D -m 644 desktop/chrome-policy.json /etc/opt/chrome/policies/managed/cloud-agents.json
  install -D -m 755 scripts/install-browser.sh /usr/local/libexec/install-browser.sh
  install -m 755 scripts/guest-browser/ensure-guest-browser /usr/local/libexec/
  python3 -I -c 'import json; m=json.load(open("src/browser-parts.json")); print(m["sha256"]); [print(p["sha256"]) for p in m["parts"]]' > /usr/local/libexec/guest-browser-parts
  install -m 755 scripts/guest-browser/google-chrome /usr/bin/google-chrome
  ln -sf google-chrome /usr/bin/chromium
  ln -sf google-chrome /usr/bin/google-chrome-stable
  install -D -m 755 scripts/guest-browser/agent-browser /usr/local/bin/agent-browser
fi
if [ -e /opt/skills ]; then mv /opt/skills previous; fi
mv skills /opt/skills`,
      skills.archive(),
    );
    if (this.lease?.id === lease.id) {
      this.#keep({ ...this.lease, skillsDigest: skills.digest });
    }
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
  protected daemonScript() {
    return `mkdir -p /workspace /usr/local/bin
gzip -dc > /usr/local/bin/pi-env
chmod +x /usr/local/bin/pi-env
${this.network === "proxy" ? KB_BOOTSTRAP : ""}
printf '%s' '${this.image}' > ${IMAGE}
touch ${READY}
${SAMPLE_MEMORY}`;
  }
  async exec(argv: Array<string>, options?: ProcessOptions) {
    return this.process(
      argv,
      this.network === "proxy" ? { ...options, env: { ...proxyEnv, ...options?.env } } : options,
    );
  }
  protected async process(argv: Array<string>, options?: ProcessOptions) {
    const lease = this.lease;
    if (!lease || !this.running) {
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
    const until = Date.now() + renewal.seconds * 1000;
    const response = await renewal.renew(lease.id);
    if (this.lease === lease) {
      this.#keep({ ...lease, until: response.ok ? until : 0 });
    }
  }
  async pause() {
    await this.#proxy?.disconnect();
    const lease = this.lease;
    if (lease) {
      const response = await this.options.call({ action: "pause", id: lease.id });
      if (!response.ok && response.status !== 404) {
        throw new Error(`${this.label} pause failed (HTTP ${response.status})`);
      }
      this.#keep(response.status === 404 ? undefined : { ...lease, until: 0 });
    }
  }
  async destroy() {
    await this.#proxy?.disconnect();
    if (this.lease) {
      await this.options.call({ action: "remove", id: this.lease.id });
      this.#keep(undefined);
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
