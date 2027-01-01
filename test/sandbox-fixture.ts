import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { ChromeProfile } from "../src/chrome-profile";
import { CloudflareMachine } from "../src/cloudflare-machine";
import type { SandboxInstance } from "../src/cloudflare-machine";
import type { SandboxSleep } from "../src/cost-settings";
import { isJsonObject } from "../src/parse";
import type { Project } from "../src/project";
import type { ProjectImage } from "../src/project-image";
import type { KeptProjectImage } from "../src/project-images";
import type { NetworkRoute } from "../src/runner-protocol";
import { Sandbox } from "../src/sandbox";
import type { Loose, SandboxActivity, WorkspaceSnapshotRecord } from "../src/sandbox";
import type { SandboxEvent } from "../src/sandbox-usage";

export const FOLDER = "workspaces/ada/agent";
/** Where backups were kept before each had a name of its own, as agents that have not backed up since have them. */
export const FIRST = `${FOLDER}/workspace.tar.zst`;
export const NAMED = new RegExp(`^${FOLDER}/backups/[a-z0-9]+-[0-9a-f]{8}\\.tar\\.zst$`);

/** What the archives kept hold, in alphabetical order. */
export function archives(r2: Map<string, string>): Array<string> {
  return [...r2].flatMap(([key, text]) => (key.endsWith(".tar.zst") ? [text] : [])).toSorted();
}
export const LOADS = "-o /run/agent-secrets.new";
export const PROJECT: Project = {
  repo: "me/shop",
  branch: "main",
  author: { name: "Me", login: "me", email: "me@example.com" },
  skills: [],
};
export const ROUTINE_MS = 10 * 60_000;

/** Stands in for a platform object with only the parts used here. */
export function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

/** Bytes kept as a string of one character each, as R2's stand-in holds strings. */
function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
}

export function binary(text: string): Uint8Array {
  return Buffer.from(text, "latin1");
}

