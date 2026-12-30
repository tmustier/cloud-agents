import { CloudflareMachine, sandboxInstance, WAIT_FOREVER } from "../src/cloudflare-machine";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { scheduler } from "node:timers/promises";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Observation } from "everystate";
import { assertConforms } from "./conform";
import type { ChromeProfile } from "../src/chrome-profile";
import type { NetworkRoute } from "../src/runner-protocol";
import { parseNetworkWait, Sandbox } from "../src/sandbox";
import { isJsonObject } from "../src/parse";
import type { SandboxSleep } from "../src/cost-settings";
import type { SandboxEvent } from "../src/sandbox-usage";
import type { Size } from "../src/sandbox-size";
import type { SandboxInstance } from "../src/cloudflare-machine";
import type { SandboxActivity } from "../src/sandbox";
import type { Project } from "../src/project";
import type { ProjectSnapshot } from "../src/project-snapshots";
import type { Loose, WorkspaceSnapshotRecord } from "../src/sandbox";

const FOLDER = "workspaces/ada/agent";
/** Where backups were kept before each had a name of its own, as agents that have not backed up since have them. */
const FIRST = `${FOLDER}/workspace.tar.zst`;
const NAMED = new RegExp(`^${FOLDER}/backups/[a-z0-9]+-[0-9a-f]{8}\\.tar\\.zst$`);

/** What the archives kept hold, in alphabetical order. */
function archives(r2: Map<string, string>): Array<string> {
  return [...r2].flatMap(([key, text]) => (key.endsWith(".tar.zst") ? [text] : [])).toSorted();
}
const LOADS = "-o /run/agent-secrets.new";
const PROJECT: Project = {
  repo: "me/shop",
  branch: "main",
  author: { name: "Me", login: "me", email: "me@example.com" },
  skills: [],
};
const ROUTINE_MS = 10 * 60_000;

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

/** Bytes kept as a string of one character each, as R2's stand-in holds strings. */
function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) {
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  }
  return text;
}

function binary(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

/** What a backup or restore runs on the machine, which a real folder can stand in for. */
function isBackupCommand(args: Array<string>): boolean {
  const command = args.join(" ");
  return (
    args.includes("python3") ||
    command.includes(" scan /run/") ||
    command.includes("codes=") ||
    command.includes("zstd -dc | tar -x") ||
    command.includes("-cnewer") ||
    command.includes("echo whole")
  );
}

function webStream(from: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      from.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
      from.on("end", () => controller.close());
    },
  });
}

/** Runs a command with /workspace and /run in `root`. */
function realExec(
  root: string,
  args: Array<string>,
  options?: { stdin?: ReadableStream; cwd?: string },
) {
  const local = (text: string) => text.replaceAll(/(?<![\w.-])\/(?=workspace|run\/)/g, `${root}/`);
  const [program = "sh", ...rest] = args;
  const child = spawn(program, rest.map(local), {
    cwd: options?.cwd === undefined ? root : local(options.cwd),
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => {});
  const exitCode = new Promise<number>((resolve) => {
    child.on("close", (code) => resolve(code ?? 1));
  });
  if (options?.stdin === undefined) {
    child.stdin.end();
  } else {
    const input = options.stdin;
    void (async () => {
      try {
        for await (const chunk of input) {
          if (!child.stdin.write(chunk)) {
            await once(child.stdin, "drain");
          }
        }
      } catch {
        // The command ended first.
      }
      child.stdin.end();
    })();
  }
  const stdout = webStream(child.stdout);
  const stderr = webStream(child.stderr);
  return {
    stdout,
    stderr,
    exitCode,
    kill: () => child.kill(),
    output: async () => {
      const [out, err, code] = await Promise.all([
        new Response(stdout).arrayBuffer(),
        new Response(stderr).arrayBuffer(),
        exitCode,
      ]);
      return { stdout: out, stderr: err, exitCode: code };
    },
  };
}

/** A machine whose workspace is one string, and R2, each of which can be told to fail. */
function setUp({
  withProfile = false,
  route = "off",
  reuses = true,
  loadOwner = async () => "ada",
  awake = () => {},
  instance = "standard-2",
  size,
  sleep,
}: {
  withProfile?: boolean;
  route?: NetworkRoute;
  reuses?: boolean;
  loadOwner?: () => Promise<string>;
  awake?: () => void;
  instance?: SandboxInstance;
  size?: ConstructorParameters<typeof Sandbox>[0]["size"];
  sleep?: () => SandboxSleep;
} = {}) {
  const chosen = withProfile ? { name: "Work", id: "profile-id" } : undefined;
  let active: ChromeProfile | undefined;
  const r2 = new Map<string, string>();
  const state = {
    files: "",
    image: "image",
    snapshotFiles: "",
    folder: "/workspace",
    snapshotFolder: "/workspace",
    running: false,
    profileSaves: 0,
    activityWrites: 0,
    profileDeleted: false,
    unavailableSettings: false,
    routingOff: new Array<boolean | undefined>(),
    uploadFails: false,
    snapshots: 0,
    unsaved: false,
    restoring: false,
    record: undefined as WorkspaceSnapshotRecord | undefined,
    lose: (_reason: string) => {},
    packFails: false,
    unpackFails: false,
    hasChanged: true,
    whileUploading: (): void | Promise<void> => {},
    whileListing: (): void | Promise<void> => {},
    whileStopping: async () => {},
    whileLoading: async () => {},
    notices: new Array<string>(),
    warnings: new Array<string>(),
    project: undefined as Project | undefined,
    kept: undefined as ProjectSnapshot | undefined,
    /** What each machine started from, and whether snapshots work here. */
    starts: new Array<string>(),
    takesSnapshots: false,
    generation: 0,
    reuses,
    /** Whether the machine still waits when it is let go. */
    isHeld: true,
    whileStarting: async () => {},
    whileSettingUp: async () => {},
    /** The commit whose setup just ran. */
    setUp: "",
    settles: true,
    whileRestoring: () => {},
    whileSnapshotting: async () => {},
    commands: new Array<string>(),
    scriptRoot: "",
    problems: new Array<string | undefined>(),
    environments: new Array<string>(),
    environmentFails: false,
    environmentThrows: false,
    versionFails: false,
    kbHeads: 0,
    kbGets: 0,
    kbReused: false,
    kbShort: false,
    kbReplace: "",
    secrets: "",
    cloneProblem: "",
    checkedOut: new Array<boolean>(),
    entrypoint: "",
    left: "",
    probeFails: false,
    daemonFailure: "",
    /** A folder whose workspace and /run the backup's commands really use, and each fresh machine starts empty. */
    realRoot: "",
    whileUploadingPart: (): void | Promise<void> => {},
    loose: new Array<Loose>(),
    usage: "",
    instances: new Array<unknown>(),
    events: new Array<SandboxEvent>(),
    changedWhilePacked: false,
  };
  const run = async (command: string, stdin: ReadableStream | undefined, script?: string) => {
    if (state.scriptRoot && command.includes("/run/schedules/")) {
      const local = command.replaceAll("/run/", "./").replaceAll("/workspace/", "./workspace/");
      return execFileSync("sh", ["-c", local], {
        cwd: state.scriptRoot,
        encoding: "utf8",
        env: { ...process.env, SCHEDULED_SCRIPT: script },
      });
    }
    if (command.includes("codes=")) {
      return state.files || "\0";
    }
    if (command.includes("zstd -dc | tar -x -C /workspace")) {
      const packed = (await new Response(stdin).text()).replace("\0", "");
      state.files = state.unpackFails ? packed.slice(0, 2) : packed;
    }
    if (command.includes("&& echo whole")) {
      return state.changedWhilePacked ? "" : "whole\n";
    }
    if (command.includes("-cnewer")) {
      return state.hasChanged ? "./a\nchecked\n" : "checked\n";
    }
    if (command.includes("readlink -f /workspace")) {
      state.whileRestoring();
    }
    if (command.includes("PROJECT_START")) {
      await state.whileStarting();
      return "";
    }
    if (command.includes("echo held")) {
      return state.isHeld ? "held\n" : "";
    }
    if (command.includes("/run/project/held")) {
      await state.whileSettingUp();
      return state.setUp;
    }
    if (
      command.endsWith("cat /run/project/cloned") ||
      command.endsWith("cat /run/project/result")
    ) {
      return state.cloneProblem;
    }
    if (command.includes("/run/commands/*")) {
      if (state.probeFails) {
        throw new Error("probe failed");
      }
      return state.left;
    }
    if (command.startsWith('echo "peak')) {
      return state.usage;
    }
    if (command.startsWith("cat /run/sandbox-image")) {
      return state.image;
    }
    return "";
  };
  const container = {
    get images() {
      return { sandbox: state.image };
    },
    get running() {
      return state.running;
    },
    start: (options: {
      entrypoint: Array<string>;
      image?: string;
      instance?: unknown;
      containerSnapshot?: { id: string };
    }) => {
      state.instances.push(options.instance);
      state.entrypoint = options.entrypoint.join(" ");
      state.starts.push(options.containerSnapshot?.id ?? options.image ?? "");
      const snapshot = options.containerSnapshot?.id === "snapshot";
      if (snapshot && !state.takesSnapshots) {
        throw new Error("snapshot expired");
      }
      state.running = true;
      state.files = snapshot ? state.snapshotFiles : "";
      if (state.realRoot && !snapshot) {
        for (const folder of ["workspace", "run"]) {
          rmSync(join(state.realRoot, folder), { recursive: true, force: true });
          mkdirSync(join(state.realRoot, folder));
        }
      }
    },
    monitor: () => {
      const { promise, reject } = Promise.withResolvers<void>();
      state.lose = (reason) => {
        state.running = false;
        reject(new Error(reason));
      };
      return promise;
    },
    destroy: async (reason: string) => {
      await state.whileStopping();
      state.lose(reason);
      state.running = false;
    },
    interceptAllOutboundHttp: async () => {},
    interceptOutboundHttps: async () => {},
    setInactivityTimeout: async () => {},
    snapshotContainer: async () => {
      state.snapshots++;
      if (!state.takesSnapshots) {
        throw new Error("no snapshots here");
      }
      await state.whileSnapshotting();
      state.snapshotFiles = state.files;
      state.snapshotFolder = state.folder;
      return { id: "snapshot", size: 1 };
    },
    exec: async (
      args: Array<string>,
      options?: { stdin?: ReadableStream; cwd?: string; env?: Record<string, string> },
    ) => {
      if (state.realRoot && isBackupCommand(args)) {
        return realExec(state.realRoot, args, options);
      }
      const command = args.at(-1) ?? "";
      if (
        state.starts.at(-1) === "snapshot" &&
        options?.cwd &&
        options.cwd !== state.snapshotFolder
      ) {
        throw new Error("Working directory does not exist");
      }
      if (command.includes(LOADS)) {
        if (state.environmentThrows) {
          throw new Error("the machine is gone");
        }
        state.environments.push(command);
      }
      state.commands.push(command);
      if (state.daemonFailure && command.includes("pi-env serve")) {
        const errors = Promise.withResolvers<number>();
        const out = new TransformStream<Uint8Array>();
        const err = new TransformStream<Uint8Array>();
        return {
          stdin: new WritableStream({
            write() {
              const failure = new Error(state.daemonFailure);
              void out.writable.abort(failure);
              void err.writable.abort(failure);
              errors.reject(failure);
            },
          }),
          stdout: out.readable,
          stderr: err.readable,
          exitCode: errors.promise,
          kill: () => {},
        };
      }
      if (args.includes("kb") && args.length === 6) {
        state.kbReplace = args[2] ?? "";
      }
      const isFailing =
        (state.kbShort && args.includes("kb") && args.length === 6) ||
        (!state.kbReused && args.includes("kb") && args.length === 5) ||
        (!state.settles && command.includes("readlink -f /workspace")) ||
        // No Python here: backups keep every file in the archive.
        args.some((arg) => arg.includes(" scan /run/")) ||
        (state.packFails && command.includes("codes=")) ||
        (state.environmentFails && command.includes(LOADS)) ||
        (state.unpackFails && command.includes("tar -x -C /workspace"));
      const text = args.includes("save")
        ? "5"
        : args[0] === "cat"
          ? state.files
          : await run(command, options?.stdin, options?.env?.["SCHEDULED_SCRIPT"]);
      const exitCode = isFailing ? 1 : 0;
      return {
        stdout: new Blob([text]).stream(),
        kill: () => {},
        stderr: new Blob([
          isFailing ? "it broke" : `\narchive-bytes:${new Blob([text]).size}\n`,
        ]).stream(),
        exitCode: Promise.resolve(exitCode),
        output: async () => ({
          stdout: new TextEncoder().encode(text).buffer,
          stderr: new TextEncoder().encode(isFailing ? "it broke" : "").buffer,
          exitCode,
        }),
      };
    },
  };
  const uploads = new Map<string, Map<number, string>>();
  const files = {
    delete: async (keys: Array<string>) => {
      for (const key of keys) {
        r2.delete(key);
      }
    },
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      const text = r2.get(key);
      if (text === undefined) {
        return null;
      }
      const { offset = 0, length = text.length } = options?.range ?? {};
      return { body: new Blob([binary(text.slice(offset, offset + length))]).stream() };
    },
    put: async (key: string, body: BodyInit) => {
      await state.whileUploading();
      r2.set(key, latin1(new Uint8Array(await new Response(body).arrayBuffer())));
    },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      await state.whileListing();
      const keys = [...r2.keys()].filter((key) => key.startsWith(prefix)).toSorted();
      const from = cursor === undefined ? 0 : Number(cursor);
      const page = keys.slice(from, from + 2);
      return {
        objects: page.map((key) => ({ key })),
        truncated: from + 2 < keys.length,
        cursor: String(from + 2),
      };
    },
    createMultipartUpload: async (key: string) => {
      const uploadId = `upload-${uploads.size}`;
      const parts = new Map<number, string>();
      uploads.set(uploadId, parts);
      return {
        uploadId,
        uploadPart: async (partNumber: number, data: Uint8Array) => {
          await state.whileUploadingPart();
          parts.set(partNumber, latin1(data));
          return { partNumber, etag: String(partNumber) };
        },
        complete: async (done: Array<{ partNumber: number }>) => {
          r2.set(key, done.map(({ partNumber }) => parts.get(partNumber) ?? "").join(""));
          uploads.delete(uploadId);
        },
        abort: async () => void uploads.delete(uploadId),
      };
    },
    resumeMultipartUpload: (_key: string, uploadId: string) => ({
      abort: async () => void uploads.delete(uploadId),
    }),
  };
  let activity: SandboxActivity | undefined;
  const options: ConstructorParameters<typeof Sandbox>[0] = {
    activity: {
      get: () => activity,
      put: (next) => {
        state.activityWrites++;
        activity = next;
      },
    },
    awake: async () => awake(),
    machine: new CloudflareMachine(fake<Container>(container), instance),
    profile: {
      selected: () => active,
      load: async () => (state.profileDeleted ? undefined : null),
      select: (profile) => {
        active = profile;
      },
      save: async (_profile, body) => {
        await body.cancel();
        if (state.uploadFails) {
          throw new Error("Upload rejected");
        }
        state.profileSaves++;
        return true;
      },
    },
    record: (event) => state.events.push(event),
    id: "id",
    agentId: "agent",
    ...(size !== undefined && { size }),
    ...(sleep !== undefined && { sleep }),
    usesSettings: () => withProfile || route !== "off",
    loadSettings: async () => {
      if (state.unavailableSettings) {
        throw new Error("Cannot read settings");
      }
      return { route, profile: chosen };
    },
    loadOwner,
    egress: ({ props }) => {
      state.routingOff.push(props.routingOff);
      return fake<Fetcher>({});
    },
    kb: fake<R2Bucket>({
      head: async (key: string) => {
        state.kbHeads++;
        return { key, etag: "current" };
      },
      get: async (key: string) => {
        state.kbGets++;
        return { key, etag: "current", size: 123, body: new Blob().stream() };
      },
    }),
    files: fake<R2Bucket>(files),
    loadWorkspace: async () => state.record,
    saveWorkspaceRecord: async (record) => {
      state.record = record;
    },
    loose: { get: () => state.loose, set: (loose) => void (state.loose = loose) },
    saveChanges: async () => {},
    keepAlive: async () => {},
    unsaved: { get: () => state.unsaved, set: (on) => void (state.unsaved = on) },
    restoring: { get: () => state.restoring, set: (on) => void (state.restoring = on) },
    tellAgent: (text, urgent) => {
      state.notices.push(text);
      if (urgent && !state.warnings.length) {
        state.warnings.push(text);
        sandbox.noteActivity();
      }
    },
    restored: async (problem) => void state.problems.push(problem),
    folder: () => state.folder,
    nextFolder: { get: () => undefined, take: () => {} },
    project: {
      get: () => state.project,
      reusesSetups: state.reuses,
      prepared: () => {},
      setups: async (image) => {
        const { generation, kept } = state;
        return kept?.image === image ? { generation, snapshot: kept } : { generation };
      },
      keepSnapshot: async (snapshot, generation) => {
        const isCurrent = generation === state.generation;
        state.kept = isCurrent ? snapshot : state.kept;
        return isCurrent;
      },
      dropSnapshot: async () => void (state.kept = undefined),
      checkedOut: async (isThere) => void state.checkedOut.push(isThere),
    },
    secrets: async () => {
      await state.whileLoading();
      if (state.versionFails) {
        throw new Error("Control restarts");
      }
      return state.secrets;
    },
  };
  const sandbox = new Sandbox(options);
  return {
    sandbox,
    state,
    r2,
    uploads,
    restart: async () => {
      const next = new Sandbox(options);
      await next.keepAfterRestart();
      return next;
    },
  };
}

