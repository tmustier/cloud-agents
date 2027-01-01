import { uploadArchive } from "./workspace-upload";
import workspaceFiles from "./workspace-files.py?raw";
import {
  MOST_PIECES,
  packsOf,
  parseFound,
  PIECE_BYTES,
  piecesSource,
  piecesStream,
  planPieces,
  readPieceList,
  storePieces,
  writePieceList,
} from "./workspace-pieces";
import type { PieceList } from "./workspace-pieces";
import { runnerReads } from "./runner-reads";
import {
  finishBackup,
  LAYER_MARKS,
  packRest,
  packWorkspace,
  scanWorkspace,
  workspaceChanges,
} from "./workspace-pack";
import type { Packed } from "./workspace-pack";
import { SandboxProfile } from "./chrome-profile";
import type { NetworkRoute } from "./runner-protocol";
import type { ChromeProfile, ProfileAccess } from "./chrome-profile";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { Connection, isConnectionLost, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type {
  ConnectionOptions,
  RemoteExecutionEnvOptions,
  Reply,
  RequestOptions,
  Transport,
  TransportEvents,
} from "@earendil-works/pi-env";
import script from "./changes.py?raw";
import branchesScript from "./branches.py?raw";
import chromeScript from "./sandbox-chrome.mjs?raw";
import typeSecretScript from "./type-secret.mjs?raw";
import takeSecretScript from "./take-secret.mjs?raw";
import openPageScript from "./open-page.mjs?raw";
import type { Taking } from "./keep-secret";
import fieldsScript from "./desktop-fields.mjs?raw";
import { desktopFields } from "../clients/pi-roam/shared/desktop-fields.ts";
import { parseWorkspaceChanges } from "./changes";
import { parseBranchHeads } from "./landing";
import type { WorkspaceChanges } from "./changes";
import { FileChanges } from "./file-changes";
import { frameWriter } from "./frame-writer";
import { CommandHistory, LastingEnv, killCommand } from "./lasting-commands";
import type { CommandRun } from "./lasting-commands";
import type { EgressProps } from "./egress";
import type { DaemonProcess } from "./machine";
import { memoryKey } from "./antigravity/sign-in";
import { formatError } from "./parse";
import {
  AWAIT_CODE,
  AWAIT_HELD,
  AWAIT_PROJECT,
  HOLD_SECONDS,
  PROJECT_ENV,
  projectEnv,
  READ_CHECKOUT,
  RELEASE,
  startProject,
} from "./project";
import type { Project } from "./project";
import fetchFile from "./project-image-files.py?raw";
import {
  FREEZE,
  IMAGE_FILE,
  LAYER,
  MOUNT,
  OPEN_IMAGE,
  PACK_IMAGE,
  parseProjectImage,
  PREPARE_LAYER,
  projectImageKey,
  READ_BASE,
  REBASE,
} from "./project-image";
import type { ProjectImage } from "./project-image";
import type { KeptProjectImage, ProjectImages } from "./project-images";
import type { ScriptEnd } from "./schedule";
import { SandboxTerminal } from "./terminal";
import type { ShellDeadline } from "./terminal";
import { expireShell, openShell } from "./kept-shell";
import { parseHardware, parseUsage, READ_HARDWARE, READ_USAGE } from "./sandbox-usage";
import { longestSleep, USUAL_SLEEP } from "./cost-settings";
import type { SandboxSleep } from "./cost-settings";
import type { SandboxEvent, SandboxStart, StartStage, WakeReason } from "./sandbox-usage";
import { adaptive, allocation, larger, needs, preferredSize, within } from "./sandbox-size";
import type { PreferredSize, SizeChoice, SizeSample } from "./sandbox-size";
import {
  beginWorkspaceRestore,
  completeWorkspaceSave,
  finishWorkspaceRestore,
  INITIAL_SANDBOX_HOST_STATE,
  marksOfWorkspaceSync,
  markWorkspaceDirty,
  transitionSandboxHost,
  workspaceSyncPhaseOf,
} from "./sandbox-state";
import type { SandboxHostState, WorkspaceSyncPhase } from "./sandbox-state";
import { IMAGE, READY, ENVIRONMENT_HOST, CA, ProcessOutputError } from "./sandbox-machine";
import type { MachineNetwork, RangeSource, SandboxMachine } from "./sandbox-machine";
export { CA, ENVIRONMENT_HOST, NETWORK_CHECK_PATH } from "./sandbox-machine";

export const SANDBOX_CWD = "/workspace";

/** The desktop gateway's WebSockets: its picture, and the viewer's mouse, keys and clipboard. */
export type DesktopChannel = "stream" | "control";

export function parseDesktopChannel(value: string | undefined): DesktopChannel | undefined {
  return value === "stream" || value === "control" ? value : undefined;
}

const MINUTE_MS = 60 * 1000;
// agent-default (not a user rule): 2026-12-28 — how often a busy machine is looked at, so it stops soon after the work.
export const BUSY_LOOK_MS = 60 * 1000;
// agent-default (not a user rule): 2026-12-08 — close the daemon connection after this long without tool calls so the DO can hibernate.
const CONNECTION_IDLE_MS = 2 * 60 * 1000;
// agent-default (not a user rule): 2026-12-26 — how often an idle agent proves it still waits for its setup.
const KEEP_ALIVE_MS = 30_000;
// agent-default (not a user rule): 2026-12-31 — a machine short of memory stopped answering reads for an hour.
export const PROBE_MS = 15_000;
// agent-default (not a user rule): 2026-12-31 — how long a forced stop waits to save before it stops the machine anyway.
export const FORCED_SAVE_MS = 3 * MINUTE_MS;

/** What `work` gave, or `undefined` once `ms` have gone by; the work goes on, and its later failure is dropped. */
async function inTime<T>(work: Promise<T>, ms: number): Promise<{ value: T } | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  work.catch(() => {});
  try {
    return await Promise.race([work.then((value) => ({ value })), late]);
  } finally {
    clearTimeout(timer);
  }
}
const PI_ENV = "/usr/local/bin/pi-env";
const AWAIT_READY = `while [ ! -e ${READY} ]; do sleep 0.2; done`;
/** Hosts whose HTTPS the Worker intercepts to inject credentials without exposing tokens inside the sandbox. */
export const CREDENTIAL_HOSTS: ReadonlyArray<string> = ["github.com", "api.github.com"];

/** Where a sandbox finds the knowledge base it loads. */
export type KnowledgeBase = Pick<R2Bucket, "head" | "get">;

/** Bash reads this file when it starts: what the project's scripts installed, then the owner's secrets. */
const ENVIRONMENT = "/run/agent-environment";
const SECRETS = "/run/agent-secrets";
// agent-default (not a user rule): 2027-01-01 — E2B machines were back 7 to 20 seconds after E2B paused them.
const COMEBACK_MS = 60_000;

// A name that does not resolve or a connection reset is worth retrying: Cloudflare's network drops both now and then.
const FETCH_SECRETS = `curl -fsS --retry 3 --retry-all-errors --cacert ${CA} https://${ENVIRONMENT_HOST}/`;
/**
 * Once for a command and all it starts, so that `NAME=other command` holds. /run is in memory, so the secrets are in no
 * snapshot or backup. When loading fails none are left, as an old one may have been changed or deleted.
 */
/**
 * `pkill -f x` finds the shell it runs in too, as that one's command line has the x, and with -A it leaves out the
 * shells above it. Only procps has -A.
 */
export const SPARE_OWN_SHELL = `pkill() { command pkill -A "$@"; }
pgrep() { command pgrep -A "$@"; }`;

const LOAD_ENVIRONMENT = `
umask 077
if cat > ${ENVIRONMENT} <<'EOF' && ${FETCH_SECRETS} -o ${SECRETS}.new && mv ${SECRETS}.new ${SECRETS}
[ ! -f ${PROJECT_ENV} ] || . ${PROJECT_ENV}
[ -n "\${AGENT_SECRETS:-}" ] || [ ! -f ${SECRETS} ] || { export AGENT_SECRETS=1; . ${SECRETS}; }
${SPARE_OWN_SHELL}
EOF
then
  exit 0
else
  code=$?
  rm -f ${SECRETS} ${SECRETS}.new
  exit $code
fi`;
/** A terminal asks for them itself, as Pi opens new ones without the agent's object. */
const TERMINAL_SECRETS = `if AGENT_SECRETS=$(${FETCH_SECRETS}); then eval "$AGENT_SECRETS"; else echo "Your secrets could not be loaded, so this terminal has none." >&2; fi
export AGENT_SECRETS=1`;

/** The knowledge base snapshot a sandbox mounts on first use: a squashfs image of the store with its search index. */
export { KB_OBJECT, KB_TARBALL };

export type EgressBinding = (init: { props: EgressProps }) => ReturnType<MachineNetwork["egress"]>;

export type WorkspaceSnapshotRecord = {
  image: string;
  containerSnapshotId?: string;
  r2Key?: string;
  savedAt: number;
  /** The backup before this one, keeping the last whole one through consecutive changes during packing. */
  previous?: Backup;
  /** Files changed while this one was packed, so some of them may be half written in it. */
  changedWhilePacked?: true;
  /** The list of the larger files kept apart from the archive, in packs of their own. */
  files?: string;
  /** The project image that the backup is a layer on; without one it is the whole workspace. */
  base?: ProjectImage;
};

/** What a save's container snapshot came to, for its log. */
type Snapshotted = { snapshotSize?: number; snapshotError?: string; snapshotKept?: true };

type Backup = {
  r2Key: string;
  savedAt: number;
  changedWhilePacked?: true;
  files?: string;
  base?: ProjectImage;
};

const packedOn = (base: ProjectImage | undefined): Packed => ({
  folder: base === undefined ? SANDBOX_CWD : LAYER,
  whole: SANDBOX_CWD,
});

