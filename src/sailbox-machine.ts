import { RemoteMachine } from "./remote-machine";
import type { RemoteOptions } from "./remote-machine";
import type { RangeSource } from "./sandbox-machine";
import { SAILBOX_UNSUPPORTED } from "./sandbox-provider";
import { SAILBOX_BOOTSTRAP, SAILBOX_INSTALL } from "./sailbox-bootstrap";
import { sailboxExec } from "./sailbox-process";

type SailboxOptions = Omit<RemoteOptions, "proxy" | "renewal"> & {
  squashfuse: () => Promise<Response>;
};

export class SailboxMachine extends RemoteMachine {
  readonly instance = "sailbox";
  readonly image = "sailbox/devbox";
  readonly label = "Sailbox";
  readonly unsupported = SAILBOX_UNSUPPORTED;
  protected readonly run = sailboxExec;
  readonly #squashfuse: () => Promise<Response>;
  constructor(options: SailboxOptions) {
    super({ ...options, proxy: true });
    this.#squashfuse = options.squashfuse;
  }
  protected async install() {
    await this.bootstrap(this.daemonScript(SAILBOX_BOOTSTRAP), await this.options.daemon());
    await this.bootstrap(SAILBOX_INSTALL, await this.#squashfuse());
  }
  async stageFile(path: string, source: RangeSource) {
    if (!this.lease || !this.running) throw new Error("The Sailbox sandbox is asleep");
    const init = {
      method: "PUT",
      body: await source.read(0, source.size),
      headers: { "content-type": "application/octet-stream" },
      duplex: "half",
    };
    const response = await this.options.call({
      action: "process",
      id: this.lease.id,
      request: new Request(
        `https://guest.internal/files?path=${encodeURIComponent(path)}&mode=384`,
        init,
      ),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Sailbox file upload failed (HTTP ${response.status})`);
  }
  // https://docs.sailresearch.com/sailboxes-pricing — Sail bills actual usage, not allocated capacity.
  allocation() {
    return undefined;
  }
}
