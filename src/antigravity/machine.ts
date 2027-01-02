import { formatError } from "../parse";
import { CA, ENVIRONMENT_HOST } from "../sandbox";
import { Bridge, BRIDGE_PORT } from "./bridge-client";
import source from "./bridge.mjs?raw";
import { AGY, failureIn, MEMORY_PATH, PROXY, takeSignIn, WITH_AGY } from "./sign-in";

const DIR = "/root/.antigravity-bridge";
const BRIDGE = `node ${DIR}/bridge.mjs`;
const MEMORY_URL = `https://${ENVIRONMENT_HOST}${MEMORY_PATH}`;

/** Gives a new machine what the CLI remembered on the last one. Without it the CLI is told the conversation anew. */
const TAKE_MEMORY = `if [ ! -e ${DIR}/state.json ] &&
  curl -fsS --noproxy '*' --cacert ${CA} --retry 3 -o /run/antigravity-memory ${MEMORY_URL} 2>/dev/null; then
  tar --zstd -xf /run/antigravity-memory -C /root || rm -f ${DIR}/state.json
fi
rm -f /run/antigravity-memory`;

// The desktop's launcher ends the proxy when the owner turns routing off, and finds a running one by this command line.
const KEEP_PROXY = `while pgrep -fx "${BRIDGE}" >/dev/null; do
  if ! curl -fsS -m 2 ${PROXY}/ready >/dev/null 2>&1; then
    if [ -x /usr/local/sbin/browser-proxy ]; then
      (setsid nohup /usr/local/sbin/browser-proxy >/tmp/agy-proxy.log 2>&1 &)
    else
      (setsid nohup node /usr/local/sbin/browser-proxy.ts >/tmp/agy-proxy.log 2>&1 &)
    fi
  fi
  sleep 5
done`;

/**
 * Bash that leaves the bridge running on this machine with the CLI signed in as its owner. Prints `RUNNING` when the
 * one `BRIDGE_KEPT` is the token of still runs, `OK` after starting another, or `FAILED` and why.
 */
export const START_BRIDGE = `answers() { curl -fsS -m 2 -H "Authorization: Bearer $1" http://127.0.0.1:${BRIDGE_PORT}/health >/dev/null 2>&1; }
if [ -n "$BRIDGE_KEPT" ] && answers "$BRIDGE_KEPT"; then echo RUNNING; exit 0; fi
${WITH_AGY}
${takeSignIn(CA, ENVIRONMENT_HOST)}
workspace=$PWD
mkdir -p ${DIR} && cd ${DIR} || { echo "FAILED The bridge has no folder on this machine."; exit 0; }
${TAKE_MEMORY}
printf '%s' "$BRIDGE_SOURCE" > bridge.mjs
unset BRIDGE_SOURCE BRIDGE_KEPT
if pkill -fx "${BRIDGE}"; then
  for _ in $(seq 50); do pgrep -fx "${BRIDGE}" >/dev/null || break; sleep 0.1; done
fi
export BRIDGE_DIR=${DIR} BRIDGE_CWD="$workspace" BRIDGE_PORT=${BRIDGE_PORT} AGY_BIN=${AGY} NO_PROXY=127.0.0.1,localhost
export BRIDGE_MEMORY_URL=${MEMORY_URL} BRIDGE_MEMORY_CA=${CA}
(setsid nohup ${BRIDGE} >>${DIR}/out.log 2>&1 </dev/null &)
for _ in $(seq 100); do
  if answers "$BRIDGE_TOKEN"; then
    pgrep -f '^sh -c while pgrep -fx .*antigravity-bridge' >/dev/null || (setsid nohup sh -c '${KEEP_PROXY}' >/dev/null 2>&1 </dev/null &)
    echo OK; exit 0
  fi
  sleep 0.1
done
echo "FAILED The bridge to the Antigravity CLI did not start: $(tail -n 1 out.log | cut -c1-200)"`;

// Over SSH the CLI reads its sign-in from its file, as in bridge.mjs. It speaks to its server without a model here.
const LIMITS = `${WITH_AGY}
export SSH_CONNECTION="127.0.0.1 0 127.0.0.1 22"
cd /tmp && timeout 30 ${AGY} --no-server usage --json 2>/dev/null`;

