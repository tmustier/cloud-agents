import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import { runtimeAssets } from "../scripts/guest-packages.ts";
import { sailboxPackages } from "../scripts/sailbox-packages.ts";
import { serveGuestNetwork } from "../src/guest-network.ts";
import proxy from "../src/guest-proxy.py?raw";
import { sailboxRequest } from "../src/sailbox-api.ts";
import type { SailboxCall } from "../src/sailbox-api.ts";
import { SailboxMachine } from "../src/sailbox-machine.ts";
import { sailboxExec } from "../src/sailbox-process.ts";
import type { MachineNetwork, GuestAddress } from "../src/sandbox-machine.ts";
import type { RemoteLease } from "../src/remote-machine.ts";
import { fake } from "./node-worker.ts";

it("runs a network-isolated Devbox, resumes processes and proxy, and grows without losing them", async () => {
  const key = process.env["SAIL_API_KEY"];
  if (!key) {
    throw new Error("Set SAIL_API_KEY to run a billable Sailbox test");
  }
  let identity: string | undefined;
  let lease: RemoteLease | undefined;
  const agent = crypto.randomUUID();
  const call = (request: SailboxCall) =>
    sailboxRequest(agent, request, {
      sailboxKey: async () => key,
      sailboxAccess: async (id, change) => {
        expect(id).toBe(agent);
        if (change !== undefined) {
          identity = change ?? undefined;
        }
        return identity;
      },
    });
  const runtime = await runtimeAssets();
  const machine = new SailboxMachine({
    load: () => lease,
    save: (value) => {
      lease = value;
    },
    call,
    daemon: async () =>
      new Response(
        gzipSync(readFileSync("node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env")),
      ),
    runtime: async (name) => {
      const part = runtime.find(({ fileName }) => fileName === `machine/${name}`);
      if (!part) {
        throw new Error(`Missing runtime part: ${name}`);
      }
      return new Response(new Uint8Array(part.source));
    },
    squashfuse: async () => new Response(await sailboxPackages()),
  });
  await machine.configure({
    routed: false,
    egress: () =>
      fake<ReturnType<MachineNetwork["egress"]>>({
        guestTunnel: async ({ provider, id }: GuestAddress) => {
          expect(provider).toBe("sailbox");
          const helper = await sailboxExec(
            (route, init) =>
              call({
                action: "process",
                id,
                request: new Request(`https://guest.internal${route}`, init),
              }),
            ["python3", "-I", "-c", proxy],
            { cwd: "/", stdin: "pipe", stderr: "ignore" },
          );
          return serveGuestNetwork(helper, async (request) =>
            request.url === "https://api.github.com/user"
              ? Response.json({ login: "sail-user" })
              : new Response("denied", { status: 403 }),
          );
        },
      }),
  });
  const run = async (script: string) => {
    await machine.ensureNetwork();
    const proc = await machine.exec(["sh", "-ec", script], { env: machine.shellEnv });
    const result = await proc.output();
    expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
    return new TextDecoder().decode(result.stdout);
  };
  try {
    expect(await machine.start()).toBe("fresh");
    expect(machine.memoryTier.memoryMib).toBe(2048);
    const first =
      await run(`test -x /sbin/mount.squashfs && test -x /usr/local/bin/pi-env && test -x /usr/local/bin/kb
if curl --noproxy '*' --max-time 4 -fsS https://example.com; then exit 1; fi
nohup sleep 180 </dev/null >/tmp/sleep-log 2>&1 & echo $! >/tmp/witness
cat /proc/sys/kernel/random/boot_id; gh api user --jq .login`);
    expect(first).toContain("sail-user");
    await machine.pause();
    expect(machine.paused).toBe(true);
    expect(await machine.start()).toBe("resumed");
    expect(
      await run(
        `kill -0 "$(cat /tmp/witness)"; cat /proc/sys/kernel/random/boot_id; gh api user --jq .login`,
      ),
    ).toBe(first);
    await machine.pause();
    expect(await machine.start("large")).toBe("resumed");
    expect(machine.memoryTier).toMatchObject({ memoryMib: 8192, vcpu: 4 });
    expect(await machine.grow("huge")).toBe(true);
    expect(machine.memoryTier).toMatchObject({ memoryMib: 16_384, vcpu: 8 });
    expect(await run('kill -0 "$(cat /tmp/witness)"; nproc; echo hi | zstd | zstd -dc')).toBe(
      "8\nhi\n",
    );
  } finally {
    await machine.destroy();
  }
  expect(identity).toBeUndefined();
});
