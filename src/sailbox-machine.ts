import { parseJsonObject } from "./parse";
import { RemoteMachine } from "./remote-machine";
import type { RemoteOptions } from "./remote-machine";
import type { RangeSource } from "./sandbox-machine";
import { SAILBOX_UNSUPPORTED } from "./sandbox-provider";
import { SAILBOX_INSTALL } from "./sailbox-bootstrap";
import { sailboxExec } from "./sailbox-process";

// The provider's Cloudflare edge rejects a whole KB image with HTTP 413.
// agent-default (not a user rule): 2026-12-30 — verified 64 MiB uploads; two streams leave room for the guest proxy and Pi.
const PART_BYTES = 64 * 1024 * 1024;
const UPLOAD_LANES = 2;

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
    const daemon = await this.options.daemon();
    if (!daemon.ok || !daemon.body) {
      throw new Error("Missing Linux pi-env daemon");
    }
    const path = `/tmp/pi-env-${crypto.randomUUID()}.gz`;
    await this.#upload(path, daemon.body);
    await this.bootstrap(
      `${SAILBOX_INSTALL}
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
    if (!this.lease || !this.running) {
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
      id: this.lease.id,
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