export type KeptBridge = {
  token: string;
  epoch: string;
  /** Of the bridge's code. */
  version: string;
  /** The turn that was asked for and has not been seen to end. */
  open?: string;
  /** The event that ended the last turn whose failure the chat shows. */
  failure?: number;
  /** The CLI has to take its owner's sign-in anew. */
  isStale?: boolean;
};

export type BridgeHost = {
  /** What the bridge's port answers; undefined when the machine sleeps or nothing listens there. */
  visit: (port: number, request: Request) => Promise<Response | undefined>;
  /** Runs bash in the workspace, waking the machine; what it printed. */
  run: (script: string, env: Record<string, string>) => Promise<string>;
  /** Hears of each request: the CLI works on the machine by itself, which keeps it awake and changes its files. */
  used: () => void;
  /** The token of the bridge that was started last. Only the agent's object has it. */
  kept: { get: () => KeptBridge | undefined; put: (kept: KeptBridge) => void };
};

const randomHex = (bytes: number): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");

/** What the Worker may ask of the bridge in `code` (`PROTOCOL` in bridge.mjs). */
export function protocolOf(code: string): number | undefined {
  const found = /^const PROTOCOL = (\d+);$/m.exec(code)?.[1];
  return found === undefined ? undefined : Number(found);
}

async function versionOf(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return Buffer.from(digest).toString("hex").slice(0, 16);
}

export type BridgeMachinePhase =
  | { readonly kind: "idle" }
  | { readonly kind: "booting" }
  | { readonly kind: "open"; readonly turn: string }
  | { readonly kind: "stopping" };

type BootState = { ticket: string | undefined };

/** The bridge on an agent's machine: started when it is not there, with a token only the agent's object knows. */
export class BridgeMachine {
  readonly #host: BridgeHost;
  #boot: { readonly state: BootState; readonly ready: Promise<Bridge> } | undefined;
  #stop: Promise<void> | undefined;

  constructor(host: BridgeHost) {
    this.#host = host;
  }

  get phase(): BridgeMachinePhase {
    if (this.#stop !== undefined) {
      return { kind: "stopping" };
    }
    if (this.#boot !== undefined) {
      return { kind: "booting" };
    }
    const open = this.openTurn;
    return open === undefined ? { kind: "idle" } : { kind: "open", turn: open };
  }

