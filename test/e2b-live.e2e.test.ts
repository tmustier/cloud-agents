import type { MachineNetwork } from "../src/sandbox-machine";
import { serveGuestNetwork } from "../src/guest-network";
import { e2bExec } from "../src/e2b-process";
import type { E2bCall } from "../src/e2b-api";
import proxy from "../src/guest-proxy.py?raw";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it, vi } from "vite-plus/test";
import { E2bMachine } from "../src/e2b-machine";
import type { E2bLease } from "../src/e2b-machine";
import { e2bRequest } from "../src/e2b-api";
import type { E2bAccess } from "../src/e2b-api";
import { Sandbox } from "../src/sandbox";
import { fake } from "./node-worker";
import type { WorkspaceSnapshotRecord } from "../src/sandbox";
import type { SandboxEvent } from "../src/sandbox-usage";

const mark = () => {
  let set = false;
  return {
    get: () => set,
    set: (v: boolean) => {
      set = v;
    },
  };
};
const no = () => {
  throw new Error("An offline guest tried to use a Cloudflare feature");
};

it("runs Pi and lasting shell commands on an offline E2B machine, resumes RAM and restores the workspace after a hard stop", async () => {
  const key = process.env["E2B_API_KEY"];
  if (!key) {
    throw new Error("Set E2B_API_KEY for this live test");
  }
  let login: E2bAccess | undefined;
  let lease: E2bLease | undefined;
  const control = {
    e2bKey: async () => key,
    e2bAccess: async (_id: string, change?: E2bAccess | null) => {
      if (change !== undefined) {
        login = change ?? undefined;
      }
      return login;
    },
  };
  const machine = new E2bMachine({
    load: () => lease,
    save: (value) => {
      lease = value;
    },
    call: async (call) => e2bRequest("live-test", call, control),
    daemon: async () =>
      new Response(
        gzipSync(readFileSync("node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env")),
      ),
  });
  const events: Array<SandboxEvent> = [];
  let saved: WorkspaceSnapshotRecord | undefined;
  const files = new Map<string, ArrayBuffer>();
  const sandbox = new Sandbox({
    machine,
    profile: { selected: () => undefined, load: no, save: no, select: no },
    id: "test",
    agentId: "live-test",
    usesSettings: () => false,
    loadSettings: no,
    loadOwner: async () => "test",
    egress: no,
    kb: fake<R2Bucket>({ head: no }),
    files: fake<R2Bucket>({
      put: async (k: string, v: ReadableStream) => {
        files.set(k, await new Response(v).arrayBuffer());
      },
      get: async (k: string) => new Response(files.get(k)),
    }),
    loadWorkspace: async () => saved,
    saveWorkspaceRecord: async (r) => {
      saved = r;
    },
    saveChanges: async () => {},
    keepAlive: async () => {},
    unsaved: mark(),
    restoring: mark(),
    tellAgent: no,
    restored: async () => {},
    folder: () => "/workspace",
    nextFolder: { get: () => undefined, take: no },
    project: {
      get: () => undefined,
      checkedOut: no,
      prepared: no,
      reusesSetups: false,
      setups: no,
      keepSnapshot: no,
      dropSnapshot: no,
    },
    secrets: no,
    record: (e) => events.push(e),
    awake: async () => {},
    activity: { get: () => undefined, put: () => {} },
    sleep: () => ({ quiet: 0, programs: 0, used: 0 }),
  });
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream {
      constructor(_size: number) {
        super();
      }
    },
  );
  try {
    await sandbox.ready();
    await expect(sandbox.startDesktop()).rejects.toThrow("no desktop");
    const env = sandbox.env();
    expect(await env.writeFile("/workspace/hello", "works", BACKGROUND_CONTEXT)).toMatchObject({
      ok: true,
    });
    const exec = async (command: string) => {
      let output = "";
      const result = await sandbox
        .envForCommand({ id: crypto.randomUUID(), isRestarted: false })
        .exec(
          command,
          {
            onOutput: (text) => {
              output += text;
            },
          },
          BACKGROUND_CONTEXT,
        );
      expect(result).toMatchObject({ ok: true, value: { exitCode: 0 } });
      return output;
    };
    expect(
      await exec(
        'test -z "$GH_TOKEN" && ! curl --connect-timeout 2 -fsS https://example.com 2>/dev/null && echo ram >/tmp/ram && cat hello',
      ),
    ).toBe("works");
    await sandbox.rest();
    expect(machine.paused).toBe(true);
    await sandbox.ready();
    expect(await exec("cat /tmp/ram hello")).toBe("ram\nworks");
    expect(events).toContainEqual(
      expect.objectContaining({ event: "sandbox_started", from: "memory" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "sandbox_stopped",
        instance: "e2b",
        allocationUsd: expect.any(Number),
      }),
    );
    await sandbox.stop();
    expect(files.size).toBeGreaterThan(0);
    await sandbox.ready();
    expect(await exec("test ! -e /tmp/ram && cat hello")).toBe("works");
    await sandbox.stop();
  } finally {
    await machine.destroy();
    vi.unstubAllGlobals();
  }
});

it("tunnels curl and gh over an isolated machine stream, including after memory resume", async () => {
  const key = process.env["E2B_API_KEY"];
  if (!key) {
    throw new Error("Set E2B_API_KEY for this live test");
  }
  let login: E2bAccess | undefined;
  const control = {
    e2bKey: async () => key,
    e2bAccess: async (_id: string, change?: E2bAccess | null) => {
      if (change !== undefined) {
        login = change ?? undefined;
      }
      return login;
    },
  };
  const call = (request: E2bCall) => e2bRequest("network-test", request, control);
  const machine = new E2bMachine({
    load: () => undefined,
    save: () => {},
    call,
    daemon: async () =>
      new Response(
        gzipSync(readFileSync("node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env")),
      ),
    proxy: true,
  });
  await machine.configure({
    routed: false,
    egress: () =>
      fake<ReturnType<MachineNetwork["egress"]>>({
        guestTunnel: async ({ id }: { id: string }) => {
          const process = await e2bExec(
            (path, init) =>
              call({
                action: "process",
                id,
                request: new Request(`https://envd.internal${path}`, init),
              }),
            ["python3", "-I", "-c", proxy],
            { cwd: "/", stdin: "pipe", stderr: "ignore" },
          );
          return serveGuestNetwork(process, async (request) => {
            if (request.url === "https://api.github.com/user") {
              return Response.json({ login: "stub-user" });
            }
            if (request.url === "https://example.org/" && request.method === "POST") {
              return new Response(await request.text());
            }
            return new Response("blocked", { status: 403 });
          });
        },
      }),
  });
  const check = async () => {
    await machine.ensureNetwork();
    const command = await machine.exec(
      [
        "sh",
        "-ec",
        `test -x /usr/local/bin/kb
curl --max-time 10 -fsS --data 'from-guest' https://example.org/
gh api user --jq .login
curl --max-time 10 -sS https://denied.example.test/`,
      ],
      { env: machine.shellEnv },
    );
    const result = await command.output();
    expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
    expect(new TextDecoder().decode(result.stdout)).toBe("from-gueststub-user\nblocked");
  };
  try {
    expect(await machine.start()).toBe("fresh");
    await check();
    await machine.pause();
    expect(await machine.start()).toBe("resumed");
    await check();
  } finally {
    await machine.destroy();
  }
});
