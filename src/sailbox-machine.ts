import { parseJsonObject } from "./parse";
import { RUNTIME_ASSETS, RUNTIME_INSTALL } from "./remote-runtime";
import { RemoteMachine } from "./remote-machine";
import type { RemoteExec, RemoteOptions } from "./remote-machine";
import { SAILBOX_UNSUPPORTED } from "./sandbox-provider";
import { SAILBOX_INSTALL } from "./sailbox-bootstrap";
import { execInParts } from "./sailbox-output";
import { sailboxExec } from "./sailbox-process";
import type { OpenInput } from "./sailbox-stdin";
import type { ProcessOptions } from "./sandbox-machine";
import { SAILBOX } from "./sandbox-size";

type SailboxOptions = Omit<RemoteOptions, "proxy" | "renewal"> & {
  squashfuse: () => Promise<Response>;
  runtime: (name: string) => Promise<Response>;
  /** Opens one lasting stream for a process's input. */
  input?: (id: string, exec: string) => ReturnType<OpenInput>;
};

export class SailboxMachine extends RemoteMachine {
  readonly instance = "sailbox";
  readonly image = "sailbox/devbox";
  readonly sizes = SAILBOX;
  protected override readonly resizes = true;
  readonly label = "Sailbox";
  readonly unsupported = SAILBOX_UNSUPPORTED;
  protected readonly run: RemoteExec = (request, argv, options) => {
    const id = this.execLease?.id;
    const input = this.#input;
    const run = (command: Array<string>, given?: ProcessOptions) =>
      sailboxExec(
        request,
        command,
        given,
        input !== undefined && id !== undefined && given?.stdin === "pipe"
          ? (exec) => input(id, exec)
          : undefined,
      );
    if (!options?.largeOutput) {
      return run(argv, options);
    }
    const read = async (path: string) => {
      const response = await request(`/files?${new URLSearchParams({ path })}`, {});
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`Sailbox file download failed (HTTP ${response.status})`);
      }
      return response.body;
    };
    return execInParts(run, read, argv, options);
  };
  readonly #input: SailboxOptions["input"];
  readonly #squashfuse: SailboxOptions["squashfuse"];
  readonly #runtime: SailboxOptions["runtime"];
  constructor(options: SailboxOptions) {
    super({ ...options, proxy: true });
    this.#squashfuse = options.squashfuse;
    this.#runtime = options.runtime;
    this.#input = options.input;
  }
  protected async install() {
    const daemon = await this.options.daemon();
    if (!daemon.ok || !daemon.body) {
      throw new Error("Missing Linux pi-env daemon");
    }
    const path = `/tmp/pi-env-${crypto.randomUUID()}.gz`;
    const transfers = await Promise.allSettled([
      this.upload(path, daemon.body),
      ...RUNTIME_ASSETS.map(async ({ name, size }) => {
        const asset = await this.#runtime(name);
        if (!asset.ok || !asset.body) {
          throw new Error(`Missing Sailbox runtime asset: ${name}`);
        }
        await this.upload(`/tmp/${name}`, asset.body, size);
      }),
    ]);
    const failed = transfers.find((transfer) => transfer.status === "rejected");
    if (failed) {
      throw failed.reason;
    }
    await this.bootstrap(
      `${SAILBOX_INSTALL}
${RUNTIME_INSTALL}
exec < ${path}
rm ${path}
${this.daemonScript()}`,
      await this.#squashfuse(),
    );
  }
  protected async upload(path: string, body: BodyInit, length?: number) {
    const lease = this.execLease;
    if (!lease) {
      throw new Error("The Sailbox sandbox is asleep");
    }
    const init = {
      method: "PUT",
      body,
      headers: { "content-type": "application/octet-stream" },
      duplex: "half",
    };
    const response = await this.options.call({
      action: "process",
      id: lease.id,
      request: new Request(
        `https://guest.internal/files?path=${encodeURIComponent(path)}&mode=384`,
        init,
      ),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Sailbox file upload failed (HTTP ${response.status})`);
    }
    const { size_bytes } = parseJsonObject(await response.text());
    if (length !== undefined && length !== size_bytes) {
      throw new Error("Incomplete Sailbox file upload");
    }
  }
  // https://docs.sailresearch.com/sailboxes-pricing — Sail bills actual usage, not allocated capacity.
  allocation() {
    return undefined;
  }
}