  #bridgeOf({ token, epoch }: KeptBridge): Bridge {
    return new Bridge(epoch, async (path, { method, body, signal }) => {
      this.#host.used();
      return this.#host.visit(
        BRIDGE_PORT,
        new Request(`http://bridge${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body !== undefined && { body }),
          ...(signal !== undefined && { signal }),
        }),
      );
    });
  }

  #change(change: Partial<KeptBridge>): void {
    const kept = this.#host.kept.get();
    if (kept !== undefined) {
      this.#host.kept.put({ ...kept, ...change });
    }
  }

  /** The bridge started as `epoch`, if no other was started since. */
  known(epoch: string): Bridge | undefined {
    const kept = this.#host.kept.get();
    return kept?.epoch === epoch ? this.#bridgeOf(kept) : undefined;
  }

  async #waitForStop(): Promise<void> {
    while (this.#stop !== undefined) {
      await this.#stop;
    }
  }

  #inFlightBoot(): Promise<Bridge> | undefined {
    return this.#boot?.ready;
  }

  #sourceVersion: Promise<string> | undefined;

  /** The bridge for the next turn, once a stop that is under way is over: started if it does not run as it should. */
  async bridge(): Promise<Bridge> {
    await this.#waitForStop();
    const firstBoot = this.#inFlightBoot();
    if (firstBoot !== undefined) {
      return firstBoot;
    }
    const version = await (this.#sourceVersion ??= versionOf(source));
    const kept = this.#host.kept.get();
    let because = kept === undefined ? "the agent had no bridge yet" : "agy had to sign in again";
    if (kept !== undefined && kept.isStale !== true) {
      const bridge = this.#bridgeOf(kept);
      const health = await bridge.health().catch(() => undefined);
      // A new agy mostly reads all of the conversation anew, so newer code of the same protocol waits for a cold cache.
      if (
        health !== undefined &&
        (kept.version === version ||
          health.turn !== undefined ||
          (health.protocol === protocolOf(source) && health.isWarm === true))
      ) {
        return bridge;
      }
      because =
        health === undefined ? "no bridge answered on its machine" : "the bridge's code changed";
    }
    await this.#waitForStop();
    const secondBoot = this.#inFlightBoot();
    if (secondBoot !== undefined) {
      return secondBoot;
    }
    const boot: BootState = { ticket: crypto.randomUUID() };
    const deferred = Promise.withResolvers<Bridge>();
    this.#boot = { state: boot, ready: deferred.promise };
    void this.#start(kept, version, boot, because)
      .then(deferred.resolve, deferred.reject)
      .finally(() => {
        boot.ticket = undefined;
        if (this.#boot?.state === boot) {
          this.#boot = undefined;
        }
      });
    return deferred.promise;
  }

  consumeSignInTicket(ticket: string): boolean {
    if (this.#boot?.state.ticket === undefined || ticket !== this.#boot.state.ticket) {
      return false;
    }
    this.#boot.state.ticket = undefined;
    return true;
  }

  async #start(
    before: KeptBridge | undefined,
    version: string,
    boot: BootState,
    because: string,
  ): Promise<Bridge> {
    const next: KeptBridge = {
      token: randomHex(24),
      epoch: randomHex(4),
      version,
      ...(before?.failure !== undefined && { failure: before.failure }),
    };
    const isReplaced = before?.isStale === true || before?.version !== version;
    const said = await this.#host.run(START_BRIDGE, {
      AGY_START: boot.ticket ?? "",
      BRIDGE_TOKEN: next.token,
      BRIDGE_EPOCH: next.epoch,
      BRIDGE_KEPT: isReplaced ? "" : before.token,
      BRIDGE_SOURCE: source,
      BRIDGE_STARTED_BECAUSE: because,
    });
    if (before !== undefined && /^RUNNING$/m.test(said)) {
      return this.#bridgeOf(before);
    }
    if (!/^OK$/m.test(said)) {
      throw new Error(
        failureIn(said) ??
          "The bridge to the Antigravity CLI could not be started on this machine.",
      );
    }
    this.#host.kept.put(next);
    return this.#bridgeOf(next);
  }

  /** What the CLI prints of its plan's limits. */
  limits(): Promise<string> {
    return this.#host.run(LIMITS, {});
  }

  /** Has the next turn start the CLI again with the sign-in its owner has by then. */
  signInAgain(): void {
    this.#change({ isStale: true });
  }

  failed(seq: number): void {
    this.#change({ failure: seq });
  }

  get failure(): number | undefined {
    return this.#host.kept.get()?.failure;
  }

  get openTurn(): string | undefined {
    return this.#host.kept.get()?.open;
  }

  opened(turn: string): void {
    this.#change({ open: turn });
  }

  ended(): void {
    const kept = this.#host.kept.get();
    if (kept?.open !== undefined) {
      const { open: _, ...rest } = kept;
      this.#host.kept.put(rest);
    }
  }

  /** Cancels the CLI's turn if one is open, which nobody waits for any more. */
  async stopTurn(): Promise<void> {
    const kept = this.#host.kept.get();
    if (kept?.open === undefined) {
      return;
    }
    this.ended();
    try {
      await this.#bridgeOf(kept).cancel();
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "antigravity_not_stopped", error: formatError(error) }));
    }
  }

  /** Stops the CLI's turn beside the agent's own run, which `abort` ends. The next turn waits for the CLI's. */
  async stopWith<T>(abort: Promise<T>): Promise<T> {
    const prev = this.#stop ?? Promise.resolve();
    const stopping = prev.then(() => this.stopTurn());
    this.#stop = stopping;
    const [ended] = await Promise.all([
      abort,
      stopping.finally(() => {
        if (this.#stop === stopping) {
          this.#stop = undefined;
        }
      }),
    ]);
    return ended;
  }
}
