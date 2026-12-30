import { ensureE2bTemplate } from "../src/e2b-templates";
import type { MachineNetwork } from "../src/sandbox-machine";
import { serveGuestNetwork } from "../src/guest-network";
import { e2bExec } from "../src/e2b-process";
import type { E2bCall } from "../src/e2b-api";
import proxy from "../src/guest-proxy.py?raw";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it } from "vite-plus/test";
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

it("runs Pi and lasting shell commands on an offline E2B machine, resumes RAM and restores a nearly full guest’s workspace after a hard stop", async () => {
  const key = process.env["E2B_API_KEY"];
  if (!key) {
    throw new Error("Set E2B_API_KEY for this live test");
  }
  let login: E2bAccess | undefined;
  let lease: E2bLease | undefined;
  const control = {
    e2bKey: async () => key,
    ensureE2bTemplate: async (memoryMib: number) => {
      await ensureE2bTemplate(key, memoryMib);
    },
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
  const files = new Map<string, Blob>();
  const publish = (key: string, data: Blob) => {
    files.set(key, data);
    return { key, size: data.size };
  };
  let upgrade = false;
  const sandbox = new Sandbox({
    size: {
      preferred: async () => ({ own: "compact", project: upgrade ? "small-12" : "compact-12" }),
      remember: async () => {},
    },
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
      put: async (k: string, v: BodyInit) => publish(k, await new Response(v).blob()),
      createMultipartUpload: async (k: string) => {
        const parts = new Map<number, Blob>();
        return {
          uploadId: k,
          uploadPart: async (partNumber: number, data: BodyInit) => {
            parts.set(partNumber, await new Response(data).blob());
            return { partNumber, etag: String(partNumber) };
          },
          complete: async (uploaded: Array<R2UploadedPart>) => {
            const blobs = uploaded.map(({ partNumber }) => {
              const part = parts.get(partNumber);
              if (!part) {
                throw new Error(`Missing part ${partNumber}`);
              }
              return part;
            });
            return publish(k, new Blob(blobs));
          },
          abort: async () => parts.clear(),
        };
      },
      get: async (k: string, options?: { range?: { offset: number; length: number } }) => {
        const blob = files.get(k);
        if (blob === undefined) {
          return null;
        }
        const { offset = 0, length = blob.size } = options?.range ?? {};
        return new Response(blob.slice(offset, offset + length));
      },
      delete: async (keys: Array<string>) => {
        for (const key of keys) {
          files.delete(key);
        }
      },
    }),
    loadWorkspace: async () => saved,
    saveWorkspaceRecord: async (r) => {
      saved = r;
    },
    loose: { get: () => [], set: () => {} },
    saveChanges: async () => {},
    keepAlive: async () => {},
    unsaved: mark(),
    restoring: mark(),
    tellAgent: (text) => {
      throw new Error(text);
    },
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
  try {
    await sandbox.ready();
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "sandbox_started",
        instance: "e2b",
        memoryMib: 2048,
        vcpu: 2,
      }),
    );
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
      expect(result, output).toMatchObject({ ok: true, value: { exitCode: 0 } });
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
    await sandbox.rest();
    upgrade = true;
    await sandbox.ready();
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "sandbox_started",
        instance: "e2b",
        memoryMib: 3072,
        vcpu: 2,
        from: "image",
      }),
    );
    expect(await exec("test ! -e /tmp/ram && cat hello")).toBe("works");
    const digest = await exec(`set -e
head -c 22M /dev/urandom > payload
read -r free block < <(stat -f -c '%f %S' /tmp)
fallocate -l "$((free * block - 19 * 1024 * 1024))" /tmp/filler
sha256sum payload`);
    const freeBytes = async () =>
      Number(
        await exec(`read -r free block < <(stat -f -c '%f %S' /tmp)
echo $((free * block))`),
      );
    const stored = () => [...files.values()].reduce((sum, blob) => sum + blob.size, 0);
    const before = await freeBytes();
    const first = await sandbox.saveWorkspace(true);
    expect(stored()).toBeGreaterThan(before);
    await exec("echo edited > hello");
    const kept = stored();
    await sandbox.stop();
    expect(saved?.previous?.r2Key).toBe(first?.r2Key);
    expect(saved?.r2Key).not.toBe(first?.r2Key);
    // The payload is kept from the first backup, as it did not change.
    expect(stored() - kept).toBeLessThan(1024 * 1024);
    await sandbox.ready();
    expect(await exec("test ! -e /tmp/ram && cat hello && sha256sum payload")).toBe(
      `edited\n${digest}`,
    );
    await sandbox.stop();
  } finally {
    await machine.destroy();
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
    ensureE2bTemplate: async (memoryMib: number) => {
      await ensureE2bTemplate(key, memoryMib);
    },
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
test -e /run/kb-on-demand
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
    const fixture = Buffer.from("a quick brown fox jumped over the lazy dog");
    const file = "/opt/kb/probe.sqfs";
    await machine.stageFile(file, {
      size: fixture.length,
      read: async (offset, length) =>
        new Blob([fixture.subarray(offset, offset + length)]).stream(),
    });
    const staged = await (await machine.exec(["cat", file])).output();
    expect(Buffer.from(staged.stdout)).toEqual(fixture);
    await expect(
      machine.stageFile(`${file}.short`, {
        size: fixture.length,
        read: async (offset, length) =>
          new Blob([fixture.subarray(offset, offset + length - (offset === 0 ? 1 : 0))]).stream(),
      }),
    ).rejects.toThrow("E2B could not write a file range");
    await check();
    await machine.pause();
    expect(await machine.start()).toBe("resumed");
    await check();
  } finally {
    await machine.destroy();
  }
});