/** What a backup or restore runs on the machine, which a real folder can stand in for. */
function isBackupCommand(args: Array<string>): boolean {
  const command = args.join(" ");
  if (command.includes("PROJECT_START")) {
    return false;
  }
  return (
    args.includes("python3") ||
    command.includes("/usr/local/bin/workspace-files") ||
    command.includes(" scan /run/") ||
    command.includes("codes=") ||
    command.includes("zstd -dc | tar -x") ||
    command.includes("-cnewer") ||
    command.includes("echo whole") ||
    command.includes("/var/lib/workspace/")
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

/** Runs a command with /workspace, /run and /var/lib in `root`. */
function realExec(
  root: string,
  args: Array<string>,
  options?: { stdin?: ReadableStream; cwd?: string; env?: Record<string, string> },
) {
  const local = (text: string) =>
    text.replaceAll(/(?<![\w.-])\/(?=workspace|run\/|var\/lib\/)/g, `${root}/`);
  const [program = "sh", ...rest] = args;
  const child = spawn(program, rest.map(local), {
    cwd: options?.cwd === undefined ? root : local(options.cwd),
    env: {
      ...process.env,
      ...Object.fromEntries(
        Object.entries(options?.env ?? {}).map(([name, value]) => [name, local(value)]),
      ),
    },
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

/** Takes apart a workspace that a test put together in `root` from an image and a layer. */
export function unmount(root: string): void {
  const mounts = ["workspace", "var/lib/workspace/next", "var/lib/workspace/image"];
  for (const at of mounts.map((mount) => join(root, mount))) {
    if (spawnSync("mountpoint", ["-q", at]).status === 0) {
      execFileSync("umount", [at]);
    }
  }
}

/** A machine whose workspace is one string, and R2, each of which can be told to fail. */
export function setUp({
  withProfile = false,
  route = "off",
  loadOwner = async () => "ada",
  awake = () => {},
  instance = "standard-2",
  size,
  sleep,
}: {
  withProfile?: boolean;
  route?: NetworkRoute;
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
    publishing: (_at: "before" | "after") => {},
    whileListing: (): void | Promise<void> => {},
    whileStopping: async () => {},
    whileLoading: async () => {},
    notices: new Array<string>(),
    warnings: new Array<string>(),
    project: undefined as Project | undefined,
    /** The project image that new agents start from, and whether there are any here. */
    kept: undefined as KeptProjectImage | undefined,
    usesImages: true,
    whileKeeping: async (_image: ProjectImage) => {},
    /** What each machine started from, and whether snapshots work here. */
    starts: new Array<string>(),
    takesSnapshots: false,
    generation: 0,
    /** Whether the machine still waits when it is let go. */
    isHeld: true,
    whileStarting: async () => {},
    whileSettingUp: async () => {},
    /** The commit whose setup just ran. */
    setUp: "",
    opens: true,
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
    projectProblem: "",
    reusedResult: false,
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
    /** What each start's wait for its network says, in turn: as `60005 none`, or nothing. */
    networks: new Array<string>(),
    destroyedFor: new Array<string>(),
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
    if (command.includes("PROJECT_START")) {
      await state.whileStarting();
      return state.reusedResult ? "reused\n" : "";
    }
    if (command.includes("/proc/cpuinfo")) {
      return "cpu AMD EPYC 9684X 96-Core Processor\nlocation fra02\n";
    }
    if (command.includes("codes=")) {
      return state.files || "\0";
    }
    if (command.includes("mksquashfs")) {
      return "image";
    }
    if (command.includes("find /proc/")) {
      await state.whileSnapshotting();
      return "a platform\n";
    }
    if (command.includes("zstd -dc | tar -x -C /")) {
      const packed = (await new Response(stdin).text()).replace("\0", "");
      state.files = state.unpackFails ? packed.slice(0, 2) : packed;
    }
    if (command.includes("&& echo whole")) {
      return state.changedWhilePacked ? "" : "whole\n";
    }
    if (command.includes("-cnewer")) {
      return state.hasChanged ? "./a\nchecked\n" : "checked\n";
    }
    if (command.includes("lowerdir=") && command.includes('"$IMAGE"')) {
      state.whileRestoring();
    }
    if (command.includes("echo held")) {
      return state.isHeld ? "held\n" : "";
    }
    if (command.includes("/run/project/held")) {
      await state.whileSettingUp();
      return state.setUp;
    }
    if (command.endsWith("cat /run/project/result")) {
      return state.projectProblem || state.cloneProblem;
    }
    if (command.endsWith("cat /run/project/cloned")) {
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
    if (command.includes("/run/sandbox-network-ms")) {
      return state.networks.shift() ?? "";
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
        unmount(state.realRoot);
        for (const folder of ["workspace", "run", "var/lib"]) {
          rmSync(join(state.realRoot, folder), { recursive: true, force: true });
          mkdirSync(join(state.realRoot, folder), { recursive: true });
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
      state.destroyedFor.push(reason);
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
        options.cwd !== "/" &&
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
        (!state.opens && command.includes('"$PLATFORM" ]')) ||
        // No Python here: backups keep every file in the archive.
        args.some((arg) => arg.includes(" scan /run/")) ||
        (state.packFails && command.includes("codes=")) ||
        (state.environmentFails && command.includes(LOADS)) ||
        (state.unpackFails && command.includes("tar -x -C /"));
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
    head: async (key: string) => {
      const text = r2.get(key);
      return text === undefined ? null : { size: text.length };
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
      state.publishing("before");
      state.record = record;
      state.publishing("after");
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
      prepared: () => {},
      images: async () => {
        const { generation, kept: image, usesImages } = state;
        return usesImages ? { generation, ...(image && { image }) } : undefined;
      },
      // No packages, so the tools are this machine's own.
      imageTools: async () => new Response(gzipSync("")),
      keepImage: async (image, generation) => {
        await state.whileKeeping(image);
        const isCurrent = generation === state.generation;
        state.kept = isCurrent
          ? { ...image, repo: PROJECT.repo, branch: PROJECT.branch, provider: "cloudflare" }
          : state.kept;
        return isCurrent;
      },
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
    machine: options.machine,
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

export async function uploading({ sandbox, state }: ReturnType<typeof setUp>, isRoutine = false) {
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
export function tree(folder: string): Map<string, Array<string | number>> {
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

export const hasTools = (() => {
  try {
    execFileSync("sh", ["-c", "command -v python3 && command -v zstd && command -v tar"]);
    return process.platform === "linux";
  } catch {
    return false;
  }
})();

/** Whether this machine may put workspaces together from images, as agents' machines do. */
export const canMount =
  hasTools &&
  process.getuid?.() === 0 &&
  spawnSync("sh", [
    "-c",
    'd=$(mktemp -d) && cd "$d" && mkdir a b c d && mksquashfs a e -quiet -no-progress && mount -o loop,ro e a && mount -t overlay overlay -o lowerdir=a,upperdir=b,workdir=c d; code=$?; umount d a; rm -rf "$d"; exit $code',
  ]).status === 0;
