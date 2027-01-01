import { formatError } from "./parse";
import { ProcessOutputError } from "./sandbox-machine";
import type { MachineProcess, ProcessOptions } from "./sandbox-machine";

// agent-default (not a user rule): 2027-01-01 — as large as the parts that go to the machine, and half a GiB of its
// disk at most.
const PART_MIB = 64;
const MOST_PARTS = 8;
// agent-default (not a user rule): 2027-01-01 — a command whose output nobody fetches any more ends after this long.
const UNFETCHED_SECONDS = 600;
// agent-default (not a user rule): 2027-01-01 — what a fetch that was cut off left on the disk.
const LEFT_MINUTES = 60;
// agent-default (not a user rule): 2027-01-01 — waits before asking for the rest of a part again.
const RETRY_MS = [0, 500, 2000];

const FOLDER = "/var/tmp/output-";

const KEEP_PART = `waited=0
set -- "$PARTS"/*
while [ $# -ge ${MOST_PARTS} ]; do
  [ $waited -lt ${UNFETCHED_SECONDS * 10} ] || exit 1
  waited=$((waited + 1))
  sleep 0.1
  set -- "$PARTS"/*
done
cat > "$FILE" && echo "\${FILE##*/} $(stat -c %s "$FILE")"`;

/** Runs "$@" with its output in files in the folder $0, and prints the name and size of each that is whole. */
const IN_PARTS = `umask 077
find /var/tmp -maxdepth 1 -name 'output-*' -mmin +${LEFT_MINUTES} -exec rm -rf {} + 2>/dev/null
mkdir "$0" || exit
"$@" | PARTS="$0" SHELL=/bin/sh split -b ${PART_MIB}M -a 6 -d --filter='${KEEP_PART}' - "$0/"
codes=("\${PIPESTATUS[@]}")
[ "\${codes[1]}" = 0 ] || exit "\${codes[1]}"
exit "\${codes[0]}"`;

/** Takes the folder's name away first, so that a command that was cut off cannot add to it meanwhile. */
const REMOVE = `mv -- "$0" "$0.gone" 2>/dev/null; rm -rf -- "$0.gone"`;

async function* lines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    const whole = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = whole.pop() ?? "";
    yield* whole;
  }
}

/** Reads a file to its end, going on from where a read that was cut off got to. */
async function* fetchPart(
  path: string,
  size: number,
  read: (path: string) => Promise<ReadableStream<Uint8Array>>,
) {
  let received = 0;
  for (let attempt = 0; received < size; attempt++) {
    try {
      let at = 0;
      for await (const chunk of await read(path)) {
        const fresh = chunk.subarray(Math.max(0, received - at));
        at += chunk.length;
        if (fresh.length > 0) {
          received += fresh.length;
          yield fresh;
        }
      }
      if (received !== size) {
        throw new Error(`it ended at ${received} of ${size} bytes`);
      }
    } catch (error) {
      const delay = RETRY_MS[attempt];
      if (delay === undefined || received > size) {
        throw new ProcessOutputError(`Could not fetch a command's output: ${formatError(error)}`, {
          cause: error,
        });
      }
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "output_fetched_again",
          received,
          size,
          error: formatError(error),
        }),
      );
      await new Promise((resolve) => {
        setTimeout(resolve, delay);
      });
    }
  }
}

/**
 * Runs a command and fetches what it prints as files. Sail's stream of a command's output can skip a part of it:
 * "reattachment does not guarantee exact output replay", and it keeps the last 1 MiB.
 * https://docs.sailresearch.com/sailbox-sdk#sailboxexecprocess
 */
export async function execInParts(
  run: (argv: Array<string>, options?: ProcessOptions) => Promise<MachineProcess>,
  read: (path: string) => Promise<ReadableStream<Uint8Array>>,
  argv: Array<string>,
  options: ProcessOptions = {},
): Promise<MachineProcess> {
  const folder = FOLDER + crypto.randomUUID();
  const finish = (command: Array<string>) =>
    run(command)
      .then((done) => done.exitCode)
      .catch(() => {});
  const removeAll = () => finish(["sh", "-c", REMOVE, folder]);
  const process = await run(["bash", "-c", IN_PARTS, folder, ...argv], options);
  const { stdout: names, exitCode } = process;
  if (names === null) {
    process.kill();
    throw new Error("No stream for the names of the output's parts");
  }
  async function* parts(from: ReadableStream<Uint8Array>) {
    let fetched: string | undefined;
    try {
      for await (const line of lines(from)) {
        const [, name, size] = /^(\d+) (\d+)$/.exec(line) ?? [];
        if (name === undefined) {
          throw new ProcessOutputError("Invalid name of an output's part");
        }
        const removing = fetched && finish(["rm", "-f", "--", fetched]);
        fetched = `${folder}/${name}`;
        yield* fetchPart(fetched, Number(size), read);
        await removing;
      }
    } finally {
      await removeAll();
    }
  }
  const output = parts(names);
  const stdout = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await output.next();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        process.kill();
        controller.error(error);
      }
    },
    async cancel() {
      process.kill();
      await output.return();
    },
  });
  return {
    stdin: process.stdin,
    stdout,
    stderr: process.stderr,
    exitCode,
    kill() {
      process.kill();
      void removeAll();
    },
    async output() {
      const [out, err, code] = await Promise.all([
        new Response(stdout).arrayBuffer(),
        new Response(process.stderr).arrayBuffer(),
        exitCode,
      ]);
      return { stdout: out, stderr: err, exitCode: code };
    },
  };
}
