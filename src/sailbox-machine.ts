import { parseJsonObject } from "./parse";
import { RUNTIME_ASSETS, RUNTIME_INSTALL } from "./remote-runtime";
import { RemoteMachine } from "./remote-machine";
import type { RemoteExec, RemoteOptions } from "./remote-machine";
import type { RangeSource } from "./sandbox-machine";
import { SAILBOX_UNSUPPORTED } from "./sandbox-provider";
import { SAILBOX_INSTALL } from "./sailbox-bootstrap";
import { sailboxExec } from "./sailbox-process";
import type { OpenInput } from "./sailbox-stdin";
import { SAILBOX } from "./sandbox-size";

// The provider's Cloudflare edge rejects a whole KB image with HTTP 413.
// agent-default (not a user rule): 2026-12-30 — verified 64 MiB uploads; two streams leave room for the guest proxy and Pi.
const PART_BYTES = 64 * 1024 * 1024;
const UPLOAD_LANES = 2;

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
  readonly fetchesFaster = false;
  readonly unsupported = SAILBOX_UNSUPPORTED;
  protected readonly run: RemoteExec = (request, argv, options) => {
    const id = this.execLease?.id;
    const input = this.#input;
    return sailboxExec(
      request,
      argv,
      options,
      input !== undefined && id !== undefined && options?.stdin === "pipe"
        ? (exec) => input(id, exec)
        : undefined,
    );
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
      this.#upload(path, daemon.body),
      ...RUNTIME_ASSETS.map(async ({ name, size }) => {
        const asset = await this.#runtime(name);
        if (!asset.ok || !asset.body) {
          throw new Error(`Missing Sailbox runtime asset: ${name}`);
        }
        await this.#upload(`/tmp/${name}`, asset.body, size);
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
  async stageFile(path: string, source: RangeSource) {
    if (source.size <= PART_BYTES) {
      await this.#upload(path, await source.read(0, source.size), source.size);
      return;
    }
    const pieces = Array.from(
      { length: Math.ceil(source.size / PART_BYTES) },
      (_, i) => `${path}.${i}`,
    );
    let next = 0;
    const lane = async () => {
      while (next < pieces.length) {
        const index = next++;
        const offset = index * PART_BYTES;
        const length = Math.min(source.size - offset, PART_BYTES);
        try {
          await this.#upload(`${path}.${index}`, await source.read(offset, length), length);
        } catch (error) {
          next = pieces.length;
          throw error;
        }
      }
    };
    const writes = await Promise.allSettled(Array.from({ length: UPLOAD_LANES }, lane));
    const failed = writes.find((result) => result.status === "rejected");
    const finish = await this.process(
      failed
        ? ["rm", "-f", "--", ...pieces]
        : [
            "sh",
            "-ec",
            `trap 'rm -f -- "$@"' EXIT; umask 077; cat -- "$@" > "$0"`,
            path,
            ...pieces,
          ],
    );
    const code = await finish.exitCode;
    if (failed) {
      throw failed.reason;
    }
    if (code !== 0) {
      throw new Error("Could not join Sailbox file parts");
    }
  }
  async #upload(path: string, body: BodyInit, length?: number) {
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
