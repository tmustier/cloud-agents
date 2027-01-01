import { allocationUsd } from "./cloudflare-costs";
import { adaptive, allocation, CLOUDFLARE } from "./sandbox-size";
import type { Size } from "./sandbox-size";
import { SAMPLE_USAGE } from "./sandbox-usage";
import type {
  SandboxMachine,
  MachineNetwork,
  MachineProcess,
  ProcessOptions,
} from "./sandbox-machine";
import { READY, IMAGE, ENVIRONMENT_HOST, NETWORK_CHECK_PATH, CA } from "./sandbox-machine";
const AWAIT_READY = `while [ ! -e ${READY} ]; do sleep 0.2; done`;
type InstanceSize = NonNullable<Parameters<Container["start"]>[0]>["instance"];
const INSTANCES = [
  "lite",
  "basic",
  "standard-1",
  "standard-2",
  "standard-3",
  "standard-4",
] as const;
export type SandboxInstance = (typeof INSTANCES)[number] | Size;
const INSTANCE = "compact";

/**
 * The kernel's default refuses to reserve more than the machine has, which tools that reserve address space up front,
 * such as oxlint, do on a machine of 3 GiB. The machine is a VM of its own.
 */
const OVERCOMMIT = "echo 1 > /proc/sys/vm/overcommit_memory 2>/dev/null; ";

function sizeOf(instance: string): InstanceSize {
  if (adaptive(instance)) {
    return allocation(instance);
  }
  const known = INSTANCES.find((one) => one === instance);
  if (!known) {
    throw new Error(`Unknown container instance ${instance}`);
  }
  return known;
}

/** The instance type `SANDBOX_INSTANCE` names; the live Worker's when it names none. */
export function sandboxInstance(value: string | undefined): SandboxInstance {
  return value && adaptive(value) ? value : (INSTANCES.find((one) => one === value) ?? INSTANCE);
}
/** How long the machine waited for its requests to reach Egress, in ms, and whether one got there: `got` or `none`. */
const NETWORK_WAIT = "/run/sandbox-network-ms";
/** One line per attempt that failed meanwhile: curl's exit code and the HTTP status, as `6:000`. */
const NETWORK_FAILS = "/run/sandbox-network-fails";
// agent-default (not a user rule): 2026-12-29 — how long a new machine waits for its network before going on without it.
const NETWORK_WAIT_S = 60;

/**
 * Cloudflare resets every connection a new machine makes, before any reaches Egress, for a few seconds after some starts,
 * and about 1 in 500 has none for a minute or more. Waiting here keeps the terminal, Chrome and the first command from
 * starting without a network, and what the attempts met says where they stopped.
 */
const AWAIT_NETWORK = `begun=$(date +%s%3N); if timeout ${NETWORK_WAIT_S} sh -c 'until h=$(curl -so /dev/null -w "%{http_code}" --max-time 2 --cacert ${CA} https://${ENVIRONMENT_HOST}${NETWORK_CHECK_PATH}); c=$?; [ $c -eq 0 ] && [ "$h" -ge 200 ] && [ "$h" -lt 300 ]; do echo "$c:$h" >> ${NETWORK_FAILS}; sleep 0.2; done'; then network=got; else network=none; fi; echo "$(($(date +%s%3N) - begun)) $network" > ${NETWORK_WAIT}`;
/** The wait and whether it ended with a network, then what its failed attempts met, as `6:000x12 56:000x3`. */
const READ_NETWORK_WAIT = `${AWAIT_READY}; cat ${NETWORK_WAIT}; echo; sort ${NETWORK_FAILS} 2>/dev/null | uniq -c | awk '{printf "%s%sx%s", (NR > 1 ? " " : ""), $2, $1}'`;
/**
 * The machine's first process, which gets every program whose parent has gone. Bash clears those away when they end, where
 * `sleep infinity` kept them all: one sandbox had 6,000, and what looks through the processes took minutes. It waits on a
 * pipe that nobody writes to, as `READ_LEFT` would take a child of it for something the agent started.
 */
export const WAIT_FOREVER = `exec bash -c 'exec 3<> <(:); while :; do read -r -u 3; done'`;

const SHELL_ENV = {
  HOME: "/root",
  LANG: "C.UTF-8",
  NODE_EXTRA_CA_CERTS: CA,
  SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
  REQUESTS_CA_BUNDLE: "/etc/ssl/certs/ca-certificates.crt",
  // gh refuses to send authenticated API requests without a token; Egress replaces this placeholder.
  GH_TOKEN: "added-by-egress",
  GIT_TERMINAL_PROMPT: "0",
  // Where container/desktop/desktop puts the screen, for programs with a window.
  XDG_RUNTIME_DIR: "/run/desktop/xdg",
  WAYLAND_DISPLAY: "wayland-0",
  DISPLAY: ":0",
  BASH_ENV: "/run/agent-environment",
};

export class CloudflareMachine implements SandboxMachine {
  readonly #container: Container;
  readonly instance: SandboxInstance;
  readonly sizes = CLOUDFLARE;
  readonly network = "managed";
  readonly desktop = true;
  readonly builtInSkills = true;
  readonly antigravity = true;
  readonly fetchesFaster = true;
  readonly networkProbe = READ_NETWORK_WAIT;
  readonly shellEnv = SHELL_ENV;
  #routed = false;
  #internet = false;
  constructor(container: Container, instance: SandboxInstance) {
    this.#container = container;
    this.instance = instance;
  }
  get image() {
    const image = this.#container.images.sandbox;
    if (image === undefined) {
      throw new Error("Sandbox container image is not bound");
    }
    return image;
  }
  get running() {
    return this.#container.running;
  }
  async configure({ egress, routed, allowedDomains }: MachineNetwork) {
    const binding = egress();
    await Promise.all([
      this.#container.interceptAllOutboundHttp(binding),
      this.#container.interceptOutboundHttps("*", binding),
    ]);
    this.#routed = routed;
    this.#internet = allowedDomains === undefined;
  }
  async start(instance: string, snapshotId?: string) {
    const image = this.image;
    const route = this.#routed ? "desktop --route-on && " : "";
    const entrypoint = [
      "sh",
      "-c",
      `cd /; ${OVERCOMMIT}${route}cp ${CA} /usr/local/share/ca-certificates/cloudflare-containers-ca.crt && update-ca-certificates >/dev/null && echo '${image}' > ${IMAGE}; ${AWAIT_NETWORK}; touch /run/kb-on-demand ${READY}; ${SAMPLE_USAGE} ${WAIT_FOREVER}`,
    ];

    this.#container.start({
      ...(snapshotId === undefined ? { image } : { containerSnapshot: { id: snapshotId } }),
      instance: sizeOf(instance),
      enableInternet: this.#internet,
      entrypoint,
    });
    return "fresh" as const;
  }
  exec(argv: Array<string>, options?: ProcessOptions): Promise<MachineProcess> {
    return this.#container.exec(argv, options);
  }
  fetch(port: number, request: Request) {
    return this.#container.getTcpPort(port).fetch(request);
  }
  snapshot(name: string) {
    return this.#container.snapshotContainer({ name });
  }
  monitor() {
    return this.#container.monitor();
  }
  setInactivityTimeout(ms: number) {
    return this.#container.setInactivityTimeout(ms);
  }
  destroy(reason: string) {
    return this.#container.destroy(reason);
  }
  allocation(instance: string, ms: number) {
    return adaptive(instance) ? allocationUsd(allocation(instance), ms) : undefined;
  }
}
