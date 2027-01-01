import { e2bExec } from "./e2b-process";
import { e2bHourly } from "./e2b-api";
import type { E2bCall } from "./e2b-api";
import { RUNTIME_READY } from "./remote-runtime";
import { RemoteMachine } from "./remote-machine";
import type { RemoteLease, RemoteOptions } from "./remote-machine";
import { E2B_UNSUPPORTED } from "./sandbox-provider";
import { E2B } from "./sandbox-size";

export type E2bLease = RemoteLease;
type E2bOptions = Omit<RemoteOptions, "call" | "renewal"> & {
  call: (call: E2bCall) => Promise<Response>;
};
// agent-default (not a user rule): 2026-12-30 — renew the crash backstop from the durable idle check, not every command.
const LEASE_SECONDS = 300;

export class E2bMachine extends RemoteMachine {
  readonly instance = "e2b";
  readonly image = "e2b/base";
  readonly sizes = E2B;
  readonly label = "E2B";
  readonly unsupported = E2B_UNSUPPORTED;
  protected readonly run = e2bExec;
  constructor(options: E2bOptions) {
    super({
      ...options,
      renewal: {
        seconds: LEASE_SECONDS,
        renew: (id) => options.call({ action: "renew", id, timeout: LEASE_SECONDS }),
      },
      call: (call) => {
        if (call.action === "create") {
          const { action, memoryMib, attempt } = call;
          return options.call({ action, memoryMib, attempt, timeout: LEASE_SECONDS });
        }
        if (call.action === "connect") {
          return options.call({ action: "connect", id: call.id, timeout: LEASE_SECONDS });
        }
        if (call.action === "process") {
          return options.call(call);
        }
        return options.call({ action: call.action, id: call.id });
      },
    });
  }
  protected async install() {
    await this.bootstrap(
      `(${RUNTIME_READY}) || { echo "E2B image is missing its runtime" >&2; exit 1; }
${this.daemonScript()}`,
      await this.options.daemon(),
    );
  }
  protected async upload(path: string, body: ReadableStream<Uint8Array>) {
    const lease = this.execLease;
    if (!lease) {
      throw new Error("The E2B sandbox is asleep");
    }
    const init = {
      method: "POST",
      body,
      headers: { "content-type": "application/octet-stream" },
      duplex: "half",
    };
    const response = await this.options.call({
      action: "process",
      id: lease.id,
      request: new Request(`https://guest.internal/files?path=${encodeURIComponent(path)}`, init),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`E2B file upload failed (HTTP ${response.status})`);
    }
  }
  allocation(_instance: string, ms: number) {
    return (ms * (this.last ? e2bHourly(this.last) : 0)) / 3_600_000;
  }
}