async function uploading({ sandbox, state }: ReturnType<typeof setUp>, isRoutine = false) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  state.whileUploading = () => {
    state.whileUploading = () => {};
    started.resolve();
    return release.promise;
  };
  const backup = sandbox.saveWorkspace(isRoutine);
  await started.promise;
  return { backup, release };
}

describe("workspace backups", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("leaves the KB alone at startup, shares one download between readers and reuses it after restore", async () => {
    const { state, sandbox } = setUp();
    expect(await sandbox.loadKnowledgeBase()).toBe(false);
    await sandbox.ready();
    expect(state.entrypoint).toContain("/run/kb-on-demand");
    expect(state.kbHeads).toBe(0);
    expect(state.kbGets).toBe(0);
    expect(await Promise.all([sandbox.loadKnowledgeBase(), sandbox.loadKnowledgeBase()])).toEqual([
      true,
      true,
    ]);
    expect(state.kbHeads).toBe(1);
    expect(state.kbGets).toBe(1);
    state.takesSnapshots = true;
    await sandbox.stop();
    state.kbReused = true;
    await sandbox.ready();
    expect(state.kbHeads).toBe(1);
    expect(await sandbox.loadKnowledgeBase()).toBe(true);
    expect(state.kbHeads).toBe(2);
    expect(state.kbGets).toBe(1);
    expect(
      state.events.flatMap((event) => (event.event === "sandbox_kb" ? [event.kbBytes] : [])),
    ).toEqual([123, 0]);
  });

  it.runIf(process.platform === "linux")(
    "loads once per KB mount, even if a saved machine kept its marker but lost the mount",
    () => {
      const folder = mkdtempSync(join(tmpdir(), "kb-wrapper-"));
      try {
        const store = join(folder, "store");
        mkdirSync(join(store, "scripts/kb"), { recursive: true });
        writeFileSync(join(store, "scripts/kb/kb"), 'print("ready")');
        writeFileSync(
          join(folder, "curl"),
          "#!/bin/sh\necho load >> requests; touch store/REVISION; echo 204\n",
          { mode: 0o755 },
        );
        writeFileSync(join(folder, "kb-on-demand"), "");
        const script = readFileSync("container/kb", "utf8")
          .replaceAll("/run/kb-", "kb-")
          .replaceAll("/opt/kb/", "./");
        const run = () =>
          execFileSync("sh", ["-c", script], {
            cwd: folder,
            env: { PATH: `${folder}:${process.env["PATH"]}` },
            encoding: "utf8",
            stdio: "pipe",
            timeout: 5000,
          });
        expect(run()).toBe("ready\n");
        expect(run()).toBe("ready\n");
        expect(readFileSync(join(folder, "requests"), "utf8")).toBe("load\n");
        rmSync(join(store, "REVISION"));
        expect(run()).toBe("ready\n");
        expect(readFileSync(join(folder, "requests"), "utf8")).toBe("load\nload\n");
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "rejects a short KB download before replacing the image and retries on the next request",
    async () => {
      const { state, sandbox } = setUp();
      state.kbShort = true;
      await sandbox.ready();
      expect(await sandbox.loadKnowledgeBase()).toBe(false);
      const dir = mkdtempSync(join(tmpdir(), "kb-"));
      try {
        mkdirSync(join(dir, "kb"));
        writeFileSync(join(dir, "kb/image.sqfs"), "old");
        writeFileSync(join(dir, "kb/image.etag"), "old");
        expect(() =>
          execFileSync(
            "sh",
            ["-c", state.kbReplace.replaceAll("/opt/kb", `${dir}/kb`), "kb", "current", "123"],
            { input: "half", stdio: "pipe" },
          ),
        ).toThrow("image cut short");
        expect(readFileSync(join(dir, "kb/image.sqfs"), "utf8")).toBe("old");
        expect(() => readFileSync(join(dir, "kb/next.sqfs"))).toThrow("ENOENT");
        expect(() => readFileSync(join(dir, "kb/image.etag"))).toThrow("ENOENT");
        state.kbShort = false;
        expect(await sandbox.loadKnowledgeBase()).toBe(true);
        expect(state.kbGets).toBe(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("saves a selected profile periodically, on checkpoint and on stop, never in a container snapshot", async () => {
    const { sandbox, state } = setUp({ withProfile: true });
    expect(sandbox.canChooseProfile).toBe(true);
    await sandbox.ready();
    expect(sandbox.canChooseProfile).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(state.profileSaves).toBe(1);
    await sandbox.checkpoint();
    expect(state.profileSaves).toBe(2);
    await sandbox.stop();
    expect(state.profileSaves).toBe(3);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(state.profileSaves).toBe(3);
    expect(state.snapshots).toBe(0);
    expect(sandbox.canChooseProfile).toBe(true);
  });

  it("starts without consulting Control for settings a sandbox never selected", async () => {
    const { sandbox, state } = setUp();
    state.unavailableSettings = true;
    await sandbox.ready();
    expect(state.running).toBe(true);
    expect(state.routingOff).toEqual([true]);
  });

  it("does not start without registered settings and applies both on retry", async () => {
    const { sandbox, state } = setUp({ withProfile: true, route: "runner:home" });
    state.unavailableSettings = true;
    await expect(sandbox.ready()).rejects.toThrow("Cannot read settings");
    expect(state.running).toBe(false);
    expect(state.routingOff).toEqual([]);
    state.unavailableSettings = false;
    await sandbox.ready();
    expect(state.routingOff).toEqual([false]);
    expect(state.entrypoint).toContain("desktop --route-on &&");
    await sandbox.stop();
    expect(state.profileSaves).toBe(1);
    expect(state.snapshots).toBe(0);
  });

  it("leaves off-started sandboxes independent of route lookups until both handlers are rebound", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    expect(state.routingOff).toEqual([true]);
    expect(state.entrypoint).not.toContain("desktop");
    await sandbox.enableRouting();
    await sandbox.resetBrowserConnections("on");
    await sandbox.enableRouting();
    await sandbox.resetBrowserConnections("runner:home");
    await sandbox.resetBrowserConnections("off");
    expect(state.routingOff).toEqual([true, false, true]);
    expect(state.commands.filter((command) => command.includes("exec desktop"))).toEqual([
      expect.stringContaining("desktop --route-on"),
      expect.stringContaining("desktop --route-on"),
      expect.stringContaining("desktop --route-off"),
    ]);
  });

  it("returns a profile warning alongside a successful workspace checkpoint and keeps running", async () => {
    const { sandbox, state, r2 } = setUp({ withProfile: true });
    await sandbox.ready();
    state.files = "keep this";
    state.uploadFails = true;
    const { workspace, warning } = await sandbox.checkpoint();
    expect(warning).toContain("Upload rejected");
    expect(state.notices).toContain(warning);
    expect(workspace?.r2Key).toMatch(NAMED);
    expect(r2.get(workspace?.r2Key ?? "")).toBe("keep this");
    expect(state.running).toBe(true);
    expect(state.snapshots).toBe(0);
    state.uploadFails = false;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(state.profileSaves).toBe(1);
  });

  it("reports profile upload errors but still backs up the workspace and stops", async () => {
    const { sandbox, state, r2 } = setUp({ withProfile: true });
    await sandbox.ready();
    state.files = "keep this";
    state.uploadFails = true;
    const warning = await sandbox.stop();
    expect(warning).toContain("Upload rejected");
    expect(state.notices).toContain(warning);
    expect(state.running).toBe(false);
    expect(state.snapshots).toBe(0);
    expect(archives(r2)).toEqual(["keep this"]);
  });

  it("renews the profile timer on prepared sandbox activity but not on backups alone", async () => {
    const { sandbox, state } = setUp({ withProfile: true });
    await sandbox.ready();
    await vi.advanceTimersByTimeAsync(13 * 60_000);
    await sandbox.ready();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(state.profileSaves).toBe(7);
    await vi.advanceTimersByTimeAsync(17 * 60_000);
    expect(state.profileSaves).toBe(16);
  });

  it("drops a deleted selection rather than saving an empty replacement or suppressing future snapshots", async () => {
    const { sandbox, state } = setUp({ withProfile: true });
    state.profileDeleted = true;
    await sandbox.ready();
    await sandbox.stop();
    expect(state.profileSaves).toBe(0);
    expect(state.snapshots).toBe(1);
  });

  it("keeps the backup before the latest, and can go back to it", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.saveWorkspace();
    state.files = "two";
    await sandbox.saveWorkspace();
    expect(archives(r2)).toEqual(["one", "two"]);
    const [first, second] = [state.record?.previous?.r2Key, state.record?.r2Key];
    expect(r2.get(second ?? "")).toBe("two");
    state.files = "three";
    await sandbox.saveWorkspace();
    expect(archives(r2)).toEqual(["three", "two"]);
    expect(state.record?.previous?.r2Key).toBe(second);
    expect(r2.has(first ?? "")).toBe(false);

    await expect(sandbox.usePreviousBackup()).rejects.toThrow("Stop it first");
    state.running = false;
    await sandbox.usePreviousBackup();
    await sandbox.ready();
    expect(state.files).toBe("two");
    expect(state.record?.r2Key).toBe(second);
  });

  it("deletes both backups while no machine runs, and starts over afterwards", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.saveWorkspace();
    await sandbox.saveWorkspace();
    expect(await sandbox.deleteBackups()).toBe(false);
    expect(r2.size).toBe(2);

    await sandbox.stop();
    expect(await sandbox.deleteBackups()).toBe(true);
    expect(r2.size).toBe(0);
    expect(state.record).toBeUndefined();
    expect(state.notices.at(-1)).toContain("were deleted");

    await sandbox.ready();
    expect(state.files).toBe("");
    expect(state.problems.at(-1)).toBeUndefined();
  });

  it("has a start wait while the backups are deleted, and then begin without files", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.stop();
    state.files = "";
    const started = state.starts.length;
    const listing = Promise.withResolvers<void>();
    const goOn = Promise.withResolvers<void>();
    state.whileListing = () => {
      listing.resolve();
      return goOn.promise;
    };
    const deleting = sandbox.deleteBackups();
    await listing.promise;
    const starting = sandbox.ready();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.starts).toHaveLength(started);
    expect(await sandbox.deleteBackups()).toBe(false);
    goOn.resolve();
    expect(await deleting).toBe(true);
    await starting;
    expect(state.running).toBe(true);
    expect(state.files).toBe("");
    expect(state.problems.every((problem) => problem === undefined)).toBe(true);
    expect(r2.size).toBe(0);
  });

  it("lets a start go ahead with its files when their deletion fails", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.stop();
    state.files = "";
    state.whileListing = () => Promise.reject(new Error("R2 is down"));
    const deleting = sandbox.deleteBackups();
    const starting = sandbox.ready();
    await expect(deleting).rejects.toThrow("R2 is down");
    await starting;
    expect(state.files).toBe("one");
  });

  it("keeps only the latest backup once stopped, unless files changed while it was packed", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.saveWorkspace();
    state.files = "two";
    state.changedWhilePacked = true;
    await sandbox.saveWorkspace();
    expect(await sandbox.keepLatestBackup()).toBe(false);
    await sandbox.stop();
    expect(archives(r2)).toEqual(["two", "two"]);
    expect(state.record).toMatchObject({ changedWhilePacked: true });
    expect(await sandbox.keepLatestBackup()).toBe(true);
    expect(r2.size).toBe(2);

    state.changedWhilePacked = false;
    await sandbox.ready();
    state.files = "three";
    await sandbox.stop();
    expect(state.record).toMatchObject({ previous: { changedWhilePacked: true } });
    expect(state.record?.changedWhilePacked).toBeUndefined();
    expect(archives(r2)).toEqual(["three", "two"]);
    expect(await sandbox.keepLatestBackup()).toBe(true);
    expect([...r2.keys()]).toEqual([state.record?.r2Key]);
    expect(state.record?.previous).toBeUndefined();
    await sandbox.ready();
    expect(state.files).toBe("three");
  });

  it("stops, and leaves the backup alone, when the files can't be restored", async () => {
    const { sandbox, state, r2 } = setUp();
    r2.set(FIRST, "work");
    state.record = { image: "old", r2Key: FIRST, savedAt: 1 };
    state.unpackFails = true;
    await expect(sandbox.ready()).rejects.toThrow("could not be restored");
    expect(state.running).toBe(false);
    expect(state.problems).toHaveLength(1);
    await sandbox.saveWorkspace();
    expect([...r2]).toEqual([[FIRST, "work"]]);

    state.unpackFails = false;
    await sandbox.ready();
    expect(state.files).toBe("work");
    expect(state.problems.at(-1)).toBeUndefined();
  });

  it("neither uses nor backs up a machine cut off while it got its files", async () => {
    const { sandbox, state, r2 } = setUp();
    r2.set(FIRST, "work");
    Object.assign(state, {
      record: { image: "old", r2Key: FIRST, savedAt: 1 },
      running: true,
      restoring: true,
      files: "wo",
    });
    await expect(sandbox.saveWorkspace()).rejects.toThrow("does not have its files yet");
    await sandbox.ready();
    expect(state.files).toBe("work");
    expect([...r2]).toEqual([[FIRST, "work"]]);
  });

  it("keeps the last backup when packing fails, and says so", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.saveWorkspace();
    state.files = "two";
    vi.setSystemTime(Date.now() + 37 * 60_000);
    state.packFails = true;
    const kept = state.record?.r2Key;
    await expect(sandbox.saveWorkspace()).rejects.toThrow("it broke");
    expect(archives(r2)).toEqual(["one"]);
    expect(state.record?.r2Key).toBe(kept);
    expect(state.warnings).toEqual([expect.stringContaining("37 min ago")]);
    expect(state.warnings[0]).toContain("Pushing");
  });

  it("stores the agent's work once in a while, but its owner's first use at once", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    const writes = state.activityWrites;
    for (let second = 0; second < 10; second++) {
      sandbox.noteWork();
      vi.setSystemTime(Date.now() + 1000);
    }
    expect(state.activityWrites - writes).toBeLessThanOrEqual(1);
    sandbox.noteInteraction();
    expect(state.activityWrites - writes).toBeLessThanOrEqual(2);
    vi.setSystemTime(Date.now() + 20_000);
    sandbox.noteWork();
    const worked = Date.now();
    const next = await restart();
    expect(next.restsAt).toBe(Math.max(worked + 60_000, worked - 20_000 + 20 * 60_000));
  });

  it("leaves no backup timer behind once its machine stops", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    sandbox.noteWork();
    await sandbox.stop();
    expect(state.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves a failed first idle backup running for the agent to rescue its work", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    sandbox.noteWork();
    state.packFails = true;
    vi.setSystemTime(sandbox.restsAt);
    expect(await sandbox.rest()).toBeGreaterThan(Date.now());
    expect(state.warnings).toEqual([expect.stringContaining("no earlier backup")]);
    expect(state.running).toBe(true);
    expect(state.unsaved).toBe(true);
  });

  it.each(["same", "upgrade", "expired", "unavailable"])(
    "restores the last checkpoint, checking the image and falling back to R2 (%s)",
    async (how) => {
      const { sandbox, state } = setUp();
      await sandbox.ready();
      state.takesSnapshots = how !== "unavailable";
      state.files = "my work";
      await sandbox.stop();
      if (how === "upgrade") {
        state.image = "new";
      } else if (how === "expired") {
        state.takesSnapshots = false;
      }
      await sandbox.ready();
      expect(state.files).toBe("my work");
      const starts =
        how === "same" ? ["snapshot"] : how === "expired" ? ["snapshot", "image"] : [state.image];
      expect(state.starts.slice(1)).toEqual(starts);
      if (how === "expired") {
        expect(state.record?.containerSnapshotId).toBeUndefined();
      }
    },
  );

  it("restores the backup when a snapshot lacks the agent's current working directory", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.takesSnapshots = true;
    state.files = "my work";
    await sandbox.stop();
    state.folder = "/cloud/agents/a";
    await sandbox.ready();
    expect(state.starts).toEqual(["image", "snapshot", "image"]);
    expect(state.files).toBe("my work");
    expect(state.record?.containerSnapshotId).toBeUndefined();
  });

  it("backs up while the agent works, unless nothing changed", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "one";
    await vi.advanceTimersByTimeAsync(ROUTINE_MS);
    vi.useRealTimers();
    await vi.waitFor(() => expect(archives(r2)).toEqual(["one"]));

    await sandbox.clientLeft();
    state.hasChanged = false;
    const { size } = r2;
    const before = state.record?.r2Key;
    await sandbox.saveWorkspace(true);
    expect([r2.size, state.record?.r2Key]).toEqual([size, before]);
  });

  it("stops 60 s after its last command, 5 minutes while a program it started runs, not within 20 of its owner", async () => {
    const { sandbox, state } = setUp();
    const begun = Date.now();
    await sandbox.ready();
    expect(await sandbox.rest()).toBe(begun + 60_000);
    await vi.advanceTimersByTimeAsync(61_000);
    state.left = "working";
    expect(await sandbox.rest()).toBe(Date.now() + 60_000);
    const worked = Date.now();
    state.left = "programs";
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await sandbox.rest()).toBe(worked + 5 * 60_000);
    expect(state.running).toBe(true);
    sandbox.noteInteraction();
    const seen = Date.now();
    state.left = "";
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(await sandbox.rest()).toBe(seen + 20 * 60_000);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    state.files = "late";
    state.unsaved = true;
    expect(await sandbox.rest()).toBeUndefined();
    expect(state.running).toBe(false);
    expect(state.record?.r2Key).toBeDefined();
    expect(await sandbox.rest()).toBeUndefined();
  });

  it("stops when its owner has sandboxes stop, also once they change that while it runs", async () => {
    let times: SandboxSleep = { quiet: 2, programs: 10, used: 30 };
    const { sandbox, state } = setUp({ sleep: () => times });
    const begun = Date.now();
    await sandbox.ready();
    expect(await sandbox.rest()).toBe(begun + 2 * 60_000);
    state.left = "programs";
    await vi.advanceTimersByTimeAsync(121_000);
    expect(await sandbox.rest()).toBe(begun + 10 * 60_000);
    times = { quiet: 20, programs: 5, used: 5 };
    await sandbox.followSleep();
    expect(await sandbox.rest()).toBe(begun + 20 * 60_000);
    state.left = "";
    times = { quiet: 1, programs: 5, used: 5 };
    await sandbox.followSleep();
    expect(await sandbox.rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("obeys the idle deadlines across cold alarms, including a return during the last save", async () => {
    const minute = 60_000;
    const trace: Array<Observation> = [];
    for (const first of ["idle", "working", "programs", "owner"]) {
      for (const during of ["absent", "work", "owner", "late"]) {
        const { sandbox, restart, state } = setUp();
        let machine = sandbox;
        const observe = (action: string, params?: Array<unknown>, delay?: number) => {
          const remaining = Math.max(0, machine.restsAt - Date.now()) / minute;
          trace.push({ action, params, state: { running: machine.running, remaining, delay } });
        };
        const advance = (minutes: number) => {
          vi.setSystemTime(Date.now() + minutes * minute);
          observe("Advance", [minutes]);
        };
        const cold = async () => {
          machine = await restart();
          observe("Reconstruct");
        };
        const activity = (owner: boolean) => {
          if (owner) {
            machine.noteInteraction();
          } else {
            machine.noteWork();
          }
          observe("Activity", [owner]);
        };
        const alarm = async (probe: string) => {
          state.left = probe;
          const again = await machine.rest();
          observe("Alarm", [probe], again === undefined ? 0 : (again - Date.now()) / minute);
        };
        await machine.ready();
        observe("Start");
        if (first === "owner") {
          activity(true);
        }
        advance(1);
        await cold();
        if (first !== "idle") {
          await alarm(first === "owner" ? "idle" : first);
          advance(first === "owner" ? 19 : first === "programs" ? 4 : 1);
          await cold();
        }
        state.left = "";
        state.whileUploading = () => {
          observe("BeginSave");
          if (during !== "absent") {
            activity(during === "owner");
            if (during === "late") {
              advance(1);
            }
          }
        };
        const next = await machine.rest();
        observe("FinishSave", undefined, next === undefined ? 0 : (next - Date.now()) / minute);
        state.whileUploading = () => {};
        if (machine.running) {
          advance(20);
          await cold();
          await alarm("idle");
        }
      }
    }
    assertConforms("SandboxLifecycle", trace);
  });

  it("stops even if every idle check starts a fresh object", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    state.files = "kept";
    const worked = Date.now();
    state.left = "programs\ncpu 1000000";
    vi.setSystemTime(worked + 60_000);
    expect(await (await restart()).rest()).toBe(worked + 5 * 60_000);
    vi.setSystemTime(worked + 5 * 60_000);
    state.left = "programs\ncpu 121000000";
    expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    state.left = "programs\ncpu 122000000";
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
    expect(state.record?.r2Key).toBeDefined();
  });

  it("stops a machine kept busy by its programs alone two hours after the agent's last command", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    const worked = Date.now();
    let used = 1_000_000;
    state.left = `programs\ncpu ${used}`;
    vi.setSystemTime(worked + 5 * 60_000);
    expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    while (Date.now() < worked + 2 * 60 * 60_000 - 60_000) {
      vi.advanceTimersByTime(60_000);
      used += 30_000_000;
      state.left = `programs\ncpu ${used}`;
      expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    }
    vi.advanceTimersByTime(60_000);
    used += 30_000_000;
    state.left = `programs\ncpu ${used}`;
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("reports owner holds relative to the agent's work even after a restart", async () => {
    const { sandbox, restart } = setUp();
    await sandbox.ready();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    sandbox.noteInteraction();
    const log = vi.spyOn(console, "log");
    try {
      await (await restart()).rest();
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"why":"owner","workedMinutesAgo":31,"seenMinutesAgo":0'),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("keeps the owner's deadline, not the restart time, across deploys", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    sandbox.noteInteraction();
    const due = Date.now() + 20 * 60_000;
    vi.setSystemTime(due - 1);
    expect(await (await restart()).rest()).toBe(due);
    vi.setSystemTime(due);
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("samples CPU again after a long owner grace period before stopping a background job", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    sandbox.noteInteraction();
    vi.setSystemTime(Date.now() + 20 * 60_000);
    state.left = "programs\ncpu 1000000";
    expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    state.left = "programs\ncpu 31000000";
    expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    expect(state.running).toBe(true);
  });

  it("gives a machine without an activity record one grace period", async () => {
    const { state, restart } = setUp();
    state.running = true;
    expect(await (await restart()).rest()).toBe(Date.now() + 60_000);
    vi.advanceTimersByTime(60_000);
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("waits during startup but discards a cut-off restore without backing it up", async () => {
    const { sandbox, state, restart, r2 } = setUp();
    state.whileStarting = async () => {
      expect(await sandbox.rest()).toBe(Date.now() + 60_000);
    };
    await sandbox.ready();
    state.restoring = true;
    state.files = "partial";
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
    expect(r2.size).toBe(0);
  });

  it("closes Pi cleanly when the machine drops both daemon streams during a request", async () => {
    const { sandbox, state } = setUp();
    state.daemonFailure = "E2B SendSignal (502)";
    const result = await sandbox.env().exists("lost", BACKGROUND_CONTEXT);
    expect(result.ok).toBe(false);
    expect(state.commands.some((command) => command.includes("pi-env serve"))).toBe(true);
  });

  it("keeps preparing the project when Pi connects during a warm start", async () => {
    const owner = Promise.withResolvers<string>();
    const { sandbox, state } = setUp({ loadOwner: () => owner.promise });
    state.project = PROJECT;
    const start = sandbox.prepare();
    sandbox.env();
    owner.resolve("ada");
    await start;
    await sandbox.ready();
    expect(state.starts).toEqual(["image"]);
  });

  it("cancels a start suspended in Control when the owner stops the machine", async () => {
    const owner = Promise.withResolvers<string>();
    const { sandbox, state } = setUp({ loadOwner: () => owner.promise });
    const start = sandbox.prepare();
    const stop = sandbox.stop();
    await vi.advanceTimersByTimeAsync(0);
    owner.resolve("ada");
    await expect(start).rejects.toThrow("stopped while starting");
    await stop;
    expect(state.starts).toEqual([]);
    await sandbox.ready();
    expect(state.starts).toEqual(["image"]);
  });

  it("does not launch a machine without its idle check", async () => {
    const { sandbox, state } = setUp({
      awake: () => {
        throw new Error("no alarm");
      },
    });
    await expect(sandbox.ready()).rejects.toThrow("no alarm");
    expect(state.starts).toEqual([]);
  });

  it("retries failed probes without counting them as work forever", async () => {
    const { sandbox, state, restart } = setUp();
    await sandbox.ready();
    state.probeFails = true;
    const worked = Date.now();
    vi.setSystemTime(worked + 60_000);
    expect(await sandbox.rest()).toBe(Date.now() + 60_000);
    vi.setSystemTime(worked + 20 * 60_000);
    expect(await (await restart()).rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("stays up while a program it left running keeps the CPU busy", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    const worked = Date.now();
    await vi.advanceTimersByTimeAsync(61_000);
    state.left = "programs\ncpu 1000000";
    expect(await sandbox.rest()).toBe(worked + 5 * 60_000);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    state.left = "programs\ncpu 121000000";
    expect(await sandbox.rest()).toBe(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    state.left = "programs\ncpu 122000000";
    expect(await sandbox.rest()).toBeUndefined();
    expect(state.running).toBe(false);
  });

  it("asks to be looked at once for each time it starts", async () => {
    let woken = 0;
    const { sandbox } = setUp({ awake: () => void woken++ });
    await sandbox.ready();
    await sandbox.startDesktop();
    expect(woken).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await sandbox.rest()).toBeUndefined();
    await sandbox.ready();
    expect(woken).toBe(2);
  });

  it("reports a confirmed OOM once and restores the workspace one step up on request", async () => {
    let preferred: Size = "compact";
    const { sandbox, state, restart } = setUp({
      instance: "compact",
      size: {
        preferred: async () => ({ own: preferred }),
        remember: async ({ size }) => void (preferred = size),
      },
    });
    await sandbox.ready();
    state.files = "unfinished work";
    await sandbox.checkMemory();
    expect(state.notices).toEqual([]);
    state.usage = "oom 1";
    await sandbox.checkMemory();
    expect(state.notices).toEqual([
      expect.stringMatching(/ran out of memory.*more memory.*sandbox_stop/),
    ]);
    expect(preferred).toBe("small-9");
    expect(state.running).toBe(true);
    const next = await restart();
    await next.checkMemory();
    await next.stopForAgent();
    expect(state.running).toBe(false);
    expect(state.notices).toHaveLength(1);
    state.usage = "oom 0";
    await next.ready();
    expect(state.instances.at(-1)).toMatchObject({ memoryMib: 3072 });
    expect(state.files).toBe("unfinished work");
    state.usage = "oom 1";
    await next.checkMemory();
    expect(state.notices).toHaveLength(2);
  });

  it("records a background OOM at idle without promising more RAM at the largest tier", async () => {
    const { sandbox, state } = setUp({ instance: "big" });
    await sandbox.ready();
    sandbox.noteWork();
    state.usage = "oom 1\ndisk 13000000000";
    vi.setSystemTime(sandbox.restsAt);
    await sandbox.rest();
    expect(state.events).toContainEqual(
      expect.objectContaining({ event: "sandbox_usage", oomKills: 1 }),
    );
    expect(state.notices).toEqual([expect.stringContaining("no automatic memory increase")]);
    expect(state.running).toBe(false);
  });

  it("keeps the machine if an agent asks to stop during work or a failed backup", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.left = "working";
    await expect(sandbox.stopForAgent()).rejects.toThrow("still in use");
    state.left = "";
    state.packFails = true;
    await expect(sandbox.stopForAgent()).rejects.toThrow("it broke");
    state.packFails = false;
    state.changedWhilePacked = true;
    await expect(sandbox.stopForAgent()).rejects.toThrow("stable workspace backup");
    state.changedWhilePacked = false;
    state.whileUploading = () => sandbox.noteWork();
    await expect(sandbox.stopForAgent()).rejects.toThrow("still in use");
    expect(state.running).toBe(true);
  });

  it("moves up only at a fresh start, keeping the active size and cost across object restarts", async () => {
    let preferred: Size = "compact";
    const { sandbox, state, restart } = setUp({
      instance: sandboxInstance(undefined),
      size: {
        preferred: async () => ({ own: preferred }),
        remember: async ({ size }) => void (preferred = size),
      },
    });
    const startedAt = Date.now();
    await sandbox.ready();
    expect(state.instances).toEqual([{ vcpu: 4, memoryMib: 2048, diskMb: 9000 }]);
    expect(state.entrypoint).toContain("echo 1 > /proc/sys/vm/overcommit_memory");
    state.usage = `peak ${1.5 * 2 ** 30}`;
    await sandbox.saveWorkspace();
    expect(preferred).toBe("compact");
    state.usage = `peak ${1.75 * 2 ** 30}`;
    await sandbox.saveWorkspace();
    expect(preferred).toBe("small-9");
    await sandbox.ready();
    expect(state.instances).toHaveLength(1);
    const next = await restart();
    vi.setSystemTime(startedAt + 100_000);
    state.usage = "oom 1";
    await next.stop();
    expect(state.events).toContainEqual(
      expect.objectContaining({
        event: "sandbox_usage",
        startedAt,
        instance: "compact",
        moveTo: "small-9",
        causes: ["oom"],
        oomKills: 1,
      }),
    );
    expect(state.events.at(-1)).toMatchObject({
      event: "sandbox_stopped",
      startedAt,
      allocationUsd: expect.closeTo(0.000563, 8),
    });
    await next.ready();
    expect(state.instances.at(-1)).toEqual({ vcpu: 4, memoryMib: 3072, diskMb: 9000 });
    await next.stop();
    expect(preferred).toBe("medium-9");
    await next.ready();
    expect(state.instances.at(-1)).toEqual({ vcpu: 4, memoryMib: 4096, diskMb: 9000 });
  });

  it("tracks one attempt per start, separating even same-millisecond retries from shared waits", async () => {
    let reject = true;
    const { sandbox, state } = setUp({
      loadOwner: async () => {
        if (reject) {
          throw new Error("private details");
        }
        return "ada";
      },
    });
    const startedAt = Date.now();
    await expect(sandbox.ready()).rejects.toThrow("private details");
    reject = false;
    await Promise.all([sandbox.ready(), sandbox.ready()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.events).toMatchObject([
      { event: "sandbox_starting", startedAt },
      { event: "sandbox_failed", startedAt, stage: "prepare", totalMs: 0 },
      { event: "sandbox_starting", startedAt: startedAt + 1 },
      { event: "sandbox_started", startedAt: startedAt + 1, from: "image" },
      { event: "sandbox_ready", startedAt: startedAt + 1, from: "image", totalMs: 0 },
    ]);
    expect(JSON.stringify(state.events)).not.toContain("private details");
  });

  it("records project failure instead of readiness without copying the project log", async () => {
    const { sandbox, state } = setUp();
    const startedAt = Date.now();
    state.project = PROJECT;
    state.cloneProblem = "sensitive repo name";
    state.whileStarting = async () => {
      vi.setSystemTime(startedAt + 123);
    };
    await sandbox.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.events).toMatchObject([
      { event: "sandbox_starting", startedAt },
      { event: "sandbox_started", startedAt },
      { event: "sandbox_failed", stage: "project", startedAt, totalMs: 123, from: "image" },
    ]);
    expect(JSON.stringify(state.events)).not.toContain(state.cloneProblem);
  });

  it("records why a machine ended by itself, and no such end for one that was stopped", async () => {
    const { sandbox, state, restart } = setUp();
    const ends = () => state.events.filter((event) => event.event === "sandbox_stopped");
    await sandbox.ready();
    await sandbox.stop();
    await sandbox.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(ends()).toMatchObject([{ why: "asked" }]);
    state.lose("the host went away");
    await vi.advanceTimersByTimeAsync(0);
    expect(ends()).toMatchObject([{ why: "asked" }, { why: "lost", reason: "the host went away" }]);
    await sandbox.ready();
    await restart();
    state.lose("again");
    await vi.advanceTimersByTimeAsync(0);
    expect(ends().at(-1)).toMatchObject({ why: "lost", reason: "again" });
  });

  it("starts big directly for a project that already needed it", async () => {
    const { sandbox, state } = setUp({
      instance: "compact",
      size: {
        preferred: async () => ({ own: "compact", project: "big" }),
        remember: async () => {},
      },
    });
    await sandbox.ready();
    expect(state.instances).toEqual([{ vcpu: 4, memoryMib: 6144, diskMb: 12_000 }]);
    state.usage = `peak ${2 * 2 ** 30}`;
    await sandbox.saveWorkspace();
    expect(state.events.find((e) => e.event === "sandbox_usage")).not.toHaveProperty("moveTo");
  });

  it("keeps a measured agent's RAM and its project's disk, respecting the machine minimum", async () => {
    const { sandbox, state } = setUp({
      instance: "small",
      size: {
        preferred: async () => ({ own: "compact", measured: true, project: "big-14" }),
        remember: async () => {},
      },
    });
    await sandbox.ready();
    expect(state.instances).toEqual([{ vcpu: 4, memoryMib: 3072, diskMb: 14_000 }]);
  });

  it("prices a disk-heavy project by the actual shape after a restart", async () => {
    const { sandbox, state, restart } = setUp({
      instance: "compact",
      size: {
        preferred: async () => ({ own: "medium-9", project: "compact-14" }),
        remember: async () => {},
      },
    });
    const start = Date.now();
    await sandbox.ready();
    expect(state.instances.at(-1)).toEqual({ vcpu: 4, memoryMib: 4096, diskMb: 14_000 });
    expect(state.events.find((e) => e.event === "sandbox_started")).toMatchObject({
      instance: "medium-14",
      preferred: { own: "medium-9", project: "compact-14" },
      memoryMib: 4096,
      diskMb: 14_000,
    });
    const next = await restart();
    vi.setSystemTime(start + 100_000);
    await next.stop();
    expect(state.events.at(-1)).toMatchObject({
      instance: "medium-14",
      allocationUsd: expect.closeTo(0.001098, 8),
    });
  });

  it("saves files while a portal is in use, and the machine once it is quiet", async () => {
    const { sandbox, state, r2 } = setUp();
    state.takesSnapshots = true;
    await sandbox.ready();
    await sandbox.saveWorkspace();
    state.files = "one";
    await sandbox.saveVisits(false);
    expect([...r2.values()]).toContain("one");
    expect(state.record?.containerSnapshotId).toBeUndefined();
    const portable = state.record;
    state.uploadFails = true;
    state.hasChanged = false;
    await sandbox.saveVisits(true);
    expect(state.record?.containerSnapshotId).toBe("snapshot");
    expect(state.record?.r2Key).toBe(portable?.r2Key);
    expect(state.record?.previous).toEqual(portable?.previous);
    state.uploadFails = false;
    state.hasChanged = true;
    state.files = "between";
    await sandbox.saveVisits(false);
    state.files = "two";
    await sandbox.saveVisits(true);
    expect([...r2.values()]).toContain("two");
    expect(state.record?.containerSnapshotId).toBe("snapshot");
    const saved = state.record;
    state.hasChanged = false;
    await sandbox.saveVisits(true);
    await sandbox.saveVisits(false);
    expect(state.record).toBe(saved);
  });

  it.each(["stop", "rest", "restAfterScripts"] as const)(
    "two tools waiting for %s share one new machine",
    async (end) => {
      for (const stillRunning of [true, false]) {
        const { sandbox, state } = setUp();
        if (end === "restAfterScripts") {
          await sandbox.startScript("one", "true", 10);
        } else {
          await sandbox.ready();
        }
        vi.setSystemTime(sandbox.restsAt);
        const stopping = Promise.withResolvers<void>();
        const stopped = Promise.withResolvers<void>();
        state.whileStopping = async () => {
          state.running = stillRunning;
          stopping.resolve();
          await stopped.promise;
        };
        const shutdown = sandbox[end]();
        await stopping.promise;
        const tools = [sandbox.ready(), sandbox.ready()];
        stopped.resolve();
        await Promise.all([shutdown, ...tools]);
        expect(state.starts, `running during destroy: ${stillRunning}`).toEqual(["image", "image"]);
        expect(sandbox.running).toBe(true);
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "does not keep a sandbox awake on the PID of an interrupted script",
    async () => {
      const { sandbox, state, restart } = setUp();
      await sandbox.ready();
      await sandbox.checkpoint();
      expect(sandbox.dirty).toBe(false);
      const root = mkdtempSync(join(tmpdir(), "schedule-lost-"));
      state.scriptRoot = root;
      try {
        writeFileSync(join(root, "sandbox-ready"), "");
        mkdirSync(join(root, "project"));
        mkdirSync(join(root, "workspace"));
        await sandbox.startScript(
          "check.run",
          'touch -t 209901010000 workspace/progress; kill -KILL "$(cat schedules/check.run/pid)"',
          10,
        );
        expect(await sandbox.lookAtScript("check.run")).toBe("running");
        writeFileSync(join(root, "project", "result"), "");
        await vi.waitFor(async () => expect(await sandbox.lookAtScript("check.run")).toBe("gone"));
        expect(sandbox.dirty).toBe(true);
        vi.setSystemTime(sandbox.restsAt);
        const after = await restart();
        expect(await after.lookAtScript("check.run")).toBe("gone");
        expect(after.restsAt).toBeLessThanOrEqual(Date.now());
        await after.startScript("check.retry", "printf done", 10);
        await vi.waitFor(async () =>
          expect(await after.lookAtScript("check.retry")).toEqual({
            exitCode: 0,
            output: "done",
            errors: "",
          }),
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("puts a scripts-only replacement back to sleep after the old machine's idle shutdown", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    vi.setSystemTime(sandbox.restsAt);
    const destroying = Promise.withResolvers<void>();
    const destroyed = Promise.withResolvers<void>();
    state.whileStopping = async () => {
      destroying.resolve();
      await destroyed.promise;
    };
    const idle = sandbox.rest();
    await destroying.promise;
    const script = sandbox.startScript("new", "true", 10);
    destroyed.resolve();
    await Promise.all([idle, script]);
    expect(state.starts).toHaveLength(2);
    await sandbox.restAfterScripts();
    expect(sandbox.running).toBe(false);
  });

  it.each(["stop", "rest", "checkpoint"] as const)(
    "%s only shares an in-flight backup that includes its edits",
    async (save) => {
      for (const isRoutine of [false, true]) {
        for (const changed of [true, false]) {
          const machine = setUp();
          const { sandbox, state, r2 } = machine;
          await sandbox.ready();
          state.files = "one";
          const { backup, release } = await uploading(machine, isRoutine);
          if (changed) {
            state.files = "two";
            sandbox.noteWork();
          }
          vi.setSystemTime(sandbox.restsAt);
          const second = sandbox[save]();
          release.resolve();
          await Promise.all([backup, second]);
          const expected = changed ? "two" : "one";
          expect(r2.get(state.record?.r2Key ?? ""), JSON.stringify({ isRoutine, changed })).toBe(
            expected,
          );
          expect(r2.size).toBe(changed || isRoutine ? 2 : 1);
          expect(sandbox.dirty).toBe(false);
          if (save !== "checkpoint") {
            expect(sandbox.running).toBe(false);
            await sandbox.ready();
            expect(state.files).toBe(expected);
            expect(state.notices).toEqual([]);
          }
        }
      }
    },
  );

  it("hands over only after a successful R2 save and never restarts the old machine", async () => {
    const { sandbox, state, r2, restart } = setUp();
    await sandbox.ready();
    state.takesSnapshots = false;
    state.files = "uncommitted";
    state.whileUploading = () => {
      throw new Error("R2 unavailable");
    };
    await expect(sandbox.retireForHandoff()).rejects.toThrow("R2 unavailable");
    expect(sandbox.running).toBe(true);
    state.whileUploading = () => {};
    await sandbox.retireForHandoff();
    expect(sandbox.running).toBe(false);
    expect(archives(r2)).toContain("uncommitted");
    await expect(sandbox.ready()).rejects.toThrow("stopped");
    state.image = "different-provider";
    const next = await restart();
    await next.ready();
    expect(state.files).toBe("uncommitted");
  });

  it("keeps the container when a deploy interrupts saving it on stop-sandbox", async () => {
    const { sandbox, state, r2 } = setUp();
    await sandbox.ready();
    state.files = "not saved anywhere yet";
    state.whileUploading = () => {
      throw new Error("Durable Object reset because its code was updated.");
    };
    await expect(sandbox.stop()).rejects.toThrow("code was updated");
    expect(sandbox.running).toBe(true);
    state.whileUploading = () => {};
    await sandbox.stop();
    expect(sandbox.running).toBe(false);
    expect(archives(r2)).toContain("not saved anywhere yet");
  });

  it("takes a fresh backup on stop even if the older upload failed", async () => {
    const machine = setUp();
    const { sandbox, state, restart } = machine;
    await sandbox.ready();
    state.files = "one";
    const { backup, release } = await uploading(machine);
    state.files = "two";
    sandbox.noteWork();
    const stop = sandbox.stop();
    release.reject(new Error("upload failed"));
    await expect(backup).rejects.toThrow("upload failed");
    await stop;
    await (await restart()).ready();
    expect(state.files).toBe("two");
  });

  it.each([true, false])(
    "remembers a write during upload across object restarts (last save fails: %s)",
    async (fails) => {
      const machine = setUp();
      const { sandbox, state, restart } = machine;
      await sandbox.ready();
      state.files = "one";
      const { backup, release } = await uploading(machine);
      state.files = "two";
      sandbox.noteWork();
      release.resolve();
      await backup;
      const reopened = await restart();
      expect(reopened.dirty).toBe(true);
      state.packFails = fails;
      const warning = await reopened.stop({ force: true });
      expect(warning).toBe(
        fails ? "Workspace not saved: Could not pack /workspace: it broke" : undefined,
      );
      expect(state.unsaved).toBe(fails);
      await (await restart()).ready();
      expect(state.files).toBe(fails ? "one" : "two");
      expect(state.notices.some((notice) => notice.includes("later changes are gone"))).toBe(fails);
    },
  );

  it("keeps the warning if the workspace changes during a forced stop's last upload", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.files = "before";
    state.whileUploading = () => {
      state.files = "after";
      sandbox.noteWork();
    };
    await sandbox.stop();
    await sandbox.ready();
    expect(state.notices).toEqual([expect.stringContaining("later changes are gone")]);
  });

  it("keeps the machine if a new script starts while the previous one's files upload", async () => {
    const { sandbox, state } = setUp();
    await sandbox.startScript("first", "true", 10);
    await sandbox.killScript("first");
    state.whileUploading = () => sandbox.startScript("next", "true", 10);
    await sandbox.restAfterScripts();
    expect(sandbox.running).toBe(true);
    state.whileUploading = () => {};
    await sandbox.restAfterScripts();
    expect(sandbox.running).toBe(false);
  });

  it("keeps the machine when an incoming tool is still getting ready during an idle save", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    vi.setSystemTime(sandbox.restsAt);
    const upload = Promise.withResolvers<void>();
    const tool = Promise.withResolvers<void>();
    const loading = Promise.withResolvers<void>();
    state.whileUploading = () => {
      upload.resolve();
      return loading.promise;
    };
    const alarm = sandbox.rest();
    await upload.promise;
    state.whileLoading = async () => {
      loading.resolve();
      await tool.promise;
    };
    const incoming = sandbox.ready();
    const next = await alarm;
    tool.resolve();
    await incoming;
    expect(next).toBe(sandbox.restsAt);
    expect(sandbox.running).toBe(true);
  });

  it("still counts changes made during a backup as unsaved", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.whileUploading = () => {
      state.whileUploading = () => {};
      void sandbox.killScript("one");
    };
    await sandbox.saveWorkspace();
    expect(sandbox.dirty).toBe(true);
    await sandbox.saveWorkspace();
    expect(sandbox.dirty).toBe(false);
  });

  it("tells the agent when a machine ended with unsaved work, and only then", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.files = "one";
    await sandbox.stop();
    await sandbox.ready();
    expect(state.notices).toEqual([]);

    state.running = false;
    await sandbox.ready();
    expect(state.files).toBe("one");
    expect(state.notices).toEqual([expect.stringContaining("was replaced")]);
  });
});

/** Each entry of a folder: its kind, mode, owner, mtime in seconds as an archive keeps it, links and contents. */
const TREE = String.raw`
import hashlib, json, os, stat, sys
root = sys.argv[1]
seen = {}
out = {}
for top, dirs, files in os.walk(root):
    for name in sorted(dirs + files):
        path = os.path.join(top, name)
        info = os.lstat(path)
        entry = [stat.filemode(info.st_mode), info.st_uid, info.st_gid]
        if not stat.S_ISLNK(info.st_mode):
            entry.append(int(info.st_mtime))
        if stat.S_ISLNK(info.st_mode):
            entry.append(os.readlink(path))
        elif stat.S_ISREG(info.st_mode):
            with open(path, "rb") as f:
                entry.append(hashlib.sha256(f.read()).hexdigest())
            if info.st_nlink > 1:
                entry.append(seen.setdefault(info.st_ino, os.path.relpath(path, root)))
        out[os.path.relpath(path, root)] = entry
out["."] = [stat.filemode(os.lstat(root).st_mode), int(os.lstat(root).st_mtime)]
print(json.dumps(out, sort_keys=True))
`;

/** Each path and what TREE says of it. */
function tree(folder: string): Map<string, Array<string | number>> {
  const parsed: unknown = JSON.parse(
    execFileSync("python3", ["-c", TREE, folder], { encoding: "utf8" }),
  );
  if (!isJsonObject(parsed)) {
    throw new Error("TREE printed no object");
  }
  return new Map(
    Object.entries(parsed).map(([path, entry]) => [
      path,
      Array.isArray(entry)
        ? entry.flatMap((part) =>
            typeof part === "string" || typeof part === "number" ? [part] : [],
          )
        : [],
    ]),
  );
}

const hasTools = (() => {
  try {
    execFileSync("sh", ["-c", "command -v python3 && command -v zstd && command -v tar"]);
    return process.platform === "linux";
  } catch {
    return false;
  }
})();

describe.runIf(hasTools)("exact restores", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "restore-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const sh = (script: string) =>
    execFileSync("bash", ["-ec", script], { cwd: join(root, "workspace"), encoding: "utf8" });

  async function machine() {
    const made = setUp();
    made.state.realRoot = root;
    await made.sandbox.ready();
    return made;
  }

  const WORK = String.raw`
git init -q -b main repo && cd repo && git config user.email a@b && git config user.name a
head -c 300000 /dev/urandom > evidence.jpg && echo small > notes.md
git add . && git commit -qm one && git gc -q && cd ..
head -c 200000 /dev/urandom > big && cp big copy-of-big && head -c 70000 /dev/zero > zeros
head -c $((20 * 1024 * 1024 + 5)) /dev/urandom > huge
head -c 100000 /dev/urandom > 'with space é' && head -c 100000 /dev/urandom > $'new\nline'
head -c 100000 /dev/urandom > 'back\slash' && head -c 100000 /dev/urandom > linked && ln linked linked-too
mkdir -p empty deep/er && echo tiny > deep/er/tiny && ln -s ../big deep/link && ln -s gone dangling
chmod 755 big && chmod 600 zeros && chmod 2775 deep && chmod 4755 deep/er/tiny
touch -d '2020-02-02 02:02:02.123456789' huge deep/er && touch -h -d '2019-01-01' deep/link
touch -d '2021-03-04' deep
`;

  it("gives back every file, link, mode and time of the latest backup and of the one before", async () => {
    const { sandbox, state, r2 } = await machine();
    sh(WORK);
    const first = tree(join(root, "workspace"));
    await sandbox.saveWorkspace();
    const earlier = state.record;
    expect(earlier?.files).toBeDefined();
    const packs = () => [...r2.keys()].filter((key) => key.includes("/pieces/"));
    const firstPacks = packs();
    expect(firstPacks.length).toBeGreaterThan(0);
    const listed: unknown = await new Response(
      new Blob([binary(r2.get(earlier?.files ?? "") ?? "")])
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).json();
    const zeros =
      isJsonObject(listed) && Array.isArray(listed["files"])
        ? listed["files"].find((file) => Array.isArray(file) && file[0] === "./zeros")
        : undefined;
    // Deflated, as zeros shrink; the random bytes of the others don't.
    expect(Array.isArray(zeros) && zeros.length === 11 && zeros[10] === 1).toBe(true);
    expect(Array.isArray(zeros) && Number(zeros[9]) < 1000).toBe(true);

    const sizeOf = (keys: Array<string>) =>
      keys.reduce((sum, key) => sum + (r2.get(key)?.length ?? 0), 0);
    sh(String.raw`
head -c 150000 /dev/urandom > big && rm copy-of-big deep/er/tiny && mv zeros renamed-zeros
chmod 700 huge && head -c 90000 /dev/urandom > repo/new.bin && cd repo && git add . && git commit -qm two
touch -d '2020-02-02 02:02:02' ../huge
`);
    const second = tree(join(root, "workspace"));
    await sandbox.saveWorkspace();
    expect(state.record?.previous?.r2Key).toBe(earlier?.r2Key);
    const sent = packs().filter((key) => !firstPacks.includes(key));
    // Only what changed went again: the new big file, the new one in the repository and its objects.
    expect(sizeOf(sent)).toBeGreaterThan(240_000);
    expect(sizeOf(sent)).toBeLessThan(1_000_000);

    await sandbox.stop();
    expect(state.record?.previous?.r2Key).toBe(earlier?.r2Key);
    await sandbox.ready();
    expect(tree(join(root, "workspace"))).toEqual(second);
    expect(sh("git -C repo log --format=%s")).toBe("two\none\n");
    expect(sh("cd repo && git fsck --strict 2>&1 && git status --porcelain")).toBe("");

    // As the machine is gone, its next start restores, without the backup a stop takes.
    state.running = false;
    await sandbox.usePreviousBackup();
    await sandbox.ready();
    expect(tree(join(root, "workspace"))).toEqual(first);
  });

  it("reads only the files that changed after a restore, and deletes what no backup needs", async () => {
    const { sandbox, state, r2 } = await machine();
    sh(WORK);
    await sandbox.saveWorkspace();
    await sandbox.stop();
    await sandbox.ready();
    const before = new Set(r2.keys());
    sh("echo changed > notes");
    await sandbox.saveWorkspace();
    const added = [...r2.keys()].filter((key) => !before.has(key));
    expect(added.filter((key) => key.includes("/pieces/"))).toEqual([]);
    expect(added).toHaveLength(2);

    sh("rm huge big copy-of-big");
    await sandbox.saveWorkspace();
    sh("echo again > notes");
    await sandbox.saveWorkspace();
    const packsOf = async (key: string | undefined) => {
      const list: unknown = await new Response(
        new Blob([binary(r2.get(key ?? "") ?? "")])
          .stream()
          .pipeThrough(new DecompressionStream("gzip")),
      ).json();
      const packs = isJsonObject(list) ? list["packs"] : undefined;
      return Object.keys(isJsonObject(packs) ? packs : {}).map(
        (pack) => `${FOLDER}/pieces/${pack}`,
      );
    };
    const needed = new Set([
      state.record?.r2Key,
      state.record?.files,
      state.record?.previous?.r2Key,
      state.record?.previous?.files,
      ...(await packsOf(state.record?.files)),
      ...(await packsOf(state.record?.previous?.files)),
    ]);
    expect([...r2.keys()].filter((key) => !needed.has(key))).toEqual([]);
  });

  it("deletes every backup with its larger files, and starts empty afterwards", async () => {
    const { sandbox, state, r2 } = await machine();
    sh(WORK);
    await sandbox.saveWorkspace();
    sh("head -c 150000 /dev/urandom > big");
    await sandbox.stop();
    r2.set(`${FOLDER}/pieces/stray`, "left by a backup cut off");
    r2.set(`${FOLDER}/workspace.tar.zst`, "from before backups had names");
    expect([...r2.keys()].filter((key) => key.includes("/pieces/")).length).toBeGreaterThan(2);
    expect(await sandbox.deleteBackups()).toBe(true);
    expect([...r2.keys()]).toEqual([]);
    expect([state.record, state.loose]).toEqual([undefined, []]);

    await sandbox.ready();
    expect(sh("ls -A")).toBe("");
    sh("echo new > notes");
    await sandbox.stop();
    await sandbox.ready();
    expect(sh("cat notes")).toBe("new\n");
  });

  it("finishes a backup a reset object cut off, keeping the last one whole", async () => {
    const { sandbox, state, r2, uploads, restart } = await machine();
    sh(WORK);
    await sandbox.saveWorkspace();
    const kept = state.record;
    sh("head -c $((40 * 1024 * 1024)) /dev/urandom > more && echo later > repo/notes.md");
    const cutOff = Promise.withResolvers<void>();
    // A part that never finishes, as when the object is reset meanwhile.
    state.whileUploadingPart = () => {
      cutOff.resolve();
      return new Promise<void>(() => {});
    };
    void sandbox.saveWorkspace();
    await cutOff.promise;
    state.whileUploadingPart = () => {};
    expect(state.record).toEqual(kept);
    expect(state.loose).toEqual([expect.objectContaining({ uploadId: expect.any(String) })]);
    expect(uploads.size).toBe(1);

    const next = await restart();
    await next.stop();
    expect(uploads.size).toBe(0);
    expect(state.loose).toEqual([]);
    expect(state.record?.previous?.r2Key).toBe(kept?.r2Key);
    await next.ready();
    expect(sh("cat repo/notes.md; test -s more && echo there")).toBe("later\nthere\n");
    const packs = [...r2.keys()].filter((key) => key.includes("/pieces/"));
    expect(packs.every((key) => r2.get(key) !== undefined)).toBe(true);
  });
});

describe("the sandbox's environment", () => {
  it("runs a script only once the machine trusts the certificate its connections are answered with", async () => {
    const { sandbox, state } = setUp();
    await sandbox.run("curl https://example.com", {});
    expect(state.commands.at(-1)).toMatch(
      /^while \[ ! -e \/run\/sandbox-ready \]; do sleep [\d.]+; done\ncurl https:\/\/example\.com$/,
    );
  });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is loaded with each machine, and again only when the secrets changed", async () => {
    const { sandbox, state } = setUp();
    state.secrets = "";
    await sandbox.ready();
    await sandbox.ready();
    expect(state.environments).toHaveLength(1);
    state.secrets = "one";
    await sandbox.ready();
    await sandbox.ready();
    expect(state.environments).toHaveLength(2);
    state.running = false;
    await sandbox.ready();
    expect(state.environments).toHaveLength(3);
    expect(state.notices.join()).not.toContain("secrets");
  });

  it("is loaded into a machine from before the object restarted", async () => {
    const { sandbox, state } = setUp();
    state.running = true;
    await sandbox.prepare();
    expect(state.environments).toHaveLength(1);
  });

  it("is asked for again until it loads, and the agent told, also when the last secret was deleted", async () => {
    const { sandbox, state } = setUp();
    state.secrets = "one";
    await sandbox.ready();
    for (const version of ["two", ""]) {
      state.environmentFails = false;
      state.secrets = "one";
      await sandbox.ready();
      state.environmentFails = true;
      state.notices.length = 0;
      state.secrets = version;
      const before = state.environments.length;
      await sandbox.ready();
      await sandbox.ready();
      expect(state.environments).toHaveLength(before + 2);
      expect(state.notices[0]).toContain("it broke");
      state.environmentFails = false;
      await sandbox.ready();
      await sandbox.ready();
      expect(state.environments).toHaveLength(before + 3);
    }
  });

  it("is as it is now for scripts, terminals, Pi and the desktop, without a model turn in between", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    const launches = [
      () => sandbox.startScript("one", "true", 10),
      () => sandbox.openDaemon("0".repeat(32)),
      () => sandbox.startDesktop(),
    ];
    for (const [index, launch] of launches.entries()) {
      const before = state.environments.length;
      state.secrets = `rotated ${index}`;
      await launch();
      expect(state.environments).toHaveLength(before + 1);
      expect(state.commands.at(-1)).not.toContain(LOADS);
      await launch();
      expect(state.environments).toHaveLength(before + 1);
    }
  });

  it("is loaded again when Control can't say whether it changed", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    state.versionFails = true;
    await sandbox.ready();
    await sandbox.ready();
    expect(state.environments).toHaveLength(3);
  });

  it("loses a project's secrets when its code is not there, until a machine has it", async () => {
    const { sandbox, state } = setUp();
    state.project = PROJECT;
    state.cloneProblem = "cloning me/shop failed";
    await sandbox.ready();
    expect(state.checkedOut).toEqual([true, false]);
    state.secrets = "only everyone's";
    await sandbox.ready();
    expect(state.environments).toHaveLength(2);

    expect(state.notices).toEqual([
      "Project preparation: cloning me/shop failed. See /run/project/log.",
    ]);

    state.running = false;
    state.cloneProblem = "";
    await sandbox.ready();
    await sandbox.ready();
    expect(state.checkedOut).toEqual([true, false, true, true]);
  });

  it("does not keep the project from starting when loading it breaks off", async () => {
    const { sandbox, state } = setUp();
    state.project = PROJECT;
    const count = (part: string) =>
      state.commands.filter((command) => command.includes(part)).length;
    const starts = () => count("git clone");
    const waits = () => count("|| cat /run/project/result");
    // The second time, this object has already had a machine that was ready.
    for (const machine of [1, 2]) {
      state.environmentThrows = true;
      await expect(sandbox.ready()).rejects.toThrow("the machine is gone");
      expect([state.running, starts(), waits()]).toEqual([true, machine - 1, machine - 1]);
      state.environmentThrows = false;
      await sandbox.ready();
      await sandbox.ready();
      expect([starts(), waits()]).toEqual([machine, machine]);
      state.running = false;
    }
  });

  it("shares checkout and setup waits across telemetry and parallel first tools on each machine", async () => {
    const { sandbox, state } = setUp();
    state.project = PROJECT;
    for (const times of [1, 2]) {
      await Promise.all(Array.from({ length: 4 }, () => sandbox.ready()));
      expect(state.commands.filter((c) => c.endsWith("cat /run/project/cloned"))).toHaveLength(
        times,
      );
      expect(state.commands.filter((c) => c.endsWith("cat /run/project/result"))).toHaveLength(
        times,
      );
      expect(state.checkedOut).toHaveLength(2 * times);
      state.running = false;
    }
  });

  it("is loaded once for tools that start side by side", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    const before = state.environments.length;
    state.secrets = "one";
    await Promise.all([sandbox.ready(), sandbox.ready(), sandbox.ready()]);
    expect(state.environments).toHaveLength(before + 1);
  });

  it("is not loaded, nor a machine started, for an agent whose owner is unknown", async () => {
    const { sandbox, state } = setUp({
      loadOwner: async () => {
        throw new Error("not set up");
      },
    });
    await expect(sandbox.ready()).rejects.toThrow("not set up");
    await expect(sandbox.openDaemon("0".repeat(32))).rejects.toThrow("not set up");
    expect([state.running, state.environments.length]).toEqual([false, 0]);
  });

  it("reaches bash and what it starts, which can set their own value", async () => {
    const { sandbox, state } = setUp();
    await sandbox.ready();
    const folder = mkdtempSync(join(tmpdir(), "environment-"));
    const curl = join(folder, "curl");
    writeFileSync(
      curl,
      `#!/bin/sh\n[ ! -e ${folder}/down ] || exit 22\nwhile [ "$1" != -o ]; do shift; done\necho "export KEY='real'" > "$2"\n`,
    );
    chmodSync(curl, 0o755);
    const load = state.environments[0]?.replaceAll("/run/", `${folder}/`) ?? "";
    const PATH = `${folder}:${process.env["PATH"]}`;
    execFileSync("sh", ["-c", load], { env: { PATH } });
    const run = (command: string) =>
      execFileSync("bash", ["-uc", command], {
        encoding: "utf8",
        // Bash takes a socket, which Node's pipes are, for a remote login and then ignores BASH_ENV.
        stdio: ["ignore", "pipe", "inherit"],
        env: { PATH, BASH_ENV: `${folder}/agent-environment` },
      }).trim();
    expect(run("echo $KEY")).toBe("real");
    expect(run("sh -c 'echo $KEY'; KEY=mine bash -c 'echo $KEY'")).toBe("real\nmine");
    expect(readFileSync(`${folder}/agent-environment`, "utf8")).not.toContain("real");
    const lost = (why: string) => {
      const file = join(folder, why);
      writeFileSync(file, `#!/bin/sh\nexit 1\n`, { mode: 0o755 });
      expect(() => execFileSync("sh", ["-c", load], { env: { PATH } })).toThrow();
      rmSync(file);
      expect(run('echo "[${KEY:-}]"')).toBe("[]");
      execFileSync("sh", ["-c", load], { env: { PATH } });
      expect(run("echo $KEY")).toBe("real");
    };
    lost("down");
    lost("mv");
    rmSync(folder, { recursive: true });
  });
});

const KEPT: ProjectSnapshot = {
  repo: "me/shop",
  branch: "main",
  image: "image",
  commit: "abc",
  snapshotId: "earlier",
  begunAt: 1,
  savedAt: 2,
};
const released = (state: { commands: Array<string> }) =>
  state.commands.some((command) => command.includes("echo held"));
const hasGoneOn = async (state: { commands: Array<string> }) => {
  await vi.waitFor(() => expect(released(state)).toBe(true));
  await scheduler.wait(20);
};

function setUpProject(reuses = true, withProfile = false) {
  const { sandbox, state, r2 } = setUp({ reuses, withProfile });
  Object.assign(state, { project: PROJECT, takesSnapshots: true });
  return { sandbox, state, r2 };
}

describe("starting from an earlier setup", () => {
  beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("keeps the machine right after its setup, and starts the next agent from it", async () => {
    const { sandbox, state } = setUpProject();
    state.setUp = "abc\n";
    await sandbox.prepare();
    await hasGoneOn(state);
    expect(state.kept).toMatchObject({ commit: "abc", snapshotId: "snapshot", image: "image" });

    const next = setUpProject();
    next.state.kept = KEPT;
    await next.sandbox.prepare();
    expect(next.state.starts).toEqual(["earlier"]);
    next.state.setUp = "def\n";
    await vi.waitFor(() => expect(released(next.state)).toBe(true));
  });

  it("counts the age of a machine from its first setup", async () => {
    const { sandbox, state } = setUpProject();
    Object.assign(state, { kept: KEPT, setUp: "def\n" });
    await sandbox.prepare();
    await vi.waitFor(() => expect(state.kept).toMatchObject({ commit: "def", begunAt: 1 }));
  });

  it("keeps nothing when no setup ran", async () => {
    const { sandbox, state } = setUpProject();
    await sandbox.prepare();
    await hasGoneOn(state);
    expect(state.kept).toBeUndefined();
  });

  it("keeps nothing when someone was on the machine before or while it was copied", async () => {
    const early = setUpProject();
    early.state.setUp = "abc\n";
    early.state.whileSettingUp = async () => void (await early.sandbox.openDaemon("token"));
    await early.sandbox.prepare();
    await hasGoneOn(early.state);
    expect(early.state.kept).toBeUndefined();

    const { sandbox, state } = setUpProject();
    state.setUp = "abc\n";
    state.whileSnapshotting = async () => void (await sandbox.openDaemon("token"));
    await sandbox.prepare();
    await hasGoneOn(state);
    expect(state.kept).toBeUndefined();
  });

  it("keeps nothing when a tool asked for the machine before it was up", async () => {
    const { sandbox, state } = setUpProject();
    state.setUp = "abc\n";
    const { promise: isStarting, resolve: starting } = Promise.withResolvers<void>();
    const { promise: stalled, resolve: goOn } = Promise.withResolvers<void>();
    state.whileStarting = async () => {
      starting();
      await stalled;
    };
    // Waits for the machine without waiting for its setup, as a tool that saves a private file once did.
    void sandbox
      .env()
      .writeFile("/root/private", "private", BACKGROUND_CONTEXT)
      .catch(() => {});
    await isStarting;
    const preparing = sandbox.prepare();
    goOn();
    await preparing;
    await hasGoneOn(state);
    expect(state.commands.some((command) => command.includes("pi-env serve"))).toBe(true);
    expect(state.kept).toBeUndefined();
  });

  it("keeps nothing when setups were forgotten while it ran, such as for a new secret", async () => {
    const { sandbox, state } = setUpProject();
    state.setUp = "abc\n";
    state.whileStarting = async () => void state.generation++;
    await sandbox.prepare();
    await hasGoneOn(state);
    expect(state.kept).toBeUndefined();
  });

  it("keeps no machine that has the owner's Chrome profile, though it may start from one without", async () => {
    const { sandbox, state } = setUpProject(true, true);
    Object.assign(state, { setUp: "def\n", kept: KEPT });
    await sandbox.prepare();
    await scheduler.wait(20);
    expect(state.starts).toEqual(["earlier"]);
    expect([state.snapshots, released(state)]).toEqual([0, false]);
    expect(state.kept).toBe(KEPT);
  });

  it("keeps nothing when the machine had stopped waiting", async () => {
    const { sandbox, state } = setUpProject();
    Object.assign(state, { setUp: "abc\n", isHeld: false });
    await sandbox.prepare();
    await hasGoneOn(state);
    expect(state.kept).toBeUndefined();
  });

  it("neither keeps nor uses a machine while that is switched off", async () => {
    const { sandbox, state } = setUpProject(false);
    Object.assign(state, { setUp: "abc\n", kept: KEPT });
    await sandbox.prepare();
    expect(state.starts).toEqual(["image"]);
    expect(state.kept).toBe(KEPT);
    expect(released(state)).toBe(false);
  });

  it("starts from the image when the snapshot can't be used, and forgets it", async () => {
    const { sandbox, state } = setUpProject();
    Object.assign(state, { kept: KEPT, settles: false });
    await sandbox.prepare();
    expect(state.starts).toEqual(["earlier", "image"]);
    expect(state.kept).toBeUndefined();
  });

  it("starts from the image when setups were forgotten while one was restored", async () => {
    const { sandbox, state } = setUpProject();
    Object.assign(state, { kept: KEPT, setUp: "abc\n" });
    state.whileRestoring = () => {
      state.generation++;
      state.kept = undefined;
    };
    await sandbox.prepare();
    expect(state.starts).toEqual(["earlier", "image"]);
    await hasGoneOn(state);
    expect(state.kept).toBeUndefined();
  });

  it("gives an agent that has files its own, never a snapshot", async () => {
    const { sandbox, state, r2 } = setUpProject();
    r2.set(FIRST, "work");
    Object.assign(state, { kept: KEPT, record: { image: "old", r2Key: FIRST, savedAt: 1 } });
    await sandbox.ready();
    expect(state.starts).toEqual(["image"]);
    expect(state.files).toBe("work");
    vi.unstubAllGlobals();
  });
});

it("starts the instance type the Worker names, or the live Worker's", () => {
  expect(sandboxInstance("basic")).toBe("basic");
  expect(sandboxInstance(undefined)).toBe("compact");
  expect(sandboxInstance("huge")).toBe("compact");
});

it.runIf(process.platform === "linux" && process.getuid?.() === 0)(
  "has a first process that clears away what lost its parent, and no child that looks like a program",
  async () => {
    const look = `for i in 1 2 3; do (sleep 0.1 &); done; sleep 1; ps -eo ppid=,stat= | awk '$1 == 1 { n++ } END { print n }'`;
    const machine = spawn(
      "unshare",
      [
        "--kill-child",
        "-pf",
        "--mount-proc",
        "sh",
        "-c",
        `bash -c "$1" & ${WAIT_FOREVER}`,
        "sh",
        look,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      const [printed] = await once(machine.stdout, "data");
      // The one that looks.
      expect(String(printed)).toBe("1\n");
    } finally {
      machine.kill("SIGKILL");
    }
  },
);

describe("parseNetworkWait", () => {
  it("reads the wait and what the failed attempts met", () => {
    expect(parseNetworkWait("60005\n6:000x12 56:000x3")).toEqual({
      ms: 60_005,
      fails: "6:000x12 56:000x3",
    });
  });
  it("has no failures when every attempt got through", () => {
    expect(parseNetworkWait("21\n")).toEqual({ ms: 21, fails: undefined });
  });
  it("has no wait when the machine wrote none", () => {
    expect(parseNetworkWait("")).toEqual({ ms: undefined, fails: undefined });
  });
});
