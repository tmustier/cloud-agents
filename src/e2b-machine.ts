import { e2bExec } from "./e2b-process";
import { e2bHourly } from "./e2b-api";
import type { E2bCall } from "./e2b-api";
import type { RangeSource } from "./sandbox-machine";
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

// agent-default (not a user rule): 2026-12-30 — four independent envd streams delivered 128 MiB in 9.5s, vs 37s serially.
const UPLOAD_LANES = 4;
// agent-default (not a user rule): 2027-01-01 — as on Sailbox.
const PART_BYTES = 64 * 1024 * 1024;
const WRITE_RANGE = `import os, shutil, sys
path, offset, length = sys.argv[1:]
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600), 'wb') as output:
    output.seek(int(offset))
    shutil.copyfileobj(sys.stdin.buffer, output)
    if output.tell() != int(offset) + int(length):
        sys.exit('short or oversized input')`;

export class E2bMachine extends RemoteMachine {
  readonly instance = "e2b";
  readonly image = "e2b/base";
  readonly sizes = E2B;
  readonly label = "E2B";
  // Eight ranges through the guest's tunnel took 19 to 31 s for 422 MB, where `stageFile` took 37 s for 486 MB.
  get fetchesFaster() {
    return this.options.measured === undefined;
  }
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
  async #upload(path: string, body: ReadableStream<Uint8Array>) {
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
  async stageFile(path: string, { size, read }: RangeSource) {
    const { route, lanes } = this.options.measured ?? { route: "stdin", lanes: UPLOAD_LANES };
    if (route === "files") {
      await this.uploadParts(path, { size, read }, { bytes: PART_BYTES, lanes }, (part, body) =>
        this.#upload(part, body),
      );
      return;
    }
    const span = Math.ceil(size / lanes);
    const writes = Array.from({ length: lanes }, async (_, index) => {
      const offset = index * span;
      if (index !== 0 && offset >= size) {
        return;
      }
      const length = Math.min(span, size - offset);
      const stdin = await read(offset, length);
      const process = await this.process(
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
  allocation(_instance: string, ms: number) {
    return (ms * (this.last ? e2bHourly(this.last) : 0)) / 3_600_000;
  }
}
