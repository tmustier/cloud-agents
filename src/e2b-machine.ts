import { E2B_BOOTSTRAP } from "./e2b-bootstrap";
import { e2bExec } from "./e2b-process";
import type { E2bCall } from "./e2b-api";
import type { RangeSource } from "./sandbox-machine";
import { RemoteMachine } from "./remote-machine";
import type { RemoteLease, RemoteOptions } from "./remote-machine";
import { E2B_UNSUPPORTED } from "./sandbox-provider";
import zstd from "./e2b-zstd.py?raw";

export type E2bLease = RemoteLease;
type E2bOptions = Omit<RemoteOptions, "call" | "renewal"> & {
  call: (call: E2bCall) => Promise<Response>;
};
// agent-default (not a user rule): 2026-12-30 — renew the crash backstop from the durable idle check, not every command.
const LEASE_SECONDS = 300;

// agent-default (not a user rule): 2026-12-30 — four independent envd streams delivered 128 MiB in 9.5s, vs 37s serially.
const UPLOAD_LANES = 4;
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
        if (call.action === "create") return options.call({ ...call, timeout: LEASE_SECONDS });
        if (call.action === "connect")
          return options.call({ action: "connect", id: call.id, timeout: LEASE_SECONDS });
        if (call.action === "process") return options.call(call);
        return options.call({ action: call.action, id: call.id });
      },
    });
  }
  protected async install() {
    await this.bootstrap(
      this.daemonScript(`if ! command -v zstd >/dev/null; then
cat > /usr/local/bin/zstd <<'PY'
${zstd}
PY
chmod +x /usr/local/bin/zstd
fi
${this.network === "proxy" ? E2B_BOOTSTRAP : ""}`),
      await this.options.daemon(),
    );
  }
  async stageFile(path: string, { size, read }: RangeSource) {
    const span = Math.ceil(size / UPLOAD_LANES);
    const writes = Array.from({ length: UPLOAD_LANES }, async (_, index) => {
      const offset = index * span;
      if (offset >= size) {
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
    return (ms * (this.last ? hourly(this.last) : 0)) / 3_600_000;
  }
}

// https://e2b.dev/pricing
function hourly({ cpu, memory }: E2bLease) {
  return cpu * 0.0504 + (memory / 1024) * 0.0162;
}
