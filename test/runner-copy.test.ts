import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { installRunnerCopy, isReplaced, removeOlderCopies } from "../cli/runner-copy.ts";
import { resolveLocalPiEnvBinary, startFailure } from "../cli/runner.ts";
import { folderOnRunner } from "../src/runner-env.ts";

vi.mock("cloudflare:workers", () => ({ exports: {} }));

const ROOT = join(import.meta.dirname, "..");
let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "runner-copy-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function helper(name: string, script: string): string {
  const path = join(folder, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

it("ends when told to, also over a connection that no longer answers", async () => {
  const server = createTcpServer((socket) => socket.on("error", () => {}));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  const runner = spawn(process.execPath, [join(ROOT, "cli", "runner-daemon.ts"), "mac"], {
    env: {
      ...process.env,
      CLOUD_AGENTS_URL: `http://127.0.0.1:${address.port}`,
      CLOUD_AGENTS_RUNNER_TOKEN: "test",
    },
  });
  const ended = once(runner, "exit");
  await once(server, "connection");
  runner.kill();
  expect(await ended).toEqual([0, null]);
  server.close();
}, 20_000);

describe("the runner's own copy", () => {
  it("works without the checkout it came from, and gives way to a newer one as a whole", async () => {
    const checkout = join(folder, "checkout");
    for (const part of ["cli", "src", "package.json"]) {
      cpSync(join(ROOT, part), join(checkout, part), { recursive: true });
    }
    const home = join(folder, "home");
    const entry = await installRunnerCopy(checkout, home, folder, resolveLocalPiEnvBinary());
    const first = realpathSync(join(home, "current"));
    rmSync(checkout, { recursive: true });
    execFileSync(process.execPath, [entry, "--try", "--cwd", folder]);
    expect(isReplaced(first)).toBe(false);

    const broken = helper("broken", "echo no luck >&2; exit 3");
    await expect(installRunnerCopy(ROOT, home, folder, broken)).rejects.toThrow("exited (3)");
    expect(realpathSync(join(home, "current"))).toBe(first);
    expect(readdirSync(home)).toHaveLength(2);

    await installRunnerCopy(ROOT, home, folder, resolveLocalPiEnvBinary());
    const second = realpathSync(join(home, "current"));
    expect(isReplaced(first)).toBe(true);
    removeOlderCopies(second);
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
  });

  it("refuses a default folder that isn't there, and names it", async () => {
    await expect(
      installRunnerCopy(
        ROOT,
        join(folder, "home"),
        join(folder, "gone"),
        resolveLocalPiEnvBinary(),
      ),
    ).rejects.toThrow(`the folder ${join(folder, "gone")} is not on this machine`);
  });
});

it("puts the code of a failed start first", () => {
  const error = Object.assign(new Error("spawn /a/long/path/pi-env EMFILE"), { code: "EMFILE" });
  expect(startFailure(error, folder)).toMatch(/^EMFILE: /);
});

it.each([
  ["~", "/home/ada"],
  ["~/projects/x", "/home/ada/projects/x"],
  [".", "/work"],
  ["src", "/work/src"],
  ["/tmp", "/tmp"],
  ["~other", "/work/~other"],
])("takes the folder %s for %s", (asked, expected) => {
  expect(folderOnRunner(asked, { home: "/home/ada", cwd: "/work", os: "linux" })).toBe(expected);
});

/** Stands in for launchd: one job, started again whenever it ends, as with KeepAlive. */
const LAUNCHCTL = `
state="$HOME/launchd"; mkdir -p "$state"
case "$1" in
  print) [ -f "$state/loop" ] && kill -0 "$(cat "$state/loop")" 2>/dev/null ;;
  bootout)
    [ -f "$state/loop" ] || exit 3
    kill "$(cat "$state/loop")"; kill "$(cat "$state/job")"; rm "$state/loop" ;;
  bootstrap)
    node -e '
      const { spawn } = require("node:child_process");
      const fs = require("node:fs");
      const [state, plist] = process.argv.slice(1);
      const text = fs.readFileSync(plist, "utf8");
      const args = [...text.split("<array>")[1].split("</array>")[0].matchAll(/<string>(.*)<\\/string>/g)].map((m) => m[1]);
      const log = fs.openSync(/StandardOutPath<\\/key>\\s*<string>(.*)<\\/string>/.exec(text)[1], "a");
      const job = args.map((arg) => "\\"" + arg + "\\"").join(" ");
      const loop = spawn("/bin/bash", ["-c", "while :; do " + job + " & echo $! > \\"" + state + "/job\\"; wait; echo ended; sleep 0.2; done"], { detached: true, stdio: ["ignore", log, log] });
      fs.writeFileSync(state + "/loop", String(loop.pid));
      loop.unref();
    ' "$state" "$3" ;;
esac`;
const PLUTIL = `sed -n '/<array>/,/<\\/array>/p' "$5" | sed -n 's/.*<string>\\(.*\\)<\\/string>.*/"\\1"/p' | paste -sd, - | sed 's/^/{"ProgramArguments":[/;s/$/]}/'`;

it("installs over an older runner, keeps its Node and folder, and updates without stopping it", async () => {
  const bin = join(folder, "bin");
  mkdirSync(bin);
  for (const [name, script] of [
    ["launchctl", LAUNCHCTL],
    ["plutil", PLUTIL],
  ] as const) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const server = createServer((_request, response) => response.writeHead(503).end());
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { WebSocketServer } = await import("ws");
  const sockets = new WebSocketServer({ server });
  let connections = 0;
  sockets.on("connection", () => connections++);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  const work = join(folder, "work & play");
  const agents = join(folder, "Library", "LaunchAgents");
  mkdirSync(work);
  mkdirSync(agents, { recursive: true });
  const plist = join(agents, "com.ada.cloud-agents-runner.mac.plist");
  writeFileSync(
    plist,
    `<array>\n<string>${process.execPath}</string>\n<string>/old/cli/cloud-agents.ts</string>\n<string>runner</string>\n<string>start</string>\n<string>mac</string>\n<string>--cwd</string>\n<string>${folder}/work</string>\n</array>`,
  );
  mkdirSync(join(folder, "work"));
  const env = {
    ...process.env,
    // It may set a PATH of its own.
    BASH_ENV: "",
    HOME: folder,
    XDG_DATA_HOME: join(folder, "Application Support"),
    PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${process.env["PATH"]}`,
    CLOUD_AGENTS_URL: `http://127.0.0.1:${address.port}`,
    CLOUD_AGENTS_RUNNER_TOKEN: "test",
  };
  const install = async () => {
    const run = spawn("bash", [join(ROOT, "scripts", "install-mac-runner.sh")], { env });
    let output = "";
    for (const stream of [run.stdout, run.stderr]) {
      stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    }
    const code = await new Promise((resolve) => {
      run.on("close", resolve);
    });
    return { code, output };
  };
  try {
    expect(await install()).toEqual({ code: 0, output: expect.stringContaining("is connected") });
    const installed = readFileSync(plist, "utf8");
    expect(installed).toContain("current/cli/runner-daemon.ts");
    expect(installed).toContain(`<string>${folder}/work</string>`);
    expect(connections).toBe(1);
    expect(await install()).toEqual({
      code: 0,
      output: expect.stringContaining("Updated the copy"),
    });
    expect(connections).toBe(1);
  } finally {
    await once(spawn(join(bin, "launchctl"), ["bootout"], { env }), "close");
    sockets.close();
    server.close();
    server.closeAllConnections();
  }
}, 60_000);
