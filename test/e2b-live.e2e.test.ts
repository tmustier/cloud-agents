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

it("runs Pi and lasting shell commands on an offline E2B machine, resumes RAM and restores a nearly full guest’s workspace after a hard stop", async () => {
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
  const files = new Map<string, Blob>();
  const publish = (key: string, data: Blob) => {
    files.set(key, data);
    return { key, size: data.size };
  };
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
      put: async (k: string, v: BodyInit) => publish(k, await new Response(v).blob()),
      createMultipartUpload: async (k: string) => {
        const parts = new Map<number, Blob>();
        return {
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
      get: async (k: string) => (files.has(k) ? new Response(files.get(k)) : null),
    }),
    loadWorkspace: async () => saved,
    saveWorkspaceRecord: async (r) => {
      saved = r;
    },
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
    const before = await freeBytes();
    const first = await sandbox.saveWorkspace(true);
    expect(files.get(first?.r2Key ?? "")?.size).toBeGreaterThan(before);
    await exec("echo edited > hello");
    const after = await freeBytes();
    await sandbox.stop();
    expect(saved?.previous?.r2Key).toBe(first?.r2Key);
    expect(saved?.r2Key).not.toBe(first?.r2Key);
    expect(files.get(saved?.r2Key ?? "")?.size).toBeGreaterThan(after);
    await sandbox.ready();
    expect(await exec("test ! -e /tmp/ram && cat hello && sha256sum payload")).toBe(
      `edited\n${digest}`,
    );
    await sandbox.stop();
  } finally {
    await machine.destroy();
    vi.unstubAllGlobals();
  }
});