function withoutSnapshot(record: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord {
  const { containerSnapshotId: _, ...rest } = record;
  return rest;
}

/** Why a start that has a backup can't begin from the container snapshot of it; undefined when it can. */
export function whySnapshotUnused(
  saved: WorkspaceSnapshotRecord | undefined,
  start: { canSnapshot: boolean; image: string; moves: boolean; profile: boolean },
): "unsupported" | "none" | "image" | "moves" | "profile" | undefined {
  if (saved?.r2Key === undefined) {
    return undefined;
  }
  if (!start.canSnapshot) {
    return "unsupported";
  }
  if (start.profile) {
    return "profile";
  }
  if (saved.containerSnapshotId === undefined) {
    return "none";
  }
  if (saved.image !== start.image) {
    return "image";
  }
  return start.moves ? "moves" : undefined;
}

function backupOf(record: WorkspaceSnapshotRecord & { r2Key: string }): Backup {
  const { r2Key, savedAt, changedWhilePacked, files, base } = record;
  return {
    r2Key,
    savedAt,
    ...(changedWhilePacked && { changedWhilePacked }),
    ...(files !== undefined && { files }),
    ...(base !== undefined && { base }),
  };
}

/** An object that may be left over from a backup that was cut off, or one that is going. */
export type Loose = { key: string; uploadId?: string };

/** A mark kept in storage, as the container outlives a reset of its object. */
export type Mark = { get(): boolean; set(on: boolean): void };

/** As old as the start of the last backup, to tell what changed since. */
const SAVED = "/run/workspace-saved";
// agent-default (not a user rule): 2026-12-24 — how often files are backed up while an agent works.
const SAVE_EVERY_MS = 10 * 60_000;
// agent-default (not a user rule): 2026-12-24 — tries at restoring a backup before giving up.
const RESTORE_TRIES = 3;
// agent-default (not a user rule): 2026-12-30 — sleep is counted in minutes, so an object that restarts may find the
// last work and use up to this much older than they were.
const ACTIVITY_LAG_MS = 15_000;

const unpack = (folder: string) => `
set -o pipefail
mkdir -p ${folder} && find ${folder}/ -mindepth 1 -delete && zstd -dc | tar -x -C ${folder} -p ${LAYER_MARKS}`;

const RUN_ON_STAGED = 'exec < "$0"; rm -f -- "$0"; exec "$@"';

async function verifyArchive(
  stderr: ReadableStream<Uint8Array>,
  exit: Promise<number>,
): Promise<number> {
  const [errors, code] = await Promise.all([archiveDiagnostics(stderr), exit]);
  const length = /\narchive-bytes:(\d+)\n$/.exec(errors);
  if (code !== 0 || !length) {
    const reason = errors.slice(0, length?.index).trim().split("\n").at(-1);
    throw new Error(
      `Could not pack ${SANDBOX_CWD}: ${reason || (code === 0 ? "missing archive length" : `exit ${code}`)}`,
    );
  }
  return Number(length[1]);
}

function lastLines(stderr: ArrayBuffer): string {
  return new TextDecoder().decode(stderr).trim().split("\n").slice(-3).join("; ");
}

async function archiveDiagnostics(stderr: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let errors = "";
  for await (const chunk of stderr) {
    errors = (errors + decoder.decode(chunk, { stream: true })).slice(-SCRIPT_OUTPUT_BYTES);
  }
  return errors + decoder.decode();
}

/** Where backups were kept before each had a name of its own. */
function backupKeys(folder: string): [string, string] {
  return [`${folder}/workspace.tar.zst`, `${folder}/workspace-2.tar.zst`];
}

/** What the machine's mark of its last backup says it is. */
function backupMark(key: string): string {
  if (key.endsWith("/workspace-2.tar.zst")) {
    return "2";
  }
  return /\/backups\/([\w-]+)\.tar\.zst$/.exec(key)?.[1] ?? "1";
}

/** Has the hashes of the larger files, as they were when last read, so that a backup reads only those that changed. */
const PIECES_CACHE = "/run/workspace-files.json";

function lines(paths: ReadonlyArray<string>): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(paths.map((path) => `${path}\n`).join(""));
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

// agent-default (not a user rule): 2026-12-21 — longest to look for changes in the workspace.
// agent-default (not a user rule): 2026-12-22 — how many files a message can be completed from.
const MAX_LISTED = 5000;
const CHANGES_TIMEOUT_S = 15;

const SHELL_PATH = "/run/terminal-shell";

// agent-default (not a user rule): 2026-12-23 — how much of a script's output its agent is sent.
const SCRIPT_OUTPUT_BYTES = 16_000;

const scriptFolder = (id: string) => `/run/schedules/${id}`;

// Linux can keep the session leader as a zombie after it exits, or its children can outlive it.
const scriptRunning = (folder: string) =>
  `[ -s "${folder}/pid" ] && [ ! -e "${folder}/exit" ] && ps -o stat= -s "$(cat "${folder}/pid")" | grep -q '^[^Z]'`;

// agent-default (not a user rule): 2026-12-31 — publish the tail and check cancellation at least five times a second.
const COMMAND_TICK_SECONDS = 0.2;

const trackCommand = (folder: string, seconds: number) => `
import fcntl, os, select, subprocess, sys, termios, time
from pathlib import Path

folder = Path("${folder}")
lock = (folder / "command").open("w")
fcntl.flock(lock, fcntl.LOCK_EX)
os.set_inheritable(lock.fileno(), True)
if not folder.exists() or (folder / "stop").exists():
    sys.exit(1)
started = time.monotonic()
deadline = started + ${seconds} if ${seconds} > 0 else float("inf")
child = subprocess.Popen(["bash", "-c", os.environ.pop("SCHEDULED_SCRIPT")], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
try:
    print("ready", flush=True)
except BrokenPipeError:
    pass
os.dup2(2, 1)
output = child.stdout.fileno()
remaining = [output]
tail = published = b""
publish = started
while True:
    now = time.monotonic()
    if now >= publish:
        if tail != published:
            (folder / "out.tmp").write_bytes(tail)
            (folder / "out.tmp").replace(folder / "out")
            published = tail
        publish = now + ${COMMAND_TICK_SECONDS}
    stopped = (folder / "stop").exists()
    code = child.poll()
    if code is not None or stopped or now >= deadline:
        break
    if select.select(remaining, [], [], min(deadline, publish) - now)[0]:
        chunk = os.read(output, 65536)
        if not chunk:
            remaining.clear()
        tail = (tail + chunk)[-${SCRIPT_OUTPUT_BYTES}:]

# A server left running can keep the pipe open and writing after bash exits.
queued = int.from_bytes(fcntl.ioctl(output, termios.FIONREAD, bytes(4)), sys.byteorder)
if queued:
    tail = (tail + os.read(output, queued))[-${SCRIPT_OUTPUT_BYTES}:]
(folder / "out.tmp").write_bytes(tail)
(folder / "out.tmp").replace(folder / "out")
status = 124 if code is None else 128 - code if code < 0 else code
(folder / "exit.tmp").write_text(f"{status} {round((now-started)*1000)}\\n")
(folder / "exit.tmp").replace(folder / "exit")
if stopped or code is None:
    os.execlp("pkill", "pkill", "-KILL", "-s", str(os.getpid()))
`;

function inPattern(path: string): string {
  return path.replaceAll("/", String.raw`\/`);
}

/** Writes the shell terminals start. Its prompt leaves out the hostname, which is 64 characters long. */
function writeShell(folder: string, managed: boolean): string {
  const directory = `$\{PWD/#${inPattern(folder)}/${inPattern(SANDBOX_CWD)}}`;
  return [
    "cat > /run/terminal.bashrc <<'EOF'",
    ". /etc/bash.bashrc",
    String.raw`PS1='\[\e[1;34m\]${directory}\[\e[0m\]\$ '`,
    "[ ! -f ~/.bashrc ] || . ~/.bashrc",
    managed ? TERMINAL_SECRETS : "",
    "EOF",
    `printf '#!/bin/sh\\nexec bash --rcfile /run/terminal.bashrc\\n' > ${SHELL_PATH} && chmod +x ${SHELL_PATH}`,
  ].join("\n");
}

const NO_CHROME = { ok: false, said: "This sandbox has no interactive Chrome desktop." };

// agent-default (not a user rule): 2026-12-27 — longest that work with a secret in a page may take.
const IN_CHROME_TIMEOUT_S = 60;

/** A script for the sandbox's node, with what it imports: node takes a program of one file from the command line. */
const forNode = (source: string): string =>
  source.replace(
    '"./sandbox-chrome.mjs"',
    JSON.stringify(`data:text/javascript,${encodeURIComponent(chromeScript)}`),
  );

/**
 * Where a secret is typed: on a page of `site`, as a `wholeCard` into its payment form or into the field with the
 * cursor. With a `ticket` it is typed; without, the sandbox only says whether it could be.
 */
export type TypingRequest = {
  site: string;
  wholeCard: boolean;
  ticket?: string;
  expectedFrameHost?: string;
};

/** What the scripts for a page of Chrome read. */
type InChrome =
  | TypingRequest
  | (TypingRequest & { check: true })
  | (Taking & { ticket: string })
  | { url: string };

/** The port of the gateway that container/desktop/desktop starts. */
const DESKTOP_PORT = 7420;

const KB_OBJECT = "kb-store.sqfs";
const KB = "/opt/kb";
const KB_LOCK = `exec 9>${KB}.lock && flock 9`;
const KB_MOUNT = `{ mountpoint -q ${KB}/store || mount -t squashfs -o loop,ro ${KB}/image.sqfs ${KB}/store; }`;
/** Succeeds when what was published with etag `$1` is in place, mounting the image if this start lost the mount. */
const KB_REUSE = `${KB_LOCK}
[ "$(cat ${KB}/image.etag 2>/dev/null)" = "$1" ] && { [ -e ${KB}/store/REVISION ] || ${KB_MOUNT}; } && rm -f ${KB}/.failed`;
/**
 * Writes the image of etag $1 and size $2 from stdin or staged file $3 and mounts it at /opt/kb/store, where the published index was
 * built, since kb keys it by that path. The index cache holds a link to it, as kb also writes a lock there.
 * A replaced image stays open to whatever still reads it.
 */
const KB_REPLACE = `${KB_LOCK}
set -e
trap 'rm -f ${KB}/next.sqfs' EXIT
mountpoint -q ${KB}/store || rm -rf ${KB}/store
mkdir -p ${KB}/store /opt/kb-index
rm -f ${KB}/.failed ${KB}/image.etag
if [ -n "$3" ]; then mv -f "$3" ${KB}/next.sqfs; else cat > ${KB}/next.sqfs; fi
[ "$(stat -c %s ${KB}/next.sqfs)" = "$2" ] || { echo "image cut short" >&2; exit 1; }
! mountpoint -q ${KB}/store || umount -l ${KB}/store
mv -f ${KB}/next.sqfs ${KB}/image.sqfs
${KB_MOUNT}
ln -sfn store/REVISION ${KB}/REVISION
rm -f /opt/kb-index/index-*
ln -s ${KB}/store/.kb-index/index-*.sqlite /opt/kb-index/
echo "$1" > ${KB}/image.etag`;
/** What jobs published before images, which each machine unpacks and indexes itself, until an image is published. */
const KB_TARBALL = "kb-store.tar.zst";
const KB_UNPACK = `${KB_LOCK}
set -e
rm -rf ${KB}/unpack /opt/kb-index/index-* ${KB}/.failed ${KB}/image.etag
mkdir -p ${KB}/unpack /opt/kb-index
zstd -dc | tar -x -C ${KB}/unpack
! mountpoint -q ${KB}/store || umount -l ${KB}/store
rm -rf ${KB}/store
mv ${KB}/unpack ${KB}/store
ln -sfn store/REVISION ${KB}/REVISION
HIA_INDEX_CACHE=/opt/kb-index python3 -I ${KB}/store/scripts/kb/kb find warm up >/dev/null 2>&1 || true
echo "$1" > ${KB}/image.etag`;

type ConnectionPayload = Parameters<Connection["request"]>[1];

class TrackedConnection extends Connection {
  /** When a request last ended because the connection did. */
  lostAt = 0;
  readonly #onStart: () => void;
  readonly #onFinish: () => void;

  constructor(options: ConnectionOptions, onStart: () => void, onFinish: () => void) {
    super(options);
    this.#onStart = onStart;
    this.#onFinish = onFinish;
  }

  override async request(
    op: string,
    json: ConnectionPayload,
    options?: RequestOptions,
  ): Promise<Reply> {
    this.#onStart();
    try {
      return await super.request(op, json, options);
    } catch (error) {
      if (isConnectionLost(error)) {
        this.lostAt = Date.now();
      }
      throw error;
    } finally {
      this.#onFinish();
    }
  }
}

type ProjectOptions = {
  get: () => Project | undefined;
  /** Hears, for each machine, whether the repository's code is there. */
  checkedOut: (isThere: boolean) => Promise<void>;
  /** Hears what went wrong while preparing the machine, or "". */
  prepared: (problem: string) => void;
  /** What a new agent's workspace starts from, if anything; undefined when agents neither use nor leave images. */
  images: () => Promise<ProjectImages | undefined>;
  /** The packages that PACK_IMAGE reads. */
  imageTools: () => Promise<Response>;
  /** False when setups were forgotten since `generation`. */
  keepImage: (image: ProjectImageSource, generation: number) => Promise<boolean>;
};

type ProjectImageSource = ProjectImage & { begunAt: number; savedAt: number };

function replacedNotice(saved: WorkspaceSnapshotRecord | undefined, hasPrograms: boolean): string {
  const files =
    saved === undefined
      ? `It had no backup, so ${SANDBOX_CWD} starts over.`
      : `${SANDBOX_CWD} is back as it was at ${new Date(saved.savedAt).toISOString()}; later changes are gone.`;
  const rest = hasPrograms
    ? ""
    : `, and anything outside ${SANDBOX_CWD} is gone, such as programs you installed`;
  return `Your sandbox stopped unexpectedly and was replaced. ${files} Commands and servers that were running have ended${rest}. Check what is missing before you go on.`;
}

type NextFolder = { get: () => string | undefined; take: (folder: string) => void };

type HeldMemory = { oomKills?: number; fileRefaults?: number; directScans?: number };

export type SandboxActivity = {
  oomKills?: number;
  startedAt?: number;
  allocatedAt?: number;
  workedAt: number;
  agentWorkedAt?: number;
  seenAt: number;
  shellUntil?: ShellDeadline;
  cpu: { at: number; used: number; oomKills?: number; newKill?: boolean } | undefined;
  instance: string;
};

const isNear = (one: number | undefined, other: number | undefined): boolean =>
  one === other ||
  (one !== undefined && other !== undefined && Math.abs(one - other) < ACTIVITY_LAG_MS);

/** Whether `next` tells a restarted object nothing that `kept` doesn't, but times that moved less than ACTIVITY_LAG_MS. */
function isNearly(kept: SandboxActivity, next: SandboxActivity): boolean {
  return (
    kept.startedAt === next.startedAt &&
    kept.oomKills === next.oomKills &&
    kept.shellUntil === next.shellUntil &&
    kept.instance === next.instance &&
    kept.cpu?.at === next.cpu?.at &&
    kept.cpu?.used === next.cpu?.used &&
    kept.cpu?.oomKills === next.cpu?.oomKills &&
    kept.cpu?.newKill === next.cpu?.newKill &&
    isNear(kept.workedAt, next.workedAt) &&
    isNear(kept.agentWorkedAt, next.agentWorkedAt) &&
    isNear(kept.seenAt, next.seenAt)
  );
}

function startSize(minimum: string, preferred: PreferredSize | undefined): string {
  if (preferred?.chosen !== undefined) {
    return preferredSize(preferred);
  }
  return preferred && adaptive(minimum) ? larger(minimum, preferredSize(preferred)) : minimum;
}

type SizeMemory = {
  preferred: () => Promise<PreferredSize>;
  remember: (sample: SizeSample) => Promise<void>;
};

/** Processes of the browser and the desktop, by the name `ps` gives them, which never count as the agent's work. */
const DESKTOP_PROGRAMS =
  "^(chrome|chrome_crashpad|agent-browser|labwc|waymote|cua-driver|at-spi|dbus-daemon|dconf-service|Xvfb|Xwayland)";
/**
 * Prints `working` while a command or scheduled script runs, otherwise `programs` while something the agent started
 * runs by itself, such as Chrome or a server; then `cpu` and the machine's CPU time so far, in microseconds, less what
 * the browser and the desktop used: Chrome with a page open uses a fifth to a third of a vCPU all by itself.
 */
const READ_LEFT = [
  `for d in /run/commands/*; do [ -e "$d/pid" ] && [ ! -e "$d/exit" ] && ! flock -n "$d/lock" true && { echo working; exit 0; }; done`,
  `for d in /run/schedules/*; do
    if [ -e "$d/command" ]; then ! flock -n "$d/command" true; else ${scriptRunning("$d")}; fi && { echo working; exit 0; }
  done`,
  `ps -eo ppid=,stat=,args= | awk '$1 == 1 && $2 !~ /^Z/ && $0 !~ /sandbox-ready/ { found = 1 } END { if (found) print "programs" }'`,
  `awk '$1 == "oom_kill" || $1 == "workingset_refault_file" || $1 == "pgscan_direct" {print $1, $2}' /sys/fs/cgroup/memory.events /sys/fs/cgroup/memory.stat 2>/dev/null || :`,
  `ps -eo times=,comm= | awk -v used="$(sed -n 's/^usage_usec //p' /sys/fs/cgroup/cpu.stat)" '$2 ~ /${DESKTOP_PROGRAMS}/ { s += $1 } END { if (used != "") printf "cpu %.0f\\n", used - s * 1000000 }'`,
].join("\n");
// agent-default (not a user rule): 2026-12-28 — programs that use a tenth of a vCPU, such as a test run left in the
// background, are work; a server waiting uses far less.
const WORKING_CPU_SHARE = 0.1;
// agent-default (not a user rule): 2026-12-29 — the longest a machine stays up for busy programs alone after the
// agent's last command, so that one spinning by itself does not run all night.
const BUSY_HOLD_MS = 2 * 60 * 60 * 1000;

/**
 * How long a new machine waited for its network, in ms, whether a request got through (unknown from a machine started
 * by code from before it said), and what its failed attempts met meanwhile.
 */
export type NetworkWait = {
  ms: number | undefined;
  network: "got" | "none" | undefined;
  fails: string | undefined;
};

/** What `READ_NETWORK_WAIT` printed: the wait and how it ended, then the failed attempts' curl codes and statuses, if any. */
export function parseNetworkWait(said: string): NetworkWait {
  const [wait = "", fails] = said
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [ms = "", network] = wait.split(" ");
  return {
    ms: Number(ms) || undefined,
    network: network === "got" || network === "none" ? network : undefined,
    fails,
  };
}

/** The CPU time in microseconds that `READ_LEFT` printed, if it did. */
export function cpuOf(left: string): number | undefined {
  return counter(left, "cpu");
}

function counter(left: string, key: string): number | undefined {
  const match = new RegExp(`^${key} ([0-9]+)$`, "m").exec(left);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * Per-agent Linux sandbox spoken to over `pi-env` stdio.
 * Persists `/workspace` via R2 tar+zstd backups, also while the agent works, with optional image-specific snapshots as a fast path.
 */
export class Sandbox {
  readonly #machine: SandboxMachine;
  readonly #profile: SandboxProfile;
  readonly #commandHistory = new CommandHistory();
  readonly #fileChanges = new FileChanges();
  readonly #id: string;
  readonly #agentId: string;
  readonly #usesSettings: () => boolean;
  readonly #loadSettings: () => Promise<{ profile?: ChromeProfile; route: NetworkRoute }>;
  readonly #loadOwner: () => Promise<string>;
  readonly #egress: EgressBinding;
  readonly #kb: KnowledgeBase;
  readonly #files: R2Bucket;
  readonly #loadWorkspace: () => Promise<WorkspaceSnapshotRecord | undefined>;
  readonly #saveWorkspaceRecord: (record: WorkspaceSnapshotRecord | undefined) => Promise<void>;
  readonly #loose: { get(): Array<Loose>; set(loose: Array<Loose>): void };
  readonly #saveChanges: (changes: WorkspaceChanges) => Promise<void>;
  readonly #loadAllowedDomains: () => Promise<ReadonlyArray<string> | undefined>;
  readonly terminal: SandboxTerminal;
  readonly #folder: () => string;
  readonly #nextFolder: NextFolder;
  readonly #unsaved: Mark;
  readonly #restoring: Mark;
  readonly #tellAgent: (text: string, urgent?: "backup") => void;
  readonly #restored: (problem: string | undefined) => Promise<void>;
  readonly #project: ProjectOptions;
  readonly #keepAlive: () => Promise<void>;
  #host: SandboxHostState = INITIAL_SANDBOX_HOST_STATE;
  #loadingKb: Promise<boolean> | undefined;
  readonly #secrets: () => Promise<string>;
  /** Which secrets the running machine has loaded; undefined when that failed or is not known. */
  #loadedSecrets: string | undefined;
  #loading: Promise<void> | undefined;
  /** The answer, asked for ahead, for the next tool that waits for the machine. */
  #nextSecrets: Promise<string | undefined> | undefined;
  /** Whether someone may have written in the workspace since the machine started. */
  #isTouched = false;
  #freezing: Promise<void> | undefined;
  #projectInterrupted = false;
  #projectLaunch: "started" | "reused" | undefined;
  #launching: Promise<void> | undefined;
  #checkout: Promise<void> | undefined;
  #setup: Promise<string> | undefined;
  #routingEnabled = false;
  /** Tools that hold a connection they will use once the project is set up. */
  #waiting = 0;
  /** Stops an agent asked for, whose backup can take longer than the idle time. */
  #stopping = 0;
  /** The machine whose end would come as a surprise. */
  #watched: symbol | undefined;
  #transition: Promise<void> | undefined;
  #saving:
    | { isRoutine: boolean; marks: number; work: Promise<WorkspaceSnapshotRecord | undefined> }
    | undefined;
  #routine: ReturnType<typeof setTimeout> | undefined;
  /** Counts what may have changed files, to notice changes made during a backup. */
  #marks = 0;
  #current: { gen: symbol; connection: TrackedConnection; env: ExecutionEnv } | undefined;
  #active = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #heldBy: string | undefined;
  #heldLoggedAt = 0;
  /** The latest script to start, while nothing else has used this machine. */
  #lastScript: symbol | undefined;
  #workedAt = 0;
  #agentWorkedAt = 0;
  #seenAt = 0;
  #shellUntil: ShellDeadline;
  /** The machine's CPU time, in microseconds, when `rest` last looked. */
  #cpu: SandboxActivity["cpu"];
  #heldMemory: HeldMemory = {};
  readonly #awake: () => Promise<void>;
  readonly #keepActivity: (activity: SandboxActivity) => void;
  #keptActivity: SandboxActivity | undefined;
  readonly #record: (event: SandboxEvent) => void;
  readonly #size: SizeMemory;
  readonly #sleep: () => SandboxSleep;
  /** The size of the machine that runs, or last ran. */
  #running: string;
  #startedAt: number | undefined;
  #allocatedAt: number | undefined;
  #lastAttempt = 0;
  #oomKills = 0;
  /** The run whose agent was told that its commands could use more CPUs. */
  #toldOfCpus: number | undefined;

  constructor(options: {
    machine: SandboxMachine;
    profile: ProfileAccess;
    id: string;
    agentId: string;
    usesSettings: () => boolean;
    loadSettings: () => Promise<{ profile?: ChromeProfile; route: NetworkRoute }>;
    loadOwner: () => Promise<string>;
    egress: EgressBinding;
    kb: KnowledgeBase;
    files: R2Bucket;
    loadWorkspace: () => Promise<WorkspaceSnapshotRecord | undefined>;
    saveWorkspaceRecord: (record: WorkspaceSnapshotRecord | undefined) => Promise<void>;
    /** Notes the objects a backup writes or deletes until it is done with them. */
    loose: { get(): Array<Loose>; set(loose: Array<Loose>): void };
    saveChanges: (changes: WorkspaceChanges) => Promise<void>;
    loadAllowedDomains?: () => Promise<ReadonlyArray<string> | undefined>;
    keepAlive: () => Promise<void>;
    /** Whether `/workspace` may hold work no backup has. */
    unsaved: Mark;
    /** Whether the container is still being given its files, so that `/workspace` must not be backed up. */
    restoring: Mark;
    /** Shows the agent a notice with its next tool result, or wakes it for a backup failure. */
    tellAgent: (text: string, urgent?: "backup") => void;
    /** Hears whether the files could be restored. */
    restored: (problem: string | undefined) => Promise<void>;
    /** The workspace's real path. When it isn't `SANDBOX_CWD`, that is a link to it. */
    folder: () => string;
    /** Where the workspace moves once a fresh container starts; until then that is a link to it. */
    nextFolder: NextFolder;
    project: ProjectOptions;
    /** Tells apart the sets of secrets the agent may have; "" is none. */
    secrets: () => Promise<string>;
    /** Keeps what happened to the machine. */
    record?: (event: SandboxEvent) => void;
    /** Arms the durable idle check before starting a machine. */
    awake: () => Promise<void>;
    activity: { get: () => SandboxActivity | undefined; put: (activity: SandboxActivity) => void };
    /** What this agent or its project needed over the past week. */
    size?: SizeMemory;
    /** When its owner has it stop. */
    sleep?: () => SandboxSleep;
  }) {
    this.#awake = options.awake;
    this.#keepActivity = options.activity.put;
    const activity = options.activity.get();
    this.#seenAt = activity?.seenAt ?? 0;
    this.#lastAttempt = activity?.startedAt ?? 0;
    if (options.machine.running && activity) {
      this.#startedAt = activity.startedAt;
      this.#allocatedAt = activity.allocatedAt;
      this.#oomKills = activity.oomKills ?? 0;
      this.#workedAt = activity.workedAt;
      this.#agentWorkedAt = activity.agentWorkedAt ?? activity.workedAt;
      this.#cpu = activity.cpu;
      this.#shellUntil = activity.shellUntil;
    }
    this.#sleep = options.sleep ?? (() => USUAL_SLEEP);
    this.#record = options.record ?? (() => {});
    this.#size = options.size ?? {
      preferred: async () => ({ own: "compact" }),
      remember: async () => {},
    };
    this.#running =
      options.machine.running && activity ? activity.instance : options.machine.instance;
    this.#project = options.project;
    this.#keepAlive = options.keepAlive;
    this.#secrets = options.secrets;
    this.#folder = options.folder;
    this.#nextFolder = options.nextFolder;
    this.#machine = options.machine;
    this.#host = transitionSandboxHost(INITIAL_SANDBOX_HOST_STATE, {
      kind: "reconcile",
      running: options.machine.running,
    });
    this.#profile = new SandboxProfile(options.machine, options.profile, options.tellAgent);
    this.#kb = options.kb;
    this.#files = options.files;
    this.#id = options.id;
    this.#agentId = options.agentId;
    this.#usesSettings = options.usesSettings;
    this.#loadSettings = options.loadSettings;
    this.#loadOwner = options.loadOwner;
    this.#egress = options.egress;
    this.#loadWorkspace = options.loadWorkspace;
    this.#saveWorkspaceRecord = options.saveWorkspaceRecord;
    this.#loose = options.loose;
    this.#saveChanges = options.saveChanges;
    this.#unsaved = options.unsaved;
    this.#restoring = options.restoring;
    this.#tellAgent = options.tellAgent;
    this.#restored = options.restored;
    this.#loadAllowedDomains = options.loadAllowedDomains ?? (async () => undefined);
    const scope = `cloud-agents:shell:${this.#id}`;
    const connect = (drain?: () => Promise<void>) =>
      new Connection({
        transport: (token, events) => this.#daemon(token, events, drain),
      });
    this.terminal = new SandboxTerminal({
      open: async (size, resume) => {
        await this.#enter("terminal");
        await this.#beginWriting();
        return openShell(connect, scope, resume, {
          ...size,
          cwd: this.#folder(),
          argv: [
            "sh",
            "-c",
            `${AWAIT_READY}; ${AWAIT_CODE}; ${writeShell(this.#folder(), this.managedNetwork)}; exec ${SHELL_PATH}`,
          ],
          env: { ...this.#shellEnv, TERM: "xterm-256color", COLORTERM: "truecolor" },
        });
      },
      kept: {
        remember: (until) => {
          if (this.#shellUntil !== until) {
            this.#shellUntil = until;
            if (until === null) {
              this.noteInteraction();
            } else {
              this.#rememberActivity();
            }
          }
        },
        expire: async () => {
          if (this.running) {
            await expireShell(connect(), scope);
          }
        },
      },
      onInput: () => {
        this.noteInteraction();
        this.#markUnsaved();
      },
      onQuiet: () => this.#saveUnsaved(),
      keepAlive: options.keepAlive,
    });
  }

  /** A container outlives its object's restart, for example after a deploy, but the timeout it was given does not. */
  async keepAfterRestart(): Promise<void> {
    if (this.#machine.running) {
      if (this.#machine.renewAt === undefined) {
        await this.#machine.setInactivityTimeout(this.#inactivityMs);
      }
      this.#watch();
      if (!this.#isRestoring()) {
        this.terminal.recover(this.#shellUntil);
        if (!this.#workedAt) {
          this.noteActivity();
        } else {
          this.#profile.active(this.#inactivityMs);
        }
      }
    }
  }

  get running(): boolean {
    return this.#machine.running;
  }

  get capabilities() {
    return {
      network: this.#machine.network,
      desktop: this.#machine.desktop,
      skills: this.#machine.builtInSkills,
      antigravity: this.#machine.antigravity,
      previews: this.#machine.fetch !== undefined,
    };
  }

  get managedNetwork(): boolean {
    return this.#machine.network !== "offline";
  }

  get canChooseProfile(): boolean {
    return (
      this.#machine.desktop &&
      !this.#machine.running &&
      this.#transition === undefined &&
      this.#host.phase !== "retired"
    );
  }

  #syncHost(): SandboxHostState {
    this.#host = transitionSandboxHost(this.#host, {
      kind: "reconcile",
      running: this.#machine.running,
    });
    return this.#host;
  }

  #workspaceSyncPhase(): WorkspaceSyncPhase {
    return workspaceSyncPhaseOf(this.#machine, {
      unsaved: this.#unsaved.get(),
      restoring: this.#restoring.get(),
    });
  }

  #writeWorkspaceSync(phase: WorkspaceSyncPhase): void {
    const marks = marksOfWorkspaceSync(phase);
    if (this.#unsaved.get() !== marks.unsaved) {
      this.#unsaved.set(marks.unsaved);
    }
    if (this.#restoring.get() !== marks.restoring) {
      this.#restoring.set(marks.restoring);
    }
  }

  #isRestoring(): boolean {
    return this.#workspaceSyncPhase().kind === "restoring";
  }

  /** From here on the workspace is not as its project's setup left it, unless that was kept before. */
  async #beginWriting(): Promise<void> {
    await this.#freezing;
    this.#isTouched = true;
  }

  async checkpoint() {
    const warning = this.#isRestoring() ? undefined : await this.#profile.saveWithWarning(false);
    return { workspace: (await this.saveWorkspace()) ?? null, warning };
  }

  get dirty(): boolean {
    const phase = this.#workspaceSyncPhase();
    return (
      phase.kind === "dirty" ||
      phase.kind === "lostWork" ||
      (phase.kind === "restoring" && phase.hadUnsaved)
    );
  }

  #markUnsaved(): void {
    const { next, marked } = markWorkspaceDirty(this.#workspaceSyncPhase(), this.#machine.running);
    if (!marked) {
      return;
    }
    this.#marks++;
    this.#writeWorkspaceSync(next);
    if (this.#routine === undefined) {
      this.#routine = setTimeout(() => {
        this.#routine = undefined;
        void this.#saveRoutinely();
      }, SAVE_EVERY_MS);
    }
  }

  /** Backs up while the agent works, as it may not pause for hours and its container can end at any time. */
  async #saveRoutinely(): Promise<void> {
    await this.#saveUnsaved(true);
    if (this.#active > 0) {
      this.noteActivity();
    }
    if (this.dirty || this.#active > 0) {
      this.#markUnsaved();
    }
  }

  /**
   * Whether the backup has no container snapshot that the next start could begin from, as after a routine save or
   * one that couldn't take it: a machine that only runs scripts would otherwise start from the image every time.
   */
  async #lacksSnapshot(): Promise<boolean> {
    if (this.#machine.snapshot === undefined || this.#profile.selected !== undefined) {
      return false;
    }
    const saved = await this.#loadWorkspace();
    return saved?.r2Key !== undefined && saved.containerSnapshotId === undefined;
  }

  async #saveUnsaved(isRoutine = false): Promise<void> {
    if (this.dirty) {
      await this.saveWorkspace(isRoutine).catch(() => {});
    }
  }

  /** Starts a `pi-env` daemon for a client outside, waking the sandbox. Call `clientLeft` once it ended. */
  async openDaemon(token: string): Promise<DaemonProcess> {
    await this.#enter("daemon");
    await this.#linkNextFolder();
    await this.#beginWriting();
    this.#markUnsaved();
    return this.#machine.exec(
      [
        "sh",
        "-c",
        `${AWAIT_READY}; ${AWAIT_CODE}; ${writeShell(this.#folder(), this.managedNetwork)}; exec ${PI_ENV} serve --token ${token}`,
      ],
      {
        stdin: "pipe",
        stderr: "ignore",
        cwd: this.#folder(),
        env: { ...this.#shellEnv, SHELL: SHELL_PATH },
      },
    );
  }

  /** Saves what someone using the sandbox from outside may have written since the last save. */
  async clientLeft(): Promise<void> {
    if (this.running) {
      this.#markUnsaved();
      await this.#saveUnsaved();
    }
  }

  /** Starts the sandbox and its desktop, if need be; the token its gateway asks for. */
  async startDesktop(): Promise<string> {
    if (!this.#machine.desktop) {
      throw new Error(
        "This sandbox has no desktop. Choose Cloudflare when starting a new agent to use an interactive desktop.",
      );
    }
    await this.#enter("desktop");
    await this.#beginWriting();
    this.#markUnsaved();
    return this.#desktopToken();
  }

  async #desktopToken(): Promise<string> {
    const proc = await this.#machine.exec(["sh", "-c", `${AWAIT_READY}; exec desktop`], {
      cwd: this.#folder(),
      env: this.#shellEnv,
    });
    if (proc.stdout === null || proc.stderr === null) {
      throw new Error("Container exec did not expose stdio streams");
    }
    const [token, errors, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exitCode,
    ]);
    if (exitCode !== 0) {
      throw new Error(errors.trim() || "The desktop did not start");
    }
    return token.trim();
  }

  /** What the desktop shows now, as a PNG. */
  async desktopPicture(): Promise<Uint8Array> {
    await this.startDesktop();
    const proc = await this.#machine.exec(["grim", "-"], {
      env: this.#shellEnv,
    });
    const { exitCode, stdout, stderr } = await proc.output();
    if (exitCode !== 0) {
      throw new Error(
        new TextDecoder().decode(stderr).trim() || "The desktop could not be pictured",
      );
    }
    return new Uint8Array(stdout);
  }

  /** Types a secret into a page of the sandbox's Chrome, or checks that it could; what to tell the agent. */
  async typeSecret({
    site,
    wholeCard,
    ticket,
    expectedFrameHost,
  }: TypingRequest): Promise<{ ok: boolean; said: string }> {
    if (!this.#machine.desktop) {
      return NO_CHROME;
    }
    await this.ready();
    return this.#inChrome(
      typeSecretScript,
      ticket === undefined
        ? { site, wholeCard, check: true }
        : {
            site,
            wholeCard,
            ticket,
            ...(expectedFrameHost !== undefined && { expectedFrameHost }),
          },
    );
  }

  /** Takes a secret off a page of the sandbox's Chrome and hands it to `Control`; what to tell the agent. */
  async keepSecret(from: Taking & { ticket: string }): Promise<{ ok: boolean; said: string }> {
    if (!this.#machine.desktop) {
      return NO_CHROME;
    }
    await this.ready();
    return this.#inChrome(takeSecretScript, from);
  }

  /** Opens an address in a new tab of the desktop's Chrome. */
  async openPage(url: string): Promise<{ ok: boolean; said: string }> {
    if (!this.#machine.desktop) {
      return NO_CHROME;
    }
    await this.startDesktop();
    return this.#inChrome(openPageScript, { url });
  }

  async #inChrome(script: string, request: InChrome): Promise<{ ok: boolean; said: string }> {
    const proc = await this.#machine.exec(
      [
        "timeout",
        String(IN_CHROME_TIMEOUT_S),
        "node",
        "--input-type=module",
        "-e",
        forNode(script),
      ],
      { env: this.#shellEnv, stdin: new Blob([JSON.stringify(request)]).stream() },
    );
    const { stdout, stderr, exitCode } = await proc.output();
    const decoder = new TextDecoder();
    if (exitCode === 0) {
      return { ok: true, said: decoder.decode(stdout).trim() };
    }
    const reason = exitCode === 124 ? "Chrome took too long." : decoder.decode(stderr).trim();
    return { ok: false, said: reason === "" ? "Chrome gave no answer." : reason };
  }

  async #intercept(
    owner: string,
    allowedDomains: ReadonlyArray<string> | undefined,
    routingEnabled: boolean,
  ): Promise<void> {
    const props: EgressProps = {
      owner,
      agentId: this.#agentId,
      target: "sandbox",
      routingOff: !routingEnabled,
      tunnelViaAgent: true,
      ...(allowedDomains && { allowedDomains }),
    };
    await this.#machine.configure({
      egress: () => this.#egress({ props }),
      routed: routingEnabled,
      allowedDomains,
    });
  }

  /** Install route-aware interception before Control can publish a required route. */
  async enableRouting(): Promise<void> {
    if (this.#transition) {
      await this.#transition;
    }
    if (this.running && !this.#routingEnabled) {
      await this.#intercept(await this.#loadOwner(), await this.#loadAllowedDomains(), true);
    }
    this.#routingEnabled = true;
  }

  async resetBrowserConnections(route: NetworkRoute): Promise<void> {
    if (this.#transition) {
      await this.#transition;
    }
    if (route === "off") {
      if (this.running) {
        await this.#intercept(await this.#loadOwner(), await this.#loadAllowedDomains(), false);
      }
      this.#routingEnabled = false;
    }
    if (this.running) {
      const mode = route === "off" ? "--route-off" : "--route-on";
      const proc = await this.#machine.exec(["sh", "-c", `${AWAIT_READY}; exec desktop ${mode}`], {
        env: this.#shellEnv,
      });
      const { exitCode, stderr } = await proc.output();
      if (exitCode !== 0) {
        throw new Error(
          new TextDecoder().decode(stderr).trim() || "Could not reset browser connections",
        );
      }
    }
  }

  /** Sends changes to the editable areas of the front tab for as long as a touch viewer is connected. */
  async watchDesktopFields(socket: WebSocket, signal: AbortSignal): Promise<void> {
    try {
      const proc = await this.#machine.exec(["node", "--input-type=module", "-e", fieldsScript], {
        signal,
        stderr: "ignore",
        env: this.#shellEnv,
      });
      if (proc.stdout === null) {
        proc.kill();
        throw new Error("Container exec did not expose stdout");
      }
      let partial = "";
      await Promise.all([
        proc.exitCode,
        proc.stdout.pipeThrough(new TextDecoderStream()).pipeTo(
          new WritableStream<string>({
            write(chunk) {
              const lines = (partial + chunk).split("\n");
              partial = lines.pop() ?? "";
              for (const line of lines) {
                const fields = desktopFields(line);
                if (fields && socket.readyState === WebSocket.OPEN) {
                  socket.send(JSON.stringify(fields));
                }
              }
            },
          }),
        ),
      ]);
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    } finally {
      if (!signal.aborted && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "desktop-fields", width: 1, height: 1, rects: [] }));
      }
    }
  }

  /** Opens one of the desktop gateway's WebSockets without waking the sandbox or extending its idle deadline. */
  async openDesktop(channel: DesktopChannel): Promise<Response> {
    if (!this.#machine.desktop || !this.#machine.fetch) {
      throw new Error("This sandbox has no desktop gateway");
    }
    const token = await this.#desktopToken();
    return this.#machine.fetch(
      DESKTOP_PORT,
      new Request(`http://127.0.0.1:${DESKTOP_PORT}/${channel}`, {
        headers: { upgrade: "websocket", authorization: `Bearer ${token}` },
      }),
    );
  }

  /** What a server in the sandbox answers; undefined when it sleeps or nothing listens on `port`. */
  async visit(port: number, request: Request): Promise<Response | undefined> {
    if (!this.#machine.running || this.#isRestoring()) {
      return undefined;
    }
    this.#lastScript = undefined;
    try {
      return await this.#machine.fetch?.(port, request);
    } catch {
      return undefined;
    }
  }

  /** Notes that programs work in the sandbox by themselves, which keeps it awake and may change its files. */
  noteWork(): void {
    this.noteActivity();
    this.#markUnsaved();
  }

  /** Runs bash in the workspace once the project is set up, waking the sandbox; what it printed. */
  async run(script: string, env: Record<string, string>): Promise<string> {
    await this.ready();
    await this.#beginWriting();
    this.#markUnsaved();
    const proc = await this.#machine.exec(["bash", "-c", `${AWAIT_READY}\n${script}`], {
      cwd: this.#folder(),
      env: { ...this.#shellEnv, ...env },
    });
    return new TextDecoder().decode((await proc.output()).stdout);
  }

  /** Saves what servers wrote while no agent worked: all of the machine once `isQuiet`, until then its files. */
  async saveVisits(isQuiet: boolean): Promise<void> {
    if (!this.#machine.running || this.#isRestoring() || this.#active > 0) {
      return;
    }
    const hasChanged = await this.#hasChanged(await this.#loadWorkspace(), true);
    if (!isQuiet) {
      if (hasChanged) {
        this.#markUnsaved();
        await this.saveWorkspace(true);
      }
      return;
    }
    // A backup made while they were in use has the files alone, and may already have the last change.
    const isWhole =
      this.#profile.selected !== undefined ||
      (await this.#loadWorkspace())?.containerSnapshotId !== undefined;
    if (this.dirty || hasChanged || !isWhole) {
      this.#markUnsaved();
      await this.saveWorkspace();
    }
  }

  /** Starts a script that goes on by itself, waking the sandbox. */
  async startScript(id: string, script: string, seconds: number, command = false): Promise<void> {
    if (command) {
      this.#lastScript = undefined;
      await this.ready();
      this.noteWork();
    } else {
      await this.#enter("script");
    }
    await this.#beginWriting();
    const folder = scriptFolder(id);
    const schedule = scriptFolder(id.split(".", 1)[0] ?? id);
    const prune = `for old in ${schedule} ${schedule}.*; do if [ -e "$old/exit" ] && [ ! -e "$old/command" ]; then rm -rf "$old"; fi; done`;
    const run = [
      `echo $$ > ${folder}/pid.tmp && mv ${folder}/pid.tmp ${folder}/pid && echo ready || exit 1`,
      "exec > /dev/null",
      AWAIT_READY,
      `${AWAIT_PROJECT} > /dev/null`,
      `touch ${folder}/started`,
      `timeout -k 10 ${seconds} bash -c "$SCHEDULED_SCRIPT" > ${folder}/out 2> ${folder}/err`,
      `echo $? > ${folder}/exit.tmp`,
      `mv ${folder}/exit.tmp ${folder}/exit`,
    ].join("; ");
    const proc = await this.#machine.exec(
      [
        "sh",
        "-c",
        command
          ? `mkdir -p /run/schedules && mkdir ${folder} && { ${AWAIT_READY}; setsid python3 -I -c '${trackCommand(folder, seconds)}' < /dev/null 2> /dev/null & } | read -r ready`
          : `${prune}; mkdir -p ${folder} && { setsid sh -c '${run}' < /dev/null 2> /dev/null & } | read -r ready`,
      ],
      { cwd: this.#folder(), env: { ...this.#shellEnv, SCHEDULED_SCRIPT: script } },
    );
    if ((await proc.exitCode) !== 0) {
      throw new Error("The script did not start");
    }
  }

  async lookAtScript(id: string): Promise<ScriptEnd | "running" | "gone"> {
    if (!this.#machine.running && this.#machine.paused) {
      await this.#enter("script");
    }
    if (!this.#machine.running) {
      return "gone";
    }
    const folder = scriptFolder(id);
    const state = await this.#read(
      [
        `if ${scriptRunning(folder)}; then echo running; exit 0; fi`,
        `if [ -e ${folder}/exit ]; then cat ${folder}/exit; else echo gone; fi`,
        `if [ -e ${folder}/started ]; then find ${SANDBOX_CWD}/ -newer ${folder}/started -print -quit; fi`,
      ].join("\n"),
    );
    const [first = "", changed = ""] = state.split("\n");
    if (first === "running") {
      this.noteActivity();
      return first;
    }
    if (changed !== "") {
      this.#markUnsaved();
    }
    if (first === "gone") {
      return first;
    }
    const size = Number(await this.#read(`stat -c %s ${folder}/out`));
    const output = await this.#read(`head -c ${SCRIPT_OUTPUT_BYTES} ${folder}/out`);
    return {
      exitCode: Number(first),
      output:
        size > SCRIPT_OUTPUT_BYTES
          ? `${output}\n… (${size} bytes in all, in ${folder}/out)`
          : output,
      errors: await this.#read(`tail -c ${SCRIPT_OUTPUT_BYTES} ${folder}/err`),
    };
  }

  async lookAtCommand(
    id: string,
  ): Promise<
    | { running: true; output: string }
    | { running: false; exitCode: number; output: string; durationMs: number }
    | "gone"
  > {
    if (!this.#machine.running && this.#machine.paused) {
      await this.ready();
    }
    if (!this.#machine.running) {
      return "gone";
    }
    const folder = scriptFolder(id);
    const result = await this.#read(`cd ${folder} 2>/dev/null || { echo gone; exit 0; }
if [ -e command ] && ! flock -n command true; then echo running
elif [ -e exit ]; then cat exit
else echo gone; exit 0; fi
if [ -e out ]; then tail -c ${SCRIPT_OUTPUT_BYTES} out; fi`);
    const newline = result.indexOf("\n");
    const status = result.slice(0, newline);
    const output = result.slice(newline + 1);
    if (status === "gone") {
      return status;
    }
    this.noteWork();
    if (status === "running") {
      return { running: true, output };
    }
    if (newline < 0 || !/^\d+ \d+$/.test(status)) {
      throw new Error("Could not read the bash command status");
    }
    const [code, duration] = status.split(" ");
    return { running: false, exitCode: Number(code), durationMs: Number(duration), output };
  }

  async forgetCommand(id: string): Promise<void> {
    if (this.#machine.running) {
      const folder = scriptFolder(id);
      await this.#read(
        `if [ -e ${folder}/command ] && flock -n ${folder}/command true; then rm -rf ${folder}; fi`,
      );
    }
  }

  async killScript(id: string): Promise<void> {
    if (!this.#machine.running && this.#machine.paused) {
      await this.ready();
    }
    if (this.#machine.running) {
      this.#markUnsaved();
      const folder = scriptFolder(id);
      await this.#read(
        `if [ -e ${folder}/command ]; then
  touch ${folder}/stop && flock ${folder}/command rm -rf ${folder}
else
  [ ! -e ${folder}/pid ] || pkill -KILL -s "$(cat ${folder}/pid)"; rm -rf ${folder}
fi`,
      );
    }
  }

  /** Puts a sandbox that only scripts have used back to sleep, as they may run often. */
  async restAfterScripts(): Promise<void> {
    const last = this.#lastScript;
    if (last === undefined || !this.#machine.running) {
      return;
    }
    if (this.dirty || (await this.#lacksSnapshot())) {
      await this.saveWorkspace();
    }
    // Someone may have come meanwhile.
    if (this.#lastScript !== last || this.#transition !== undefined) {
      return;
    }
    await this.#profile.saveWithWarning(true);
    if (this.#lastScript !== last || this.#transition !== undefined) {
      return;
    }
    await this.#destroy("its scripts have finished", "scripts");
  }

  async #read(command: string, signal?: AbortSignal): Promise<string> {
    const proc = await this.#machine.exec(["sh", "-c", command], {
      cwd: "/",
      ...(signal && { signal }),
    });
    return new TextDecoder().decode((await proc.output()).stdout);
  }

  readonly read = runnerReads(() => this.#current?.connection, "sandbox");

  env(): ExecutionEnv {
    return this.#connect().env;
  }

  /** The environment for one command that outlives a restart of the agent's object. */
  envForCommand(run: CommandRun): ExecutionEnv {
    const { connection } = this.#connect();
    const { epoch } = this.#host;
    return new LastingEnv(
      this.#envOptions(connection),
      run,
      async (id) => {
        if (this.#machine.running) {
          await this.#read(killCommand(id));
        }
      },
      this.#commandHistory,
      async (begun) => connection.lostAt >= begun && this.#comesBack(epoch),
    );
  }

  /** Whether a machine that lost its connection, as one does that its provider paused, has its programs again. */
  async #comesBack(epoch: number): Promise<boolean> {
    const until = Date.now() + COMEBACK_MS;
    while (
      this.#host.epoch === epoch &&
      (this.#machine.running || this.#machine.paused === true) &&
      Date.now() < until
    ) {
      try {
        await this.ready();
        return true;
      } catch {
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
      }
    }
    return false;
  }

  /** Changes a file in the environment made for it. */
  changeFile<T>(change: (env: ExecutionEnv) => Promise<T>): Promise<T> {
    return this.#fileChanges.run(this.#envOptions(this.#connect().connection), change);
  }

  get #shellEnv() {
    return { ...this.#machine.shellEnv, CLOUD_AGENTS_AGENT_ID: this.#agentId };
  }

  #envOptions(connection: Connection): RemoteExecutionEnvOptions {
    return {
      connection,
      id: `sandbox:${this.#id}`,
      cwd: this.#folder(),
      shellEnv: this.#shellEnv,
    };
  }

  #connect(): { connection: TrackedConnection; env: ExecutionEnv } {
    if (this.#current === undefined) {
      const gen = Symbol();
      const epoch = this.#host.epoch;
      const connection = new TrackedConnection(
        { transport: (token, events) => this.#open(epoch, token, events) },
        () => {
          if (this.#current?.gen !== gen) {
            return;
          }
          this.noteActivity();
          this.#markUnsaved();
          this.#active++;
          this.#touch();
        },
        () => {
          if (this.#current?.gen !== gen) {
            return;
          }
          this.#active = Math.max(0, this.#active - 1);
          if (this.#saving !== undefined) {
            this.#markUnsaved();
          }
          this.#touch();
        },
      );
      const env = new RemoteExecutionEnv(this.#envOptions(connection));
      this.#current = { gen, connection, env };
      this.#active = 0;
    }
    this.#touch();
    return this.#current;
  }

  /**
   * Persists `/workspace` to R2 (durable fallback across image upgrades) and attempts a Cloudflare container snapshot
   * (fast path). Coalesces concurrent calls.
   */
  async saveWorkspace(isRoutine = false): Promise<WorkspaceSnapshotRecord | undefined> {
    while (this.#saving !== undefined) {
      const { isRoutine: isPartial, marks, work } = this.#saving;
      if (isRoutine || (!isPartial && marks === this.#marks)) {
        return work;
      }
      await work.catch(() => {});
    }
    if (!this.#machine.running) {
      return undefined;
    }
    const saving = { isRoutine, marks: this.#marks, work: this.#saveWithWarning(isRoutine) };
    this.#saving = saving;
    try {
      return await saving.work;
    } finally {
      this.#saving = undefined;
    }
  }

  async #saveWithWarning(isRoutine: boolean): Promise<WorkspaceSnapshotRecord | undefined> {
    try {
      return await this.#doSaveWorkspace(isRoutine);
    } catch (error) {
      const reason = formatError(error);
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "save_failed", agentId: this.#agentId, error: reason }));
      if (this.#machine.running && !this.#isRestoring()) {
        const last = await this.#loadWorkspace().catch(() => null);
        const age =
          last === null
            ? "The last backup time is unknown."
            : last === undefined
              ? "There is no earlier backup."
              : `The last backup was ${Math.floor(Math.max(0, Date.now() - last.savedAt) / MINUTE_MS)} min ago (${new Date(last.savedAt).toISOString()}).`;
        const rescue = this.managedNetwork
          ? "Pushing your commits can preserve them before this machine stops."
          : "You can save important files outside the guest with send_file.";
        this.#tellAgent(
          `Backing up ${SANDBOX_CWD} failed. ${age} Later changes may exist only on this machine. ${rescue} Error: ${reason}`,
          "backup",
        );
      }
      throw error;
    }
  }

  /** What the agent changed in `/workspace`, from the running container; never starts one. */
  /** The workspace's files by path, without those git ignores. Wakes the sandbox. */
  async listFiles(): Promise<Array<string>> {
    await this.#start(this.#host.epoch, "files");
    const list = `${AWAIT_READY}; ${AWAIT_CODE}; if command -v rg >/dev/null; then rg --files --hidden --glob '!.git' --sort path; else find . -name .git -prune -o -type f -printf '%P\\n' | sort; fi | head -n ${MAX_LISTED}`;
    const proc = await this.#machine.exec(["sh", "-c", list], { cwd: this.#folder() });
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exitCode]);
    return text.split("\n").filter((path) => path !== "");
  }

  async readChanges(): Promise<WorkspaceChanges | undefined> {
    if (!this.#machine.running) {
      return undefined;
    }
    const [rawChanges, branches] = await Promise.all([
      this.#askPython(script, "changes"),
      this.#askPython(branchesScript, "branches").then(
        (raw) => parseBranchHeads(raw),
        (error: unknown) => {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.log(JSON.stringify({ event: "branches_failed", error: formatError(error) }));
          return undefined;
        },
      ),
    ]);
    const changes = parseWorkspaceChanges(rawChanges, Date.now());
    if (branches !== undefined) {
      changes.branches = branches;
    }
    await this.#saveChanges(changes);
    return changes;
  }

  /** What a script of ours prints about the workspace of the running container. */
  async #askPython(code: string, about: string): Promise<string> {
    const proc = await this.#machine.exec(
      ["timeout", String(CHANGES_TIMEOUT_S), "python3", "-I", "-", SANDBOX_CWD],
      { stdin: new Blob([code]).stream() },
    );
    if (proc.stdout === null || proc.stderr === null) {
      throw new Error("Container exec did not expose stdio streams");
    }
    const [text, errors, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exitCode,
    ]);
    if (exitCode !== 0) {
      const reason = exitCode === 124 ? "it took too long" : errors.trim().split("\n").at(-1);
      throw new Error(`Could not read the sandbox's ${about}: ${reason}`);
    }
    return text;
  }

  async retireForHandoff(): Promise<void> {
    while (this.#transition) {
      await this.#transition;
    }
    if (this.#machine.running && this.#project.get()) {
      await this.ready();
    }
    await this.stop();
    this.#host = transitionSandboxHost(this.#host, { kind: "retire" });
  }

  /** Gives the running machine the size its agent picked, if it can take more while it runs; what it has then. */
  async growForAgent(chosen: SizeChoice): Promise<string | undefined> {
    const size = within(
      preferredSize({ ...(await this.#size.preferred()), chosen }),
      this.#machine.sizes,
    );
    if (!this.running || this.#transition !== undefined || !(await this.#machine.grow?.(size))) {
      return undefined;
    }
    const { vcpu, memoryMib } = allocation(size, this.#machine.sizes);
    return `${vcpu} CPUs and ${memoryMib / 1024} GiB`;
  }

  async stopForAgent(): Promise<string | undefined> {
    this.#stopping++;
    try {
      return await this.#stopForAgent();
    } finally {
      this.#stopping--;
    }
  }

  async #stopForAgent(): Promise<string | undefined> {
    if (!this.running) {
      if (!this.#machine.paused) {
        return "The machine is not running.";
      }
      await this.ready();
    }
    const marks = this.#marks;
    const seen = this.#seenAt;
    const busy = () =>
      this.#active > 0 ||
      this.#waiting > 0 ||
      this.#transition !== undefined ||
      this.#marks !== marks ||
      seen !== this.#seenAt;
    if (busy()) {
      throw new Error("Sandbox still in use. Try again when the other work finishes.");
    }
    const [warning, saved] = await Promise.all([
      this.#profile.saveWithWarning(true),
      this.saveWorkspace(),
    ]);
    if (!saved || saved.changedWhilePacked) {
      throw new Error("No stable workspace backup. Try again once files stop changing.");
    }
    if ((await this.#read(READ_LEFT)).split("\n").includes("working") || busy() || this.dirty) {
      throw new Error("Sandbox still in use. Try again when the other work finishes.");
    }
    await this.#destroy("stopped by agent", "asked");
    return warning && `Sandbox stopped. ${warning}`;
  }

  async stop(options?: { force: boolean }): Promise<string | undefined> {
    if (this.#machine.paused && this.dirty && !options?.force) {
      await this.ready();
    }
    const force = options?.force === true;
    const profileWork = this.#isRestoring()
      ? Promise.resolve(undefined)
      : this.#profile.saveWithWarning(true);
    const profilePromise = force
      ? inTime(profileWork, FORCED_SAVE_MS).then((res) => res?.value)
      : profileWork;
    const workspacePromise = (async () => {
      if (!force) {
        await this.saveWorkspace();
      } else if ((await inTime(this.saveWorkspace(), FORCED_SAVE_MS)) === undefined) {
        throw new Error(`the machine did not answer within ${FORCED_SAVE_MS / MINUTE_MS} minutes`);
      }
    })();
    const [profileResult, workspaceResult] = await Promise.allSettled([
      profilePromise,
      workspacePromise,
    ]);
    if (profileResult.status === "rejected") {
      throw profileResult.reason;
    }
    let warning = profileResult.value;
    if (workspaceResult.status === "rejected") {
      if (!force) {
        throw workspaceResult.reason;
      }
      warning = [warning, `Workspace not saved: ${formatError(workspaceResult.reason)}`]
        .filter(Boolean)
        .join("\n");
    }
    await this.#destroy("stopped by owner", "asked");
    return warning;
  }

  #touch(): void {
    clearTimeout(this.#idle);
    if (this.#active > 0) {
      return;
    }
    this.#idle = setTimeout(() => {
      if (this.#waiting > 0) {
        this.#touch();
      } else {
        this.#disconnect();
      }
    }, CONNECTION_IDLE_MS);
  }

  #disconnect(): void {
    clearTimeout(this.#idle);
    void this.#current?.connection.close();
    this.#current = undefined;
    this.#active = 0;
  }

  #allocation() {
    const startedAt = this.#startedAt;
    if (startedAt === undefined) {
      return {};
    }
    const allocationUsd = this.#machine.allocation(
      this.#running,
      Date.now() - (this.#allocatedAt ?? startedAt),
    );
    return allocationUsd === undefined ? { startedAt } : { startedAt, allocationUsd };
  }

  async checkMemory(): Promise<void> {
    if (this.running && !this.#isRestoring()) {
      await this.#logUsage(true);
    }
  }

  async #logUsage(onlyNewKills = false): Promise<void> {
    try {
      const startedAt = this.#startedAt;
      const usage = parseUsage(await this.#read(READ_USAGE));
      if (
        startedAt !== this.#startedAt ||
        !this.running ||
        (onlyNewKills && usage.oomKills <= this.#oomKills)
      ) {
        return;
      }
      const instance = this.#running;
      const tier = this.#machine.memoryTier;
      const need = tier
        ? needs(tier.size, { ...usage, diskUsed: 0 }, this.#machine.sizes)
        : this.managedNetwork && adaptive(instance)
          ? needs(instance, usage, this.#machine.sizes)
          : undefined;
      const sample: SandboxEvent = {
        event: "sandbox_usage",
        instance,
        ...usage,
        ...this.#allocation(),
      };
      if (need?.moveTo) {
        sample.moveTo = need.moveTo;
        sample.causes = need.causes;
      }
      this.#record(sample);
      const current = tier?.size ?? instance;
      const moveTo = need?.moveTo;
      const more =
        moveTo &&
        adaptive(current) &&
        allocation(moveTo).memoryMib > allocation(current).memoryMib &&
        startedAt !== undefined;
      if (need && this.#startedAt !== undefined) {
        await this.#size.remember({
          run: `${this.#agentId}:${this.#startedAt}`,
          size: need.size,
          shared: need.shared,
          measured: usage.peakAnon > 0 || usage.oomKills > 0,
          ...(usage.oomKills > this.#oomKills && more && { oom: true }),
        });
      }
      const ranOut = usage.oomKills > this.#oomKills;
      const isShortOfCpus =
        more && need.causes.includes("cpu") && this.#toldOfCpus !== this.#startedAt;
      if ((ranOut || isShortOfCpus) && startedAt === this.#startedAt && this.running) {
        const { chosen } = await this.#size.preferred();
        const isPicked = chosen !== undefined;
        const grown = more && !isPicked && (await this.#machine.grow?.(moveTo)) === true;
        const { vcpu, memoryMib } = allocation(more ? moveTo : "compact", this.#machine.sizes);
        const larger = `${vcpu} CPUs and ${memoryMib / 1024} GiB`;
        const next = grown
          ? `This machine now has ${larger}, with everything on it as it was.`
          : isPicked
            ? `Its size (${chosen}) was picked, so it stays that size. sandbox_stop can pick another.`
            : more
              ? `The next start will have ${larger}. sandbox_stop saves /workspace and stops this machine, so that your next command runs on the new one.`
              : "There is no larger size here.";
        if (ranOut) {
          this.#oomKills = usage.oomKills;
          this.#rememberActivity();
          this.#tellAgent(
            `The sandbox ran out of memory and the kernel killed a process. ${next} Running fewer jobs at once also takes less memory.`,
          );
        } else if (!isPicked) {
          this.#toldOfCpus = this.#startedAt;
          this.#tellAgent(
            `Your commands kept all CPUs of this sandbox busy for ${Math.round((usage.cpuFullSeconds ?? 0) / 60)} minutes. ${next}`,
          );
        }
      }
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "sandbox_usage_failed",
          agentId: this.#agentId,
          error: formatError(error),
        }),
      );
    }
  }

  async #doSaveWorkspace(isRoutine: boolean): Promise<WorkspaceSnapshotRecord | undefined> {
    if (this.#isRestoring()) {
      throw new Error("The sandbox does not have its files yet");
    }
    const begun = Date.now();
    await this.#logUsage();
    const marks = this.#marks;
    const wasBusy = this.#active > 0;
    const existing = await this.#loadWorkspace();
    const checking = Date.now();
    const reuse = existing?.r2Key !== undefined && !(await this.#hasChanged(existing));
    const checkMs = Date.now() - checking;
    if (isRoutine && reuse) {
      const record = { ...existing, savedAt: begun };
      await this.#saveWorkspaceRecord(record);
      return record;
    }
    const image = await this.#runningImage();
    if (!isRoutine) {
      // A failure to list the changes must not cost the backup; the next read tries again.
      await this.readChanges().catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(JSON.stringify({ event: "changes_failed", error: formatError(error) }));
      });
    }
    const packing = Date.now();
    const {
      record,
      size,
      uploading,
      going,
    }: {
      record: WorkspaceSnapshotRecord;
      size: number;
      uploading: number;
      going?: Array<string>;
    } = reuse
      ? {
          record: { ...withoutSnapshot(existing), image, savedAt: packing },
          size: 0,
          uploading: packing,
        }
      : await this.#packWorkspace(image, packing, existing);
    const snapshotting = Date.now();
    let snapshotted: Snapshotted = {};
    // Routine backups go without: each snapshot is kept for 30 days.
    if (!isRoutine && !this.#profile.selected && this.#machine.snapshot) {
      try {
        const snapshot = await this.#machine.snapshot(`ws-${Date.now()}`);
        record.containerSnapshotId = snapshot.id;
        snapshotted = { snapshotSize: snapshot.size };
      } catch (error) {
        // Snapshot failure never discards the R2 backup or blocks container shutdown.
        snapshotted = { snapshotError: formatError(error) };
        // Nothing in the workspace changed since the last snapshot, which still restores it; a save as the
        // container shuts down can't take a new one.
        const kept = reuse && existing.image === image ? existing.containerSnapshotId : undefined;
        if (kept !== undefined) {
          record.containerSnapshotId = kept;
          snapshotted = { ...snapshotted, snapshotKept: true };
        }
      }
    }
    const recording = Date.now();
    const retired = (going ?? []).map((key) => ({ key }));
    if (retired.length) {
      this.#loose.set([...this.#loose.get(), ...retired]);
    }
    await this.#saveWorkspaceRecord(record);
    if (record.changedWhilePacked) {
      this.#markUnsaved();
    } else {
      this.#writeWorkspaceSync(
        completeWorkspaceSave(this.#workspaceSyncPhase(), {
          changedWhilePacked: false,
          marksUnchanged: marks === this.#marks,
          wasBusy,
        }),
      );
    }
    if (!reuse) {
      await this.#deleteLoose(retired);
    }
    const event = {
      event: "workspace_saved",
      agentId: this.#agentId,
      isRoutine,
      reusedArchive: reuse,
      checkMs,
      size,
      packMs: uploading - packing,
      uploadMs: snapshotting - uploading,
      snapshotMs: recording - snapshotting,
      ...snapshotted,
      recordMs: Date.now() - recording,
    };
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify(event));
    return record;
  }

  async #packWorkspace(
    image: string,
    savedAt: number,
    existing: WorkspaceSnapshotRecord | undefined,
  ) {
    const epoch = this.#host.epoch;
    try {
      return await this.#uploadWorkspace(image, savedAt, existing);
    } catch (error) {
      if (
        !(error instanceof ProcessOutputError) ||
        epoch !== this.#host.epoch ||
        !this.#machine.running ||
        this.#isRestoring()
      ) {
        throw error;
      }
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "backup_output_lost",
          agentId: this.#agentId,
          error: error.message,
        }),
      );
      // agent-default (not a user rule): 2026-12-31 — one fresh pack; Sailbox reconnect does not guarantee exact replay.
      return this.#uploadWorkspace(image, Date.now(), existing);
    }
  }

  async #uploadWorkspace(
    image: string,
    savedAt: number,
    existing: WorkspaceSnapshotRecord | undefined,
  ) {
    const owner = await this.#loadOwner();
    const folder = `workspaces/${owner}/${this.#agentId}`;
    const [latest, previous] = await Promise.all(
      [existing?.files, existing?.previous?.files].map((key) => this.#pieceList(key)),
    );
    await this.#cleanUp(folder, existing, [latest, previous]);
    const id = `${savedAt.toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    const r2Key = `${folder}/backups/${id}.tar.zst`;
    const project = this.#project.get() !== undefined;
    const base = project ? parseProjectImage(await this.#read(READ_BASE)) : undefined;
    const packed = packedOn(base);
    const pieces = await this.#savePieces(
      packed,
      folder,
      id,
      project,
      [latest, previous].filter((list) => list !== undefined),
    );
    const proc =
      pieces === undefined
        ? await this.#machine.exec(["bash", "-c", packWorkspace(packed, SAVED, project, id)], {
            largeOutput: true,
          })
        : await this.#machine.exec(["bash", "-c", packRest(packed, SAVED)], {
            stdin: lines(pieces.list.files.map(([path]) => path)),
            largeOutput: true,
          });
    if (proc.stdout === null || proc.stderr === null) {
      proc.kill();
      throw new Error("Container exec did not expose archive streams");
    }
    const uploading = Date.now();
    let size: number;
    this.#addLoose({ key: r2Key });
    try {
      size = await uploadArchive(
        this.#files,
        r2Key,
        owner,
        this.#agentId,
        proc.stdout,
        verifyArchive(proc.stderr, proc.exitCode),
        (uploadId) => this.#addLoose({ key: r2Key, uploadId }),
      );
    } catch (error) {
      proc.kill();
      throw error;
    }
    const record: WorkspaceSnapshotRecord = { image, r2Key, savedAt, ...(base && { base }) };
    if (pieces !== undefined) {
      record.files = `${folder}/backups/${id}.files.json.gz`;
      this.#addLoose({ key: record.files });
      await writePieceList(this.#files, record.files, pieces.list, {
        owner,
        agentId: this.#agentId,
      });
    }
    const whole = await this.#read(
      finishBackup(packed, SAVED, project, id, pieces?.changed ?? false),
    );
    if (whole !== "whole\n") {
      record.changedWhilePacked = true;
    }
    if (existing?.r2Key === undefined) {
      return { record, size, uploading };
    }
    const last = backupOf({ ...existing, r2Key: existing.r2Key });
    const keepEarlier =
      record.changedWhilePacked &&
      last.changedWhilePacked &&
      existing.previous !== undefined &&
      !existing.previous.changedWhilePacked;
    record.previous = keepEarlier ? existing.previous : last;
    const dropping = keepEarlier ? last : existing.previous;
    const keeping = keepEarlier ? previous : latest;
    const known = record.previous?.files === undefined || keeping !== undefined;
    const going =
      dropping === undefined
        ? undefined
        : this.#objectsOf(folder, dropping, known ? (keepEarlier ? latest : previous) : undefined, [
            keeping,
            pieces?.list,
          ]);
    return { record, size, uploading, going };
  }

  /** Sends the larger files that changed to packs of their own; leaves them to the archive on a machine without Python. */
  async #savePieces(
    packed: Packed,
    folder: string,
    id: string,
    project: boolean,
    lists: ReadonlyArray<PieceList>,
  ): Promise<{ list: PieceList; changed: boolean } | undefined> {
    const scan = scanWorkspace(packed, SAVED, project, id, PIECES_CACHE, PIECE_BYTES, MOST_PIECES);
    const scanned = await (
      await this.#machine.exec(["bash", "-c", scan, "bash", workspaceFiles])
    ).output();
    if (scanned.exitCode !== 0) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "pieces_skipped",
          agentId: this.#agentId,
          exitCode: scanned.exitCode,
          error: new TextDecoder().decode(scanned.stderr).trim().split("\n").at(-1),
        }),
      );
      return undefined;
    }
    const found = parseFound(new TextDecoder().decode(scanned.stdout));
    const plan = planPieces(found, lists);
    if (plan.send.length === 0) {
      return { list: { packs: plan.packs, files: plan.kept }, changed: false };
    }
    const proc = await this.#machine.exec(
      [
        "bash",
        "-c",
        'if [ -x /usr/local/bin/workspace-files ]; then exec nice -n 10 /usr/local/bin/workspace-files "$2" "$3"; else exec nice -n 10 python3 -I -c "$1" "$2" "$3"; fi',
        "bash",
        workspaceFiles,
        "send",
        PIECES_CACHE,
      ],
      {
        stdin: lines(plan.send.map(([path]) => path)),
        cwd: packed.folder,
        largeOutput: true,
      },
    );
    if (proc.stdout === null || proc.stderr === null) {
      proc.kill();
      throw new Error("Container exec did not expose the files' streams");
    }
    const diagnostics = Promise.allSettled([archiveDiagnostics(proc.stderr), proc.exitCode]);
    try {
      const stored = await storePieces({
        files: this.#files,
        folder,
        metadata: { customMetadata: { owner: await this.#loadOwner(), agentId: this.#agentId } },
        stream: proc.stdout,
        exit: proc.exitCode,
        wanted: plan.send,
        name: () => crypto.randomUUID(),
        note: (key, uploadId) =>
          this.#addLoose(uploadId === undefined ? { key } : { key, uploadId }),
      });
      return {
        list: {
          packs: { ...plan.packs, ...stored.packs },
          files: [...plan.kept, ...stored.pieces],
        },
        changed: stored.changed,
      };
    } catch (error) {
      proc.kill();
      const [errors] = await diagnostics;
      if (error instanceof ProcessOutputError || errors.status === "rejected") {
        throw error;
      }
      const said = errors.value.trim().split("\n").at(-1);
      throw said ? new Error(`${formatError(error)}: ${said}`, { cause: error }) : error;
    }
  }

  async #pieceList(key: string | undefined): Promise<PieceList | undefined> {
    if (key === undefined) {
      return undefined;
    }
    try {
      return await readPieceList(this.#files, key);
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "pieces_unreadable", key, error: formatError(error) }));
      return undefined;
    }
  }

  /** The objects of `backup` that no backup in `keeping` needs. */
  #objectsOf(
    folder: string,
    backup: Backup,
    list: PieceList | undefined,
    keeping: ReadonlyArray<PieceList | undefined>,
  ): Array<string> {
    const kept = new Set(keeping.flatMap((other) => packsOf(folder, other)));
    if (backup.files === undefined) {
      return [backup.r2Key];
    }
    // Without its list its packs stay until the agent's files are deleted.
    return [backup.r2Key, backup.files, ...packsOf(folder, list).filter((key) => !kept.has(key))];
  }

  #addLoose(object: Loose): void {
    const loose = this.#loose.get().filter(({ key }) => key !== object.key);
    this.#loose.set([...loose, object]);
  }

  /** Deletes `objects`, noted first so that the next backup finishes the job if this object is reset meanwhile. */
  async #deleteLoose(objects: Array<Loose>, keeping = new Set<string>()): Promise<void> {
    this.#loose.set(objects);
    const uploads = objects.filter(
      (item): item is Loose & { uploadId: string } => item.uploadId !== undefined,
    );
    if (uploads.length > 0) {
      await Promise.all(
        uploads.map(({ key, uploadId }) =>
          // R2 leaves an object whose upload was completed as it is.
          this.#files
            .resumeMultipartUpload(key, uploadId)
            .abort()
            .catch((error: unknown) => {
              // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
              console.log(
                JSON.stringify({ event: "upload_not_aborted", key, error: formatError(error) }),
              );
            }),
        ),
      );
    }
    const keys = objects.flatMap(({ key }) => (keeping.has(key) ? [] : [key]));
    const batches: Array<Array<string>> = [];
    for (let at = 0; at < keys.length; at += 1000) {
      batches.push(keys.slice(at, at + 1000));
    }
    if (batches.length > 0) {
      await Promise.all(batches.map((batch) => this.#files.delete(batch)));
    }
    this.#loose.set([]);
  }

  /** Aborts and deletes what a backup cut off left behind, keeping what `record` needs. */
  async #cleanUp(
    folder: string,
    record: WorkspaceSnapshotRecord | undefined,
    lists: ReadonlyArray<PieceList | undefined>,
  ): Promise<void> {
    const loose = this.#loose.get();
    if (loose.length === 0) {
      return;
    }
    const needed = new Set(
      [record?.r2Key, record?.files, record?.previous?.r2Key, record?.previous?.files].filter(
        (key) => key !== undefined,
      ),
    );
    const listed = [record?.files, record?.previous?.files].filter((key) => key !== undefined);
    const isKnown = lists.filter((list) => list !== undefined).length === listed.length;
    for (const key of lists.flatMap((list) => packsOf(folder, list))) {
      needed.add(key);
    }
    // Without a list a pack may be needed, so it stays until the agent's files are deleted.
    const unsure = new Set(
      isKnown
        ? []
        : loose.map(({ key }) => key).filter((key) => key.startsWith(`${folder}/pieces/`)),
    );
    await this.#deleteLoose(
      loose.filter(({ key }) => !needed.has(key)),
      unsure,
    );
  }

  /** Whether anything in `/workspace` was written, renamed or removed since the last backup began. */
  async #hasChanged(
    saved: WorkspaceSnapshotRecord | undefined,
    wholeMachine = false,
  ): Promise<boolean> {
    const { r2Key: key, base } = saved ?? {};
    if (key === undefined) {
      return true;
    }
    const check = workspaceChanges(
      packedOn(base),
      SAVED,
      this.#project.get() !== undefined,
      backupMark(key),
      wholeMachine,
    );
    const result = await this.#read(`bash <<'CHECK'
${check} && echo checked
CHECK`);
    return result !== "checked\n";
  }

  async #whileStopped<T>(change: () => Promise<T>): Promise<T | false> {
    this.#syncHost();
    if (this.#machine.running || this.#transition !== undefined || this.#saving !== undefined) {
      return false;
    }
    this.#host = transitionSandboxHost(this.#host, { kind: "beginMaintenance" });
    const changing = change();
    const settled = changing.then(
      () => {},
      () => {},
    );
    this.#transition = settled;
    try {
      return await changing;
    } finally {
      if (this.#transition === settled) {
        this.#transition = undefined;
      }
      this.#host = transitionSandboxHost(this.#host, { kind: "finishMaintenance" });
    }
  }

  /** Deletes the workspace's backups, and has the next container start without them; false while one runs. */
  deleteBackups(): Promise<boolean> {
    return this.#whileStopped(() => this.#deleteBackups());
  }

  async #deleteBackups(): Promise<boolean> {
    if (this.#machine.paused) {
      await this.#machine.destroy("its files were deleted");
    }
    const [saved, owner] = await Promise.all([this.#loadWorkspace(), this.#loadOwner()]);
    const folder = `workspaces/${owner}/${this.#agentId}`;
    const keys = new Set<string>([...backupKeys(folder), memoryKey(owner, this.#agentId)]);
    for (const key of [
      saved?.r2Key,
      saved?.files,
      saved?.previous?.r2Key,
      saved?.previous?.files,
    ]) {
      if (key !== undefined) {
        keys.add(key);
      }
    }
    await Promise.all(
      [`${folder}/backups/`, `${folder}/pieces/`].map(async (prefix) => {
        let cursor: string | undefined;
        do {
          const page = await this.#files.list({ prefix, ...(cursor !== undefined && { cursor }) });
          for (const { key } of page.objects) {
            keys.add(key);
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor !== undefined);
      }),
    );
    await this.#saveWorkspaceRecord(undefined);
    this.#writeWorkspaceSync({ kind: "clean" });
    const loose = this.#loose.get();
    await this.#deleteLoose([
      ...loose.filter(({ key }) => !keys.has(key)),
      ...[...keys].map((key) => loose.find((object) => object.key === key) ?? { key }),
    ]);
    if (saved !== undefined) {
      this.#tellAgent(
        `The files you had in ${SANDBOX_CWD} were deleted, as you had not worked for a while. What you pushed or sent is still there.`,
      );
    }
    return true;
  }

  /**
   * Deletes the backup before the latest, unless files changed while the latest was packed; false while the sandbox
   * runs, as its next backup would take the latest's place.
   */
  keepLatestBackup(): Promise<boolean> {
    return this.#whileStopped(() => this.#keepLatestBackup());
  }

  async #keepLatestBackup(): Promise<boolean> {
    const saved = await this.#loadWorkspace();
    if (saved?.previous === undefined || saved.changedWhilePacked) {
      return true;
    }
    const owner = await this.#loadOwner();
    const folder = `workspaces/${owner}/${this.#agentId}`;
    const { previous, ...latest } = saved;
    const [latestList, previousList] = await Promise.all(
      [latest.files, previous.files].map((key) => this.#pieceList(key)),
    );
    if (latest.files !== undefined && latestList === undefined) {
      return true;
    }
    await this.#cleanUp(folder, saved, [latestList, previousList]);
    const going = this.#objectsOf(folder, previous, previousList, [latestList]);
    const loose = going.map((key) => ({ key }));
    this.#loose.set(loose);
    await this.#saveWorkspaceRecord(latest);
    await this.#deleteLoose(loose);
    return true;
  }

  /** Has the next container start with the backup before the latest, which then takes that one's place. */
  async usePreviousBackup(): Promise<WorkspaceSnapshotRecord> {
    const record = await this.#whileStopped(() => this.#usePreviousBackup());
    if (record === false) {
      throw new Error("The sandbox is running. Stop it first.");
    }
    return record;
  }

  async #usePreviousBackup(): Promise<WorkspaceSnapshotRecord> {
    const saved = await this.#loadWorkspace();
    if (saved?.previous === undefined) {
      throw new Error("There is no earlier backup");
    }
    if (this.#machine.paused) {
      await this.#machine.destroy("using an earlier backup");
    }
    const record: WorkspaceSnapshotRecord = { image: saved.image, ...saved.previous };
    if (saved.r2Key !== undefined) {
      record.previous = backupOf({ ...saved, r2Key: saved.r2Key });
    }
    await this.#saveWorkspaceRecord(record);
    return record;
  }

  /** Empty for a container from before images were written down, whose snapshot then goes unused. */
  async #runningImage(): Promise<string> {
    const proc = await this.#machine.exec(["sh", "-c", `cat ${IMAGE} 2>/dev/null || true`]);
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exitCode]);
    return text.trim();
  }

  async #start(epoch: number, reason: WakeReason): Promise<void> {
    const isForScript = reason === "script";
    while (this.#transition !== undefined) {
      await this.#transition;
    }
    if (this.#host.phase === "retired" || epoch !== this.#host.epoch) {
      throw new Error("Sandbox was stopped while starting");
    }
    if (!isForScript) {
      this.#lastScript = undefined;
    } else if (this.#lastScript !== undefined || !this.#machine.running || this.#isRestoring()) {
      this.#lastScript = Symbol("script");
    }
    // A container still marked as being restored was cut off at it, for example by a deploy.
    if (!this.#machine.running || this.#isRestoring()) {
      const begun = Date.now();
      const startedAt = Math.max(begun, this.#lastAttempt + 1);
      this.#lastAttempt = startedAt;
      let stage: StartStage = "prepare";
      let from: SandboxStart["from"] | undefined;
      this.#host = transitionSandboxHost(this.#host, { kind: "beginStart" });
      this.#record({
        event: "sandbox_starting",
        startedAt,
        reason,
        instance: this.#machine.instance,
      });
      const startMachine = async (isReplacement: boolean): Promise<void> => {
        this.#projectInterrupted = false;
        this.#projectLaunch = undefined;
        this.#checkout = undefined;
        this.#setup = undefined;
        this.#loadedSecrets = undefined;
        const previousSync = this.#workspaceSyncPhase();
        const restoringPhase = beginWorkspaceRestore(previousSync);
        const hasLostWork = restoringPhase.hadUnsaved;
        // Before anyone waiting for this start can use the machine.
        this.#isTouched = false;
        this.#freezing = undefined;
        if (this.#machine.running || (this.#isRestoring() && this.#machine.paused)) {
          await this.#machine.destroy("its files were not restored");
        }
        const needsPreferred = this.#machine.memoryTier || this.managedNetwork;
        const [settings, owner, allowedDomains, preferred, saved] = await Promise.all([
          this.#usesSettings() || this.#profile.selected
            ? this.#loadSettings()
            : Promise.resolve(undefined),
          this.#loadOwner(),
          this.#loadAllowedDomains(),
          needsPreferred ? this.#size.preferred() : Promise.resolve(undefined),
          this.#loadWorkspace(),
        ]);
        if (settings) {
          this.#profile.select(settings.profile);
        }
        if (
          (!this.#machine.desktop && this.#profile.selected) ||
          (!this.managedNetwork && this.#project.get())
        ) {
          throw new Error("This machine cannot load a repository or Chrome profile");
        }
        this.#routingEnabled ||= settings !== undefined && settings.route !== "off";
        await Promise.all([
          this.#intercept(owner, allowedDomains, this.#routingEnabled),
          this.#awake(),
        ]);
        if (epoch !== this.#host.epoch) {
          return;
        }
        const image = this.#machine.image;
        const minimum = this.#machine.instance;
        let target = minimum;
        if (this.#machine.memoryTier) {
          if (preferred !== undefined && (!hasLostWork || !this.#machine.paused)) {
            target = within(preferredSize(preferred), this.#machine.sizes);
          }
          this.#running = minimum;
        } else {
          this.#running = startSize(minimum, preferred);
          target = this.#running;
        }
        const nextFolder = this.#nextFolder.get();
        this.#cpu = undefined;
        this.#startedAt = startedAt;
        this.#allocatedAt = Date.now();
        this.#oomKills = 0;
        this.noteActivity();
        this.#writeWorkspaceSync(restoringPhase);
        // A snapshot has the workspace where it was.
        const moves = nextFolder !== undefined && saved?.r2Key !== undefined;
        let snapshotFailure: string | undefined;
        const startFrom = async (id: string, check: () => Promise<number>) => {
          try {
            await this.#machine.start(this.#running, id);
            if ((await check()) !== 0) {
              throw new Error("Container snapshot failed readiness probe");
            }
            return true;
          } catch (error) {
            // Snapshot expired or unavailable: the caller drops its handle and falls back to the image.
            snapshotFailure = formatError(error);
            if (this.#machine.running) {
              await this.#machine.destroy("snapshot restore failed").catch(() => {});
            }
            return false;
          }
        };
        let restoredFromSnapshot = false;
        let restoreMs = 0;
        const snapshotUnused = whySnapshotUnused(saved, {
          canSnapshot: this.#machine.snapshot !== undefined,
          image,
          moves,
          profile: this.#profile.selected !== undefined,
        });
        if (
          this.#machine.snapshot !== undefined &&
          saved?.containerSnapshotId !== undefined &&
          saved.image === image &&
          !moves &&
          !this.#profile.selected
        ) {
          restoredFromSnapshot = await startFrom(saved.containerSnapshotId, async () => {
            await this.#runScript(MOUNT, {});
            const probe = await this.#machine.exec(["sh", "-c", `test ${SANDBOX_CWD} -ef .`], {
              cwd: this.#folder(),
            });
            return probe.exitCode;
          });
          if (!restoredFromSnapshot) {
            const { containerSnapshotId: _, ...cleared } = saved;
            await this.#saveWorkspaceRecord(cleared);
          }
        }
        // Before the secrets are loaded, so that a change of them meanwhile is noticed.
        const images =
          saved === undefined && this.#project.get() !== undefined
            ? await this.#project.images()
            : undefined;
        stage = "start";
        const resumed =
          !restoredFromSnapshot &&
          (await this.#machine.start(target).catch((error: unknown) => {
            if (this.#machine.paused) {
              this.#writeWorkspaceSync(previousSync);
            }
            throw error;
          })) === "resumed";
        from = resumed ? "memory" : restoredFromSnapshot ? "snapshot" : "image";
        stage = "network";
        const wait =
          this.#machine.networkProbe === undefined
            ? undefined
            : await this.#read(this.#machine.networkProbe).then(parseNetworkWait, () => undefined);
        // Nothing has run on it yet: commands, terminals and Chrome wait for the network too.
        if (wait?.network === "none" && !isReplacement) {
          this.#record({
            event: "sandbox_no_network",
            startedAt,
            reason,
            instance: this.#running,
            from,
            machineId: this.#machine.lastStart?.machineId,
            networkMs: wait.ms,
            ...(wait.fails !== undefined && { networkFails: wait.fails }),
          });
          await this.#machine.destroy("it got no network");
          return startMachine(true);
        }
        stage = "restore";
        let opened: ProjectImageSource | undefined;
        let projectImage: SandboxStart["projectImage"];
        if (!restoredFromSnapshot && !resumed) {
          if (nextFolder !== undefined) {
            this.#nextFolder.take(nextFolder);
          }
          await this.#linkFolder();
          const restoring = Date.now();
          if (saved?.r2Key !== undefined) {
            await this.#restoreWorkspace(backupOf({ ...saved, r2Key: saved.r2Key }));
            projectImage = saved.base && "layer";
          } else if (images?.image !== undefined) {
            opened = await this.#openNew(images.image);
            projectImage = opened ? "new" : "failed";
          }
          restoreMs = Date.now() - restoring;
        }
        stage = "profile";
        try {
          await this.#profile.restore();
        } catch (error) {
          await this.#machine.destroy("its Chrome profile could not be restored");
          throw error;
        }
        const { next: restoredSync, lostWork } = finishWorkspaceRestore(restoringPhase, resumed);
        this.#writeWorkspaceSync(restoredSync);
        await this.#restored(undefined);
        if (this.#project.get() !== undefined) {
          // The last machine may not have had it; only this one's clone knows about this one.
          await this.#project.checkedOut(true);
        }
        if (lostWork) {
          this.#tellAgent(replacedNotice(saved, restoredFromSnapshot));
        }
        const isKeeping = images !== undefined;
        stage = "launch";
        const launching = Date.now();
        const hardware = this.#read(READ_HARDWARE)
          .then(parseHardware)
          .catch(() => ({}));
        await this.#launch(isKeeping);
        const attempt = {
          startedAt,
          instance: this.#running,
          reason,
          from,
          machineId: this.#machine.lastStart?.machineId,
        };
        this.#record({
          event: "sandbox_started",
          ...attempt,
          ...(preferred && { preferred }),
          ...(this.#machine.memoryTier
            ? { vcpu: this.#machine.memoryTier.vcpu, memoryMib: this.#machine.memoryTier.memoryMib }
            : preferred && adaptive(this.#running) && allocation(this.#running)),
          ...(await hardware),
          hasBackup: saved?.r2Key !== undefined,
          ...(projectImage !== undefined && { projectImage }),
          ...(snapshotUnused !== undefined && { snapshotUnused }),
          ...(snapshotFailure !== undefined && { snapshotFailure }),
          totalMs: Date.now() - begun,
          restoreMs,
          launchMs: Date.now() - launching,
        });
        this.#watch();
        if (isKeeping) {
          void this.#makeImage(images.generation, opened);
        }
        const reused = this.#projectLaunch === "reused";
        const project =
          this.#project.get() === undefined
            ? Promise.resolve({ failed: false, projectMs: undefined })
            : this.#awaitProject().then(
                (problem) => ({
                  failed: !reused && Boolean(problem),
                  projectMs: Date.now() - begun,
                }),
                () => ({ failed: true, projectMs: Date.now() - begun }),
              );
        void project.then(({ failed, projectMs }) => {
          const totalMs = Date.now() - begun;
          if (failed) {
            this.#record({ event: "sandbox_failed", ...attempt, stage: "project", totalMs });
            return;
          }
          this.#record({
            event: "sandbox_ready",
            ...attempt,
            totalMs,
            networkMs: wait?.ms,
            ...(wait?.network !== undefined && { network: wait.network }),
            ...(isReplacement && { replaced: true }),
            ...(wait?.fails !== undefined && { networkFails: wait.fails }),
            projectMs,
          });
        });
        if (!isForScript) {
          this.#markUnsaved();
        }
      };
      const run = startMachine(false)
        .then(() => {
          this.#host = transitionSandboxHost(this.#host, { kind: "finishStart" });
        })
        .catch((error: unknown) => {
          this.#host = transitionSandboxHost(this.#host, { kind: "failStart" });
          const remote = stage === "prepare" ? undefined : this.#machine.lastStart;
          this.#record({
            event: "sandbox_failed",
            startedAt,
            reason,
            instance: this.#running,
            stage,
            from: from ?? remote?.from ?? (stage === "start" ? "image" : undefined),
            machineId: remote?.machineId,
            totalMs: Date.now() - begun,
          });
          throw error;
        });
      this.#transition = run;
      try {
        await run;
      } finally {
        if (this.#transition === run) {
          this.#transition = undefined;
        }
      }
    }
    if (epoch !== this.#host.epoch) {
      throw new Error("Sandbox was stopped while starting");
    }
    // The object may have restarted, or failed, between the container's start and this.
    if (this.#projectLaunch === undefined) {
      if (this.#machine.network === "proxy") {
        await this.#intercept(await this.#loadOwner(), await this.#loadAllowedDomains(), false);
      }
      await this.#launch();
    }
    await this.#machine.setInactivityTimeout(this.#inactivityMs);
    this.noteActivity();
  }

  /** Records a machine that ends by itself, which its next user would only notice by what is missing. */
  #watch(): void {
    const machine = Symbol();
    this.#watched = machine;
    void this.#machine
      .monitor?.()
      .then(() => "it exited", formatError)
      .then((reason) => {
        if (this.#watched === machine && !this.#machine.running) {
          this.#watched = undefined;
          this.#record({
            event: "sandbox_stopped",
            instance: this.#running,
            ...this.#allocation(),
            why: "lost",
            reason,
          });
        }
      });
  }

  #rememberActivity(): void {
    const activity = {
      startedAt: this.#startedAt,
      allocatedAt: this.#allocatedAt,
      workedAt: this.#workedAt,
      oomKills: this.#oomKills,
      agentWorkedAt: this.#agentWorkedAt,
      seenAt: this.#seenAt,
      shellUntil: this.#shellUntil,
      cpu: this.#cpu,
      instance: this.#running,
    };
    if (this.#keptActivity === undefined || !isNearly(this.#keptActivity, activity)) {
      this.#keptActivity = activity;
      this.#keepActivity(activity);
    }
  }

  /** The agent, or a program it started, works in the machine. */
  noteActivity(): void {
    this.#agentWorkedAt = Date.now();
    this.#touchMachine(this.#agentWorkedAt);
  }

  #touchMachine(at: number): void {
    this.#workedAt = at;
    this.#rememberActivity();
    this.#profile.active(this.#inactivityMs);
  }

  /** Its owner uses the machine, or talks to its agent. */
  noteInteraction(): void {
    this.#seenAt = Date.now();
    this.#touchMachine(this.#seenAt);
  }

  /** Cloudflare's own timer, for when the object is gone: it counts any message, a client's keepalive too. */
  get #inactivityMs(): number {
    return longestSleep(this.#sleep()) * MINUTE_MS;
  }

  /** Has a machine that runs follow what `sleep` says now. */
  async followSleep(): Promise<void> {
    if (this.#machine.running) {
      await this.#machine.setInactivityTimeout(this.#inactivityMs);
    }
  }

  /** When the machine may stop if nothing happens before then. */
  get restsAt(): number {
    const { quiet, used } = this.#sleep();
    return Math.max(this.#workedAt + quiet * MINUTE_MS, this.#seenAt + used * MINUTE_MS);
  }

  /** Stops the machine once nobody has worked on it or used it for a while, after saving it; when to call again, if ever. */
  async rest(): Promise<number | undefined> {
    this.#heldBy = undefined;
    this.#heldMemory = {};
    const again = await this.#restOnce();
    if (
      again !== undefined &&
      this.#machine.renewAt !== undefined &&
      this.#machine.renewAt <= Date.now()
    ) {
      await this.#machine.setInactivityTimeout(this.#inactivityMs);
    }
    // agent-default (not a user rule): 2026-12-29 — say what holds a machine up, at most every 10 minutes, once it has
    // been up 30 minutes past the agent's last work.
    if (
      again !== undefined &&
      Date.now() > this.#agentWorkedAt + 30 * MINUTE_MS &&
      Date.now() > this.#heldLoggedAt + 10 * MINUTE_MS
    ) {
      this.#heldLoggedAt = Date.now();
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "sandbox_held",
          agentId: this.#agentId,
          why: this.#heldBy,
          ...this.#heldMemory,
          workedMinutesAgo: Math.round((Date.now() - this.#agentWorkedAt) / MINUTE_MS),
          seenMinutesAgo: Math.round((Date.now() - this.#seenAt) / MINUTE_MS),
        }),
      );
    }
    return again === undefined ? undefined : Math.min(again, this.#machine.renewAt ?? again);
  }

  #probe() {
    const signal = AbortSignal.timeout(PROBE_MS);
    return inTime(this.#read(READ_LEFT, signal), PROBE_MS)
      .then((read) => {
        if (read === undefined) {
          throw new Error(`no answer in ${PROBE_MS / 1000} s`);
        }
        return read.value;
      })
      .catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(
          JSON.stringify({
            event: "sandbox_probe_failed",
            agentId: this.#agentId,
            error: formatError(error),
          }),
        );
        return undefined;
      });
  }

  async #restOnce(): Promise<number | undefined> {
    if (this.#transition !== undefined) {
      this.#heldBy = "transition";
      return Date.now() + BUSY_LOOK_MS;
    }
    if (!this.#machine.running) {
      return undefined;
    }
    if (this.#isRestoring()) {
      return this.#destroy("its files were not restored", "idle");
    }
    if (this.#stopping > 0) {
      this.#heldBy = "stopping for its agent";
      return Date.now() + BUSY_LOOK_MS;
    }
    if (this.#active > 0 || this.#waiting > 0) {
      this.#heldBy = `calls active=${this.#active} waiting=${this.#waiting}`;
      this.noteActivity();
      return Date.now() + BUSY_LOOK_MS;
    }
    if (Date.now() < this.restsAt) {
      this.#heldBy =
        this.#seenAt + this.#sleep().used * MINUTE_MS >
        this.#workedAt + this.#sleep().quiet * MINUTE_MS
          ? "owner"
          : "quiet";
      return this.restsAt;
    }
    const worked = this.#workedAt;
    const left = await this.#probe();
    // agent-default (not a user rule): 2026-12-28 — retry an unavailable probe until the platform inactivity deadline.
    if (left === undefined && Date.now() < this.#workedAt + this.#inactivityMs) {
      this.#heldBy = "probe failed";
      return Date.now() + BUSY_LOOK_MS;
    }
    const used = cpuOf(left ?? "");
    const before = this.#cpu;
    const oomKills = counter(left ?? "", "oom_kill");
    this.#heldMemory = {
      oomKills,
      fileRefaults: counter(left ?? "", "workingset_refault_file"),
      directScans: counter(left ?? "", "pgscan_direct"),
    };
    const newKill =
      before?.oomKills !== undefined &&
      before.at > worked &&
      oomKills !== undefined &&
      oomKills > before.oomKills;
    this.#cpu = used === undefined ? undefined : { at: Date.now(), used, oomKills, newKill };
    this.#rememberActivity();
    const isBusyByItself =
      left?.includes("programs") &&
      used !== undefined &&
      before !== undefined &&
      Date.now() > before.at &&
      (used - before.used) / 1000 / (Date.now() - before.at) > WORKING_CPU_SHARE;
    if (left?.split("\n").includes("working")) {
      // What runs may need the network, which nobody else asks for while the agent waits.
      await this.#machine.ensureNetwork?.().catch(() => {});
      this.#heldBy = "command or script running";
      this.noteActivity();
      return Date.now() + BUSY_LOOK_MS;
    }
    // agent-default (not a user rule): 2026-12-30 — new kernel kills in consecutive unattended intervals distinguish a loop from one failed batch.
    const repeatedKills = isBusyByItself && newKill && before?.newKill && !this.#machine.pause;
    if (isBusyByItself && !repeatedKills && Date.now() < this.#workedAt + BUSY_HOLD_MS) {
      this.#heldBy = "busy programs";
      this.#profile.active(this.#inactivityMs);
      return Date.now() + BUSY_LOOK_MS;
    }
    const seen = this.#seenAt;
    const marks = this.#marks;
    const due =
      left?.includes("programs") && !this.#machine.pause
        ? Math.max(this.#workedAt + this.#sleep().programs * MINUTE_MS, this.restsAt)
        : this.restsAt;
    if (Date.now() < due) {
      this.#heldBy = "programs";
      return due;
    }
    if (
      !this.#machine.pause &&
      left?.includes("programs") &&
      used !== undefined &&
      before === undefined
    ) {
      return Date.now() + BUSY_LOOK_MS;
    }
    await this.#profile.saveWithWarning(true);
    if (repeatedKills) {
      const backup = await this.saveWorkspace().catch(() => undefined);
      const after = await this.#probe();
      if (
        !backup ||
        backup.changedWhilePacked ||
        this.dirty ||
        after === undefined ||
        after.split("\n").includes("working")
      ) {
        return Date.now() + BUSY_LOOK_MS;
      }
    } else if (this.dirty || (await this.#lacksSnapshot())) {
      await this.saveWorkspace().catch(() => {});
    }
    // Someone may have come meanwhile.
    const isBack = this.#workedAt !== worked || this.#seenAt !== seen;
    if (
      isBack ||
      this.#marks !== marks ||
      this.#active > 0 ||
      this.#waiting > 0 ||
      this.#transition !== undefined
    ) {
      this.#heldBy = "came back while saving";
      return Math.max(this.restsAt, Date.now() + BUSY_LOOK_MS);
    }
    if (repeatedKills) {
      await this.#destroy("repeated out-of-memory kills during background work", "idle");
      this.#tellAgent(
        `The kernel repeatedly killed background processes for lack of memory. I saved ${SANDBOX_CWD} and stopped the sandbox. Check the output before rerunning the job.`,
      );
      return undefined;
    }
    return this.#destroy("nobody worked on it for a while", "idle");
  }

  async #destroy(reason: string, why: "idle" | "scripts" | "asked"): Promise<undefined> {
    this.#host = transitionSandboxHost(this.#host, {
      kind: "beginDestroy",
      bumpEpoch: why !== "scripts",
    });
    if (why !== "scripts") {
      this.terminal.end();
      this.#disconnect();
    }
    const going = (async () => {
      if (this.#transition !== undefined) {
        await this.#transition.catch(() => {});
      }
      if (this.#machine.running) {
        this.#watched = undefined;
        if (why !== "asked" && !this.#isRestoring() && this.#machine.pause) {
          await this.#machine.pause();
        } else {
          await this.#machine.destroy(reason);
        }
        this.#record({
          event: "sandbox_stopped",
          instance: this.#running,
          ...this.#allocation(),
          why,
        });
        this.#cpu = undefined;
      } else if (why === "asked" && this.#machine.paused) {
        await this.#machine.destroy(reason);
      }
      if (!this.#machine.running) {
        clearTimeout(this.#routine);
        this.#routine = undefined;
      }
    })();
    this.#transition = going;
    try {
      await going;
    } finally {
      if (this.#transition === going) {
        this.#transition = undefined;
      }
      this.#host = transitionSandboxHost(this.#host, { kind: "finishDestroy" });
    }
    return undefined;
  }

  /** Starts the machine ahead of the agent's first command, as its project may take a while to set up. */
  async prepare(): Promise<void> {
    await this.#start(this.#host.epoch, "prepare");
  }

  #launch(isShared = false): Promise<void> {
    this.#launching ??= (async () => {
      await this.#refreshSecrets();
      this.#projectLaunch = await this.#startProject(isShared);
    })().finally(() => {
      this.#launching = undefined;
    });
    return this.#launching;
  }

  /** Starts the machine, if need be, for something that may use the agent's code and secrets as they are now. */
  async #enter(reason: WakeReason): Promise<void> {
    await this.#start(this.#host.epoch, reason);
    let checkoutWait: Promise<void> | undefined;
    if (this.#project.get() !== undefined) {
      if (!this.#checkout) {
        const checkout = this.#readProject(READ_CHECKOUT).then((result) =>
          this.#project.checkedOut(result === ""),
        );
        this.#checkout = checkout;
        void checkout.catch(() => {
          if (this.#checkout === checkout) {
            this.#checkout = undefined;
          }
        });
      }
      checkoutWait = this.#checkout;
    }
    await Promise.all([checkoutWait, this.#refreshSecrets()]);
  }

  async #readProject(command: typeof READ_CHECKOUT | typeof AWAIT_PROJECT): Promise<string> {
    if (this.#projectInterrupted) {
      await this.#machine.ensureNetwork?.();
      const marker = command === READ_CHECKOUT ? "cloned" : "result";
      const proc = await this.#machine.exec(["sh", "-c", `cat /run/project/${marker}`]);
      const { exitCode, stdout } = await proc.output();
      if (exitCode !== 0) {
        throw new Error(
          "Project preparation is still pending after a guest network disconnect. See /run/project/log.",
        );
      }
      return new TextDecoder().decode(stdout);
    }
    const signal = this.#machine.networkFailure;
    if (!signal) {
      return this.#read(command);
    }
    const interrupted = Promise.withResolvers<never>();
    const stop = () => interrupted.reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    try {
      signal.throwIfAborted();
      return await Promise.race([this.#read(command, signal), interrupted.promise]);
    } catch (error) {
      if (signal.aborted) {
        this.#projectInterrupted = true;
        throw new Error(
          "Project preparation interrupted by a guest network disconnect. See /run/project/log.",
          { cause: error },
        );
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  #awaitProject(): Promise<string> {
    if (!this.#setup) {
      const setup = this.#readProject(AWAIT_PROJECT);
      this.#setup = setup;
      void setup.catch(() => {
        if (this.#setup === setup) {
          this.#setup = undefined;
        }
      });
    }
    return this.#setup;
  }

  /** Has the next tool not wait to hear whether the secrets changed: asks while the model still writes the call. */
  expectTools(): void {
    this.#nextSecrets =
      this.managedNetwork && this.#loadedSecrets !== undefined ? this.#askSecrets() : undefined;
  }

  /** Without an answer the machine asks for itself, and has none if it gets none either. */
  #askSecrets(): Promise<string | undefined> {
    return this.#secrets().catch(() => undefined);
  }

  /** One at a time, as tools that run side by side all ask for it. */
  #refreshSecrets(asked?: Promise<string | undefined>): Promise<void> {
    this.#loading ??= this.#loadSecrets(asked).finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async #loadSecrets(asked?: Promise<string | undefined>): Promise<void> {
    if (!this.managedNetwork) {
      return;
    }
    await this.#machine.ensureNetwork?.();
    const version = await (asked ?? this.#askSecrets());
    if (version !== undefined && version === this.#loadedSecrets) {
      return;
    }
    const hadSecrets = this.#loadedSecrets;
    this.#loadedSecrets = undefined;
    const proc = await this.#machine.exec(["sh", "-c", LOAD_ENVIRONMENT]);
    const { stderr, exitCode } = await proc.output();
    if (exitCode === 0) {
      this.#loadedSecrets = version;
    } else if (version !== "" || hadSecrets) {
      const reason = new TextDecoder().decode(stderr).trim().split("\n").at(-1);
      this.#tellAgent(
        `Loading the secrets for your environment failed, so commands have none of them until it works. It is tried again before each command. ${reason}`,
      );
    }
  }

  /** Resolves once the machine is up with its files, and its project set up or that failed. */
  async ready(options?: { refreshSecrets?: boolean }): Promise<void> {
    this.#waiting++;
    try {
      const host = this.#syncHost();
      const refreshSecrets = options?.refreshSecrets ?? true;
      const asked = refreshSecrets ? this.#nextSecrets : undefined;
      if (refreshSecrets) {
        this.#nextSecrets = undefined;
      }
      if (
        this.#transition === undefined &&
        host.phase === "running" &&
        host.prepared &&
        !this.#isRestoring()
      ) {
        if (refreshSecrets) {
          await this.#refreshSecrets(asked);
        } else if (this.managedNetwork) {
          await this.#machine.ensureNetwork?.();
        }
        this.noteActivity();
        return;
      }
      await this.#enter("tools");
      if (this.#project.get() !== undefined) {
        const result = await this.#awaitProject();
        const problem =
          result && this.#projectLaunch === "reused" ? `Earlier attempt: ${result}` : result;
        if (!this.#host.prepared) {
          this.#project.prepared(problem);
        }
        if (problem && !this.#host.prepared) {
          this.#tellAgent(`Project preparation: ${problem}. See /run/project/log.`);
        }
      }
      this.#syncHost();
      this.#host = transitionSandboxHost(this.#host, { kind: "markPrepared" });
    } finally {
      this.#waiting--;
      this.#touch();
    }
  }

  async #runScript(script: string, env: Record<string, string>): Promise<string> {
    const proc = await this.#machine.exec(["bash", "-c", script], { cwd: "/", env });
    const { stdout, stderr, exitCode } = await proc.output();
    if (exitCode !== 0) {
      throw new Error(lastLines(stderr) || `exit ${exitCode}`);
    }
    return new TextDecoder().decode(stdout).trim();
  }

  /** Puts the workspace together from a project image and a layer: an empty one for a new agent, or what `fill` writes. */
  async #openImage(image: ProjectImage, isNew: boolean, fill?: () => Promise<void>): Promise<void> {
    await this.#runScript(PREPARE_LAYER, {});
    const parts = await Promise.allSettled([this.#fetchImage(image), fill?.()]);
    const failed = parts.find((part) => part.status === "rejected");
    if (failed !== undefined) {
      throw failed.reason;
    }
    await this.#runScript(OPEN_IMAGE, {
      FOLDER: this.#folder(),
      IMAGE: JSON.stringify(image),
      COMMIT: image.commit,
      PLATFORM: image.platform,
      OUTSIDE: image.outside ?? "",
      NEW: isNew ? `the project's image at ${image.commit}` : "",
    });
  }

  async #fetchImage({ id, size }: ProjectImage): Promise<void> {
    if (this.#machine.stageFile !== undefined) {
      const key = projectImageKey(await this.#loadOwner(), id);
      await this.#machine.stageFile(IMAGE_FILE, {
        size,
        read: async (offset, length) => {
          const object = await this.#files.get(key, { range: { offset, length } });
          if (object === null) {
            throw new Error("The project's image is missing from R2");
          }
          return object.body;
        },
      });
      return;
    }
    await this.#machine.ensureNetwork?.();
    const url = `https://${ENVIRONMENT_HOST}/project-image/${id}`;
    const proc = await this.#machine.exec(
      ["python3", "-I", "-c", fetchFile, url, String(size), IMAGE_FILE, CA],
      { cwd: "/" },
    );
    const { stderr, exitCode } = await proc.output();
    if (exitCode !== 0) {
      throw new Error(`Fetching the project's image failed: ${lastLines(stderr)}`);
    }
  }

  /**
   * Keeps the workspace for the project's next agents, right after it was prepared. Whatever anyone writes from then on
   * goes in a layer above it, so the agent goes on while the image is made.
   */
  async #makeImage(generation: number, from: ProjectImageSource | undefined): Promise<void> {
    const begunAt = Date.now();
    const awake = setInterval(() => void this.#keepAlive().catch(() => {}), KEEP_ALIVE_MS);
    try {
      const [commit, outside] = (await this.#read(AWAIT_HELD)).trim().split("\n");
      if (!commit) {
        return;
      }
      // Setup would run on top of another such image again.
      if (outside && from?.outside) {
        await this.#read(RELEASE);
        return;
      }
      const id = crypto.randomUUID();
      const freezing = this.#freeze(id);
      this.#freezing = freezing.then(
        () => {},
        () => {},
      );
      const platform = await freezing;
      if (platform === undefined) {
        return;
      }
      const packing = Date.now();
      const [owner, tools] = await Promise.all([this.#loadOwner(), this.#project.imageTools()]);
      if (!tools.ok || tools.body === null) {
        throw new Error("Missing the tools that make an image");
      }
      const key = projectImageKey(owner, id);
      const proc = await this.#machine.exec(["bash", "-c", PACK_IMAGE], {
        cwd: "/",
        env: { ID: id },
        stdin: tools.body,
        largeOutput: true,
      });
      if (proc.stdout === null || proc.stderr === null) {
        proc.kill();
        throw new Error("Container exec did not expose the image's streams");
      }
      const size = await uploadArchive(
        this.#files,
        key,
        owner,
        this.#agentId,
        proc.stdout,
        verifyArchive(proc.stderr, proc.exitCode),
        () => {},
      );
      const image = { id, size, commit, platform, ...(outside && { outside }) };
      const source = { begunAt: from?.begunAt ?? begunAt, savedAt: Date.now() };
      const isKept = await this.#project.keepImage({ ...image, ...source }, generation);
      if (isKept) {
        await this.#runScript(REBASE, { ID: id, IMAGE: JSON.stringify(image) });
      } else {
        await this.#files.delete([key]);
      }
      this.#record({
        event: "sandbox_image",
        instance: this.#running,
        imageMs: Date.now() - packing,
        imageBytes: size,
        isKept,
        ...(outside && { outside }),
      });
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "project_image_failed",
          agentId: this.#agentId,
          error: formatError(error),
        }),
      );
    } finally {
      clearInterval(awake);
    }
  }

  /** The machine's platform, or undefined when someone was on the machine while its project was prepared. */
  async #freeze(id: string): Promise<string | undefined> {
    try {
      return this.#isTouched
        ? undefined
        : await this.#runScript(FREEZE, { FOLDER: this.#folder(), ID: id });
    } finally {
      await this.#read(RELEASE).catch(() => {});
    }
  }

  async #startProject(isShared: boolean): Promise<"started" | "reused"> {
    const project = this.#project.get();
    if (project === undefined) {
      return "started";
    }
    const proc = await this.#machine.exec(["sh", "-c", startProject(READY)], {
      cwd: "/",
      env: {
        ...this.#shellEnv,
        ...projectEnv(project),
        PROJECT_HOLD: String(isShared ? HOLD_SECONDS : 0),
      },
    });
    const { exitCode, stdout } = await proc.output();
    if (exitCode !== 0) {
      throw new Error(`Could not start preparing ${project.repo}`);
    }
    return new TextDecoder().decode(stdout).trim() === "reused" ? "reused" : "started";
  }

  /** Makes the folder a workspace moves to lead to it until it has moved. */
  async #linkNextFolder(): Promise<void> {
    const next = this.#nextFolder.get();
    if (next === undefined) {
      return;
    }
    const link = `mkdir -p "$(dirname '${next}')" && ln -sfn ${SANDBOX_CWD} '${next}'`;
    const proc = await this.#machine.exec(["sh", "-c", link], { cwd: "/" });
    if ((await proc.exitCode) !== 0) {
      throw new Error(`Could not link the sandbox's folder ${next}`);
    }
  }

  async #linkFolder(): Promise<void> {
    const folder = this.#folder();
    if (folder === SANDBOX_CWD) {
      return;
    }
    const link = `[ -L ${SANDBOX_CWD} ] || { mkdir -p '${folder}' && rmdir ${SANDBOX_CWD} && ln -s '${folder}' ${SANDBOX_CWD}; }`;
    const proc = await this.#machine.exec(["sh", "-c", link], { cwd: "/" });
    if ((await proc.exitCode) !== 0) {
      throw new Error(`Could not make the sandbox's folder ${folder}`);
    }
  }

  /** Runs a command on input that the machine takes in parallel, much faster there than one stream. */
  async #runOnStaged(command: Array<string>, cwd: string, source: RangeSource): Promise<void> {
    const path = `/var/tmp/restore-${crypto.randomUUID()}`;
    try {
      await this.#machine.stageFile?.(path, source);
      const proc = await this.#machine.exec(["sh", "-ec", RUN_ON_STAGED, path, ...command], {
        cwd,
      });
      const { stderr, exitCode } = await proc.output();
      if (exitCode !== 0) {
        throw new Error(lastLines(stderr));
      }
    } catch (error) {
      await this.#machine
        .exec(["rm", "-f", path])
        .then((proc) => proc.exitCode)
        .catch(() => {});
      throw error;
    }
  }

  async #unpackArchive(key: string, into: string): Promise<void> {
    const command = ["bash", "-c", unpack(into)];
    if (this.#machine.stageFile) {
      const archive = await this.#files.head(key);
      if (archive === null) {
        throw new Error("it is missing from R2");
      }
      await this.#runOnStaged(command, "/", {
        size: archive.size,
        read: async (offset, length) => {
          const object = await this.#files.get(key, { range: { offset, length } });
          if (object === null) {
            throw new Error("it is missing from R2");
          }
          return object.body;
        },
      });
      return;
    }
    const object = await this.#files.get(key);
    if (object === null) {
      throw new Error("it is missing from R2");
    }
    const proc = await this.#machine.exec(command, { stdin: object.body });
    const { stderr, exitCode } = await proc.output();
    if (exitCode !== 0) {
      throw new Error(lastLines(stderr));
    }
  }

  async #restorePieces(key: string, into: string): Promise<void> {
    const list = await readPieceList(this.#files, key);
    const folder = key.slice(0, key.lastIndexOf("/backups/"));
    const command = [
      "bash",
      "-c",
      'if [ -x /usr/local/bin/workspace-files ]; then exec /usr/local/bin/workspace-files "$2" "$3"; else exec python3 -I -c "$1" "$2" "$3"; fi',
      "bash",
      workspaceFiles,
      "write",
      PIECES_CACHE,
    ];
    if (this.#machine.stageFile) {
      await this.#runOnStaged(command, into, piecesSource(this.#files, folder, list));
      return;
    }
    const { stream, sent, stop } = piecesStream(this.#files, folder, list);
    const proc = await this.#machine.exec(command, { stdin: stream, cwd: into });
    const { stderr, exitCode } = await proc.output();
    if (exitCode !== 0) {
      stop();
    }
    const failure = await sent.then(
      () => undefined,
      (error: unknown) => error,
    );
    if (failure !== undefined) {
      throw failure instanceof Error ? failure : new Error(String(failure));
    }
    if (exitCode !== 0) {
      throw new Error(lastLines(stderr));
    }
  }

  /** Undefined when it can't be opened, as setup then prepares the workspace. */
  async #openNew(image: KeptProjectImage): Promise<ProjectImageSource | undefined> {
    try {
      await this.#openImage(image, true);
      return image;
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "project_image_unopened",
          agentId: this.#agentId,
          error: formatError(error),
        }),
      );
      await this.#runScript(PREPARE_LAYER, {});
      return undefined;
    }
  }

  /** Leaves no container behind when it fails, as an agent would work in an empty folder and back that up. */
  async #restoreWorkspace(backup: Backup): Promise<void> {
    const { folder } = packedOn(backup.base);
    const fill = async () => {
      await this.#unpackArchive(backup.r2Key, folder);
      if (backup.files !== undefined) {
        await this.#restorePieces(backup.files, folder);
      }
    };
    let reason = "";
    for (let tries = 0; tries < RESTORE_TRIES; tries++) {
      try {
        await (backup.base === undefined ? fill() : this.#openImage(backup.base, false, fill));
        return;
      } catch (error) {
        reason = formatError(error);
      }
    }
    await this.#machine.destroy("its files could not be restored");
    const problem = `The files saved at ${new Date(backup.savedAt).toISOString()} could not be restored, so the sandbox was not started. The backup is untouched. ${reason}`;
    await this.#restored(problem);
    throw new Error(problem);
  }

  /** Mounts the published store for the first kb command on a running machine. */
  loadKnowledgeBase(): Promise<boolean> {
    if (!this.#machine.running) {
      return Promise.resolve(false);
    }
    if (!this.#loadingKb) {
      const begun = Date.now();
      this.#loadingKb = this.#loadKb()
        .then((bytes) => {
          this.#record({
            event: "sandbox_kb",
            instance: this.#running,
            kbMs: Date.now() - begun,
            kbBytes: bytes,
          });
          return bytes !== undefined;
        })
        .finally(() => {
          this.#loadingKb = undefined;
        });
    }
    return this.#loadingKb;
  }

  /** The bytes it downloaded, none when the machine had what was published; undefined if it failed. */
  async #loadKb(): Promise<number | undefined> {
    if (!this.managedNetwork) {
      return;
    }
    const published = (await this.#kb.head(KB_OBJECT)) ?? (await this.#kb.head(KB_TARBALL));
    if (published === null) {
      await this.#failKb("no snapshot published");
      return undefined;
    }
    const reuse = await this.#machine.exec(["sh", "-c", KB_REUSE, "kb", published.etag]);
    if ((await reuse.exitCode) === 0) {
      return 0;
    }
    if (published.key === KB_OBJECT && this.#machine.stageFile) {
      const path = `${KB}/stage-${crypto.randomUUID()}.sqfs`;
      try {
        await this.#machine.stageFile(path, {
          size: published.size,
          read: async (offset, length) => {
            const object = await this.#kb.get(published.key, {
              range: { offset, length },
              onlyIf: { etagMatches: published.etag },
            });
            if (!object || !("body" in object)) {
              throw new Error("The published KB changed during download");
            }
            return object.body;
          },
        });
        const load = await this.#machine.exec([
          "sh",
          "-c",
          KB_REPLACE,
          "kb",
          published.etag,
          String(published.size),
          path,
        ]);
        if ((await load.exitCode) !== 0) {
          throw new Error("KB mount failed");
        }
        return published.size;
      } catch {
        const cleanup = await this.#machine.exec(["rm", "-f", path]);
        await cleanup.exitCode;
        await this.#failKb("downloading or mounting the snapshot failed");
        return undefined;
      }
    }
    if (published.key === KB_OBJECT && typeof published.size === "number" && published.size > 0) {
      const path = `${KB}/stage-${crypto.randomUUID()}.sqfs`;
      try {
        await this.#machine.ensureNetwork?.();
        const url = `https://${ENVIRONMENT_HOST}/knowledge-base-image`;
        const fetched = await this.#machine.exec(
          [
            "sh",
            "-c",
            'mkdir -p "$1" && exec python3 -I -c "$2" "$3" "$4" "$5" "$6"',
            "kb-fetch",
            KB,
            fetchFile,
            url,
            String(published.size),
            path,
            CA,
          ],
          { cwd: "/" },
        );
        const { exitCode } = await fetched.output();
        if (exitCode !== 0) {
          throw new Error("KB parallel download failed");
        }
        const current = await this.#kb.head(KB_OBJECT);
        if (current?.etag !== published.etag) {
          throw new Error("The published KB changed during download");
        }
        const load = await this.#machine.exec([
          "sh",
          "-c",
          KB_REPLACE,
          "kb",
          published.etag,
          String(published.size),
          path,
        ]);
        if ((await load.exitCode) !== 0) {
          throw new Error("KB mount failed");
        }
        return published.size;
      } catch {
        const cleanup = await this.#machine.exec(["rm", "-f", path]);
        await cleanup.exitCode;
      }
    }
    const object = await this.#kb.get(published.key);
    if (object === null) {
      await this.#failKb("no snapshot published");
      return undefined;
    }
    const load = await this.#machine.exec(
      [
        "sh",
        "-c",
        object.key === KB_OBJECT ? KB_REPLACE : KB_UNPACK,
        "kb",
        object.etag,
        String(object.size),
      ],
      { stdin: object.body },
    );
    if ((await load.exitCode) !== 0) {
      await this.#failKb("loading it failed");
      return undefined;
    }
    return object.size;
  }

  async #failKb(reason: string): Promise<void> {
    const proc = await this.#machine.exec([
      "sh",
      "-c",
      `mkdir -p ${KB} && echo "$1" > ${KB}/.failed`,
      "kb",
      reason,
    ]);
    await proc.exitCode;
  }

  async #open(epoch: number, token: string, events: TransportEvents): Promise<Transport> {
    await this.#start(epoch, "tools");
    await this.#beginWriting();
    return this.#daemon(token, events);
  }

  async #daemon(
    token: string,
    events: TransportEvents,
    drain?: () => Promise<void>,
  ): Promise<Transport> {
    const serve = `${AWAIT_READY}; exec ${PI_ENV} serve --token ${token}`;
    const process = await this.#machine.exec(["sh", "-c", serve], {
      stdin: "pipe",
      cwd: SANDBOX_CWD,
      env: { HOME: "/root", LANG: "C.UTF-8" },
    });
    if (process.stdin === null || process.stdout === null || process.stderr === null) {
      throw new Error("Container exec did not expose stdio streams");
    }
    const input = frameWriter(process.stdin, () => events.end("pi-env stdin closed"));
    const failed = (error: unknown) => events.end(`pi-env failed: ${formatError(error)}`);
    void pump(process.stdout, (chunk) => events.data(chunk), drain).then(
      () => events.end("pi-env stdout closed"),
      failed,
    );
    void pump(process.stderr, (chunk) => events.log(new TextDecoder().decode(chunk))).catch(failed);
    void process.exitCode.then((code) => events.end(`pi-env exited with code ${code}`), failed);
    return {
      write: (bytes) => input.write(bytes),
      close: () => {
        void input.close().catch(() => {});
        process.kill();
      },
    };
  }
}

async function pump(
  stream: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
  drain?: () => Promise<void>,
): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    onChunk(value);
    if (drain !== undefined) {
      await drain();
    }
  }
}
