import { packWorkspace } from "./workspace-pack";
import { SandboxProfile } from "./chrome-profile";
import type { NetworkRoute } from "./runner-protocol";
import type { ChromeProfile, ProfileAccess } from "./chrome-profile";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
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
import { desktopFields } from "../clients/pi-roam/desktop-fields.ts";
import { parseWorkspaceChanges } from "./changes";
import { parseBranchHeads } from "./landing";
import type { WorkspaceChanges } from "./changes";
import { LastingEnv, killCommand } from "./lasting-commands";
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
  SETTLE_IN,
  startProject,
} from "./project";
import type { Project } from "./project";
import type { ProjectSetups, ProjectSnapshot } from "./project-snapshots";
import type { ScriptEnd } from "./schedule";
import { SandboxTerminal } from "./terminal";
import type { ShellDeadline } from "./terminal";
import { expireShell, openShell } from "./kept-shell";
import { parseUsage, READ_USAGE, SAMPLE_MEMORY } from "./sandbox-usage";
import { longestSleep, USUAL_SLEEP } from "./cost-settings";
import type { SandboxSleep } from "./cost-settings";
import type { SandboxEvent, WakeReason } from "./sandbox-usage";
import { larger, needs, SIZES } from "./sandbox-size";
import type { Size, Upgrade } from "./sandbox-size";
import { allocationUsd } from "./cloudflare-costs";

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
type InstanceSize = NonNullable<Parameters<Container["start"]>[0]>["instance"];
const INSTANCES = [
  "lite",
  "basic",
  "compact",
  "small",
  "big",
  "standard-1",
  "standard-2",
  "standard-3",
  "standard-4",
] as const;
export type SandboxInstance = (typeof INSTANCES)[number];
const INSTANCE = "compact";

/**
 * The kernel's default refuses to reserve more than the machine has, which tools that reserve address space up front,
 * such as oxlint, do on a machine of 3 GiB. The machine is a VM of its own.
 */
export const OVERCOMMIT = "echo 1 > /proc/sys/vm/overcommit_memory 2>/dev/null; ";

function adaptive(instance: SandboxInstance): instance is Size {
  return instance in SIZES;
}

function sizeOf(instance: SandboxInstance): InstanceSize {
  return adaptive(instance) ? SIZES[instance] : instance;
}

/** The instance type `SANDBOX_INSTANCE` names; the live Worker's when it names none. */
export function sandboxInstance(value: string | undefined): SandboxInstance {
  return INSTANCES.find((one) => one === value) ?? INSTANCE;
}
export const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
// agent-default (not a user rule): 2026-12-26 — how often an idle agent proves it still waits for its setup.
const KEEP_ALIVE_MS = 30_000;
const READY = "/run/sandbox-ready";
/** Names the image the container runs. A deploy changes the bound image under a running one. */
const IMAGE = "/run/sandbox-image";
const PI_ENV = "/usr/local/bin/pi-env";
const AWAIT_READY = `while [ ! -e ${READY} ]; do sleep 0.2; done`;
/** How long the machine waited for its requests to reach Egress, in ms. */
const NETWORK_WAIT = "/run/sandbox-network-ms";
/** One line per attempt that failed meanwhile: curl's exit code and the HTTP status, as `6:000`. */
const NETWORK_FAILS = "/run/sandbox-network-fails";
// agent-default (not a user rule): 2026-12-29 — how long a new machine waits for its network before going on without it.
const NETWORK_WAIT_S = 60;

/** Hosts whose HTTPS the Worker intercepts to inject credentials without exposing tokens inside the sandbox. */
export const CREDENTIAL_HOSTS: ReadonlyArray<string> = ["github.com", "api.github.com"];

/** Egress answers this name itself, with what a sandbox has in its environment. */
/** Where a sandbox finds the knowledge base it loads. */
export type KnowledgeBase = Pick<R2Bucket, "head" | "get">;

export const ENVIRONMENT_HOST = "environment.cloud-agents.internal";
/** Egress answers it at once, to say that the machine's requests reach it. */
export const NETWORK_CHECK_PATH = "/network";

/** Bash reads this file when it starts: what the project's scripts installed, then the owner's secrets. */
const ENVIRONMENT = "/run/agent-environment";
const SECRETS = "/run/agent-secrets";
// A name that does not resolve or a connection reset is worth retrying: Cloudflare's network drops both now and then.
const FETCH_SECRETS = `curl -fsS --retry 3 --retry-all-errors --cacert ${CA} https://${ENVIRONMENT_HOST}/`;
/**
 * Once for a command and all it starts, so that `NAME=other command` holds. /run is in memory, so the secrets are in no
 * snapshot or backup. When loading fails none are left, as an old one may have been changed or deleted.
 */
const LOAD_ENVIRONMENT = `
umask 077
if cat > ${ENVIRONMENT} <<'EOF' && ${FETCH_SECRETS} -o ${SECRETS}.new && mv ${SECRETS}.new ${SECRETS}
[ ! -f ${PROJECT_ENV} ] || . ${PROJECT_ENV}
[ -n "\${AGENT_SECRETS:-}" ] || [ ! -f ${SECRETS} ] || { export AGENT_SECRETS=1; . ${SECRETS}; }
EOF
then
  exit 0
else
  code=$?
  rm -f ${SECRETS} ${SECRETS}.new
  exit $code
fi`;
/**
 * Cloudflare resets every connection a new machine makes, before any reaches Egress, for a few seconds after some starts,
 * and about 1 in 500 has none for a minute or more. Waiting here keeps the terminal, Chrome and the first command from
 * starting without a network, and what the attempts met says where they stopped.
 */
const AWAIT_NETWORK = `begun=$(date +%s%3N); timeout ${NETWORK_WAIT_S} sh -c 'until h=$(curl -so /dev/null -w "%{http_code}" --max-time 2 --cacert ${CA} https://${ENVIRONMENT_HOST}${NETWORK_CHECK_PATH}); c=$?; [ $c -eq 0 ] && [ "$h" -ge 200 ] && [ "$h" -lt 300 ]; do echo "$c:$h" >> ${NETWORK_FAILS}; sleep 0.2; done'; echo $(($(date +%s%3N) - begun)) > ${NETWORK_WAIT}`;
/** The wait, then what its failed attempts met, as `6:000x12 56:000x3`. */
const READ_NETWORK_WAIT = `${AWAIT_READY}; cat ${NETWORK_WAIT}; echo; sort ${NETWORK_FAILS} 2>/dev/null | uniq -c | awk '{printf "%s%sx%s", (NR > 1 ? " " : ""), $2, $1}'`;
/** A terminal asks for them itself, as Pi opens new ones without the agent's object. */
const TERMINAL_SECRETS = `if AGENT_SECRETS=$(${FETCH_SECRETS}); then eval "$AGENT_SECRETS"; else echo "Your secrets could not be loaded, so this terminal has none." >&2; fi
export AGENT_SECRETS=1`;

/** The knowledge base snapshot every sandbox mounts: a squashfs image of the store with its search index. */
export { KB_OBJECT, KB_TARBALL };

export type EgressBinding = (init: { props: EgressProps }) => Fetcher;

export type WorkspaceSnapshotRecord = {
  image: string;
  containerSnapshotId?: string;
  r2Key?: string;
  savedAt: number;
  /** The backup before this one, in case this one turns out to be bad. */
  previous?: Backup;
};

type Backup = { r2Key: string; savedAt: number };

/** A mark kept in storage, as the container outlives a reset of its object. */
export type Mark = { get(): boolean; set(on: boolean): void };

const ARCHIVE = "/tmp/.workspace.tar.zst";
/** As old as the start of the last backup, to tell what changed since. */
const SAVED = "/run/workspace-saved";
// agent-default (not a user rule): 2026-12-24 — how often files are backed up while an agent works.
const SAVE_EVERY_MS = 10 * 60_000;
// agent-default (not a user rule): 2026-12-24 — tries at restoring a backup before giving up.
const RESTORE_TRIES = 3;

const UNPACK = `
set -o pipefail
mkdir -p ${SANDBOX_CWD} && find ${SANDBOX_CWD}/ -mindepth 1 -delete && zstd -dc | tar -x -C ${SANDBOX_CWD}`;

function backupKeys(folder: string): [string, string] {
  return [`${folder}/workspace.tar.zst`, `${folder}/workspace-2.tar.zst`];
}

function archiveSlot(key: string): number {
  return key.endsWith("/workspace-2.tar.zst") ? 2 : 1;
}

function keyAfter(key: string | undefined, folder: string): string {
  const [first, second] = backupKeys(folder);
  return key === first ? second : first;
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

function inPattern(path: string): string {
  return path.replaceAll("/", String.raw`\/`);
}

/** Writes the shell terminals start. Its prompt leaves out the hostname, which is 64 characters long. */
function writeShell(folder: string): string {
  const directory = `$\{PWD/#${inPattern(folder)}/${inPattern(SANDBOX_CWD)}}`;
  return [
    "cat > /run/terminal.bashrc <<'EOF'",
    ". /etc/bash.bashrc",
    String.raw`PS1='\[\e[1;34m\]${directory}\[\e[0m\]\$ '`,
    "[ ! -f ~/.bashrc ] || . ~/.bashrc",
    TERMINAL_SECRETS,
    "EOF",
    `printf '#!/bin/sh\\nexec bash --rcfile /run/terminal.bashrc\\n' > ${SHELL_PATH} && chmod +x ${SHELL_PATH}`,
  ].join("\n");
}

const SHELL_ENV = {
  HOME: "/root",
  LANG: "C.UTF-8",
  NODE_EXTRA_CA_CERTS: CA,
  SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
  REQUESTS_CA_BUNDLE: "/etc/ssl/certs/ca-certificates.crt",
  // gh refuses to send authenticated API requests without a token; Egress replaces this placeholder.
  GH_TOKEN: "added-by-egress",
  GIT_TERMINAL_PROMPT: "0",
  // Where container/desktop/desktop puts the screen, for programs with a window.
  XDG_RUNTIME_DIR: "/run/desktop/xdg",
  WAYLAND_DISPLAY: "wayland-0",
  DISPLAY: ":0",
  BASH_ENV: ENVIRONMENT,
};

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
export type TypingRequest = { site: string; wholeCard: boolean; ticket?: string };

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
 * Writes the image of etag $1 and size $2 from stdin and mounts it at /opt/kb/store, where the published index was
 * built, since kb keys it by that path. The index cache holds a link to it, as kb also writes a lock there.
 * A replaced image stays open to whatever still reads it.
 */
const KB_REPLACE = `${KB_LOCK}
set -e
trap 'rm -f ${KB}/next.sqfs' EXIT
mountpoint -q ${KB}/store || rm -rf ${KB}/store
mkdir -p ${KB}/store /opt/kb-index
rm -f ${KB}/.failed ${KB}/image.etag
cat > ${KB}/next.sqfs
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
  /** Whether agents start from, and leave, the machine a setup made. */
  reusesSetups: boolean;
  /** The machine another agent's setup left for this project, if there is one for this image. */
  setups: (image: string) => Promise<ProjectSetups | undefined>;
  /** False when setups were forgotten since `generation`. */
  keepSnapshot: (snapshot: ProjectSnapshot, generation: number) => Promise<boolean>;
  dropSnapshot: (snapshot: ProjectSnapshot) => Promise<void>;
};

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

export type SandboxActivity = {
  startedAt?: number;
  workedAt: number;
  seenAt: number;
  shellUntil?: ShellDeadline;
  cpu: { at: number; used: number } | undefined;
  instance: SandboxInstance;
};

type SizeMemory = { preferred: () => Promise<Size>; remember: (size: Upgrade) => Promise<void> };

/**
 * The machine's first process, which gets every program whose parent has gone. Bash clears those away when they end, where
 * `sleep infinity` kept them all: one sandbox had 6,000, and what looks through the processes took minutes. It waits on a
 * pipe that nobody writes to, as `READ_LEFT` would take a child of it for something the agent started.
 */
export const WAIT_FOREVER = `exec bash -c 'exec 3<> <(:); while :; do read -r -u 3; done'`;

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
  `for d in /run/schedules/*; do ${scriptRunning("$d")} && { echo working; exit 0; }; done`,
  `ps -eo ppid=,stat=,args= | awk '$1 == 1 && $2 !~ /^Z/ && $0 !~ /sandbox-ready/ { found = 1 } END { if (found) print "programs" }'`,
  `ps -eo times=,comm= | awk -v used="$(sed -n 's/^usage_usec //p' /sys/fs/cgroup/cpu.stat)" '$2 ~ /${DESKTOP_PROGRAMS}/ { s += $1 } END { if (used != "") printf "cpu %.0f\\n", used - s * 1000000 }'`,
].join("\n");
// agent-default (not a user rule): 2026-12-28 — programs that use a tenth of a vCPU, such as a test run left in the
// background, are work; a server waiting uses far less.
const WORKING_CPU_SHARE = 0.1;
// agent-default (not a user rule): 2026-12-29 — the longest a machine stays up for busy programs alone after the
// agent's last command, so that one spinning by itself does not run all night.
const BUSY_HOLD_MS = 2 * 60 * 60 * 1000;

/** How long a new machine waited for its network, in ms, and what its failed attempts met meanwhile. */
export type NetworkWait = { ms: number | undefined; fails: string | undefined };

/** What `READ_NETWORK_WAIT` printed: the wait in ms, and the failed attempts' curl codes and statuses, if any. */
export function parseNetworkWait(said: string): NetworkWait {
  const [ms = "", fails = ""] = said.split("\n");
  return { ms: Number(ms) || undefined, fails: fails.trim() === "" ? undefined : fails.trim() };
}

/** The CPU time in microseconds that `READ_LEFT` printed, if it did. */
export function cpuOf(left: string): number | undefined {
  const match = /^cpu (\d+)$/m.exec(left);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * Per-agent Linux sandbox backed by the Durable Object's container and spoken to over `pi-env` stdio.
 * Persists `/workspace` via R2 tar+zstd backups, also while the agent works, with Cloudflare `snapshotContainer` as a fast path.
 */
export class Sandbox {
  readonly #container: Container;
  readonly #profile: SandboxProfile;
  readonly #id: string;
  readonly #agentId: string;
  readonly #instance: SandboxInstance;
  readonly #usesSettings: () => boolean;
  readonly #loadSettings: () => Promise<{ profile?: ChromeProfile; route: NetworkRoute }>;
  readonly #loadOwner: () => Promise<string>;
  readonly #egress: EgressBinding;
  readonly #kb: KnowledgeBase;
  readonly #files: R2Bucket;
  readonly #loadWorkspace: () => Promise<WorkspaceSnapshotRecord | undefined>;
  readonly #saveWorkspaceRecord: (record: WorkspaceSnapshotRecord | undefined) => Promise<void>;
  readonly #saveChanges: (changes: WorkspaceChanges) => Promise<void>;
  readonly #loadAllowedDomains: () => Promise<ReadonlyArray<string> | undefined>;
  readonly terminal: SandboxTerminal;
  readonly #folder: () => string;
  readonly #nextFolder: NextFolder;
  readonly #unsaved: Mark;
  readonly #restoring: Mark;
  readonly #tellAgent: (text: string) => void;
  readonly #restored: (problem: string | undefined) => Promise<void>;
  readonly #project: ProjectOptions;
  readonly #keepAlive: () => Promise<void>;
  #isPrepared = false;
  readonly #secrets: () => Promise<string>;
  /** Which secrets the running machine has loaded; undefined when that failed or is not known. */
  #loadedSecrets: string | undefined;
  #loading: Promise<void> | undefined;
  /** Names the machine for as long as nobody could have left something of their own on it. */
  #untouched: symbol | undefined;
  /** Whether the running machine is known to prepare its project by itself. */
  #isLaunched = false;
  #launching: Promise<void> | undefined;
  #isCheckoutTold = false;
  #routingEnabled = false;
  /** Tools that hold a connection they will use once the project is set up. */
  #waiting = 0;
  #epoch = 0;
  /** The machine whose end would come as a surprise. */
  #watched: symbol | undefined;
  #transition: Promise<void> | undefined;
  #saving:
    | { isRoutine: boolean; marks: number; work: Promise<WorkspaceSnapshotRecord | undefined> }
    | undefined;
  #routine: ReturnType<typeof setTimeout> | undefined;
  /** Counts what may have changed files, to notice changes made during a backup. */
  #marks = 0;
  #current: { gen: number; connection: Connection; env: ExecutionEnv } | undefined;
  #active = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #heldBy: string | undefined;
  #heldLoggedAt = 0;
  /** The latest script to start, while nothing else has used this machine. */
  #lastScript: symbol | undefined;
  #workedAt = 0;
  #seenAt = 0;
  #shellUntil: ShellDeadline;
  /** The machine's CPU time, in microseconds, when `rest` last looked. */
  #cpu: { at: number; used: number } | undefined;
  readonly #awake: () => Promise<void>;
  readonly #keepActivity: (activity: SandboxActivity) => void;
  readonly #record: (event: SandboxEvent) => void;
  readonly #size: SizeMemory;
  readonly #sleep: () => SandboxSleep;
  /** The size of the machine that runs, or last ran. */
  #running: SandboxInstance;
  #startedAt: number | undefined;

  constructor(options: {
    container: Container;
    profile: ProfileAccess;
    id: string;
    agentId: string;
    instance: SandboxInstance;
    usesSettings: () => boolean;
    loadSettings: () => Promise<{ profile?: ChromeProfile; route: NetworkRoute }>;
    loadOwner: () => Promise<string>;
    egress: EgressBinding;
    kb: KnowledgeBase;
    files: R2Bucket;
    loadWorkspace: () => Promise<WorkspaceSnapshotRecord | undefined>;
    saveWorkspaceRecord: (record: WorkspaceSnapshotRecord | undefined) => Promise<void>;
    saveChanges: (changes: WorkspaceChanges) => Promise<void>;
    loadAllowedDomains?: () => Promise<ReadonlyArray<string> | undefined>;
    keepAlive: () => Promise<void>;
    /** Whether `/workspace` may hold work no backup has. */
    unsaved: Mark;
    /** Whether the container is still being given its files, so that `/workspace` must not be backed up. */
    restoring: Mark;
    /** Shows the agent a notice with its next tool result. */
    tellAgent: (text: string) => void;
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
    if (options.container.running && activity) {
      this.#startedAt = activity.startedAt;
      this.#workedAt = activity.workedAt;
      this.#cpu = activity.cpu;
      this.#shellUntil = activity.shellUntil;
    }
    this.#sleep = options.sleep ?? (() => USUAL_SLEEP);
    this.#record = options.record ?? (() => {});
    this.#size = options.size ?? { preferred: async () => INSTANCE, remember: async () => {} };
    this.#running = options.container.running && activity ? activity.instance : options.instance;
    this.#project = options.project;
    this.#keepAlive = options.keepAlive;
    this.#secrets = options.secrets;
    this.#folder = options.folder;
    this.#nextFolder = options.nextFolder;
    this.#container = options.container;
    this.#profile = new SandboxProfile(options.container, options.profile, options.tellAgent);
    this.#kb = options.kb;
    this.#files = options.files;
    this.#id = options.id;
    this.#agentId = options.agentId;
    this.#instance = options.instance;
    this.#usesSettings = options.usesSettings;
    this.#loadSettings = options.loadSettings;
    this.#loadOwner = options.loadOwner;
    this.#egress = options.egress;
    this.#loadWorkspace = options.loadWorkspace;
    this.#saveWorkspaceRecord = options.saveWorkspaceRecord;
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
        this.#untouched = undefined;
        return openShell(connect, scope, resume, {
          ...size,
          cwd: this.#folder(),
          argv: [
            "sh",
            "-c",
            `${AWAIT_READY}; ${AWAIT_CODE}; ${writeShell(this.#folder())}; exec ${SHELL_PATH}`,
          ],
          env: { ...SHELL_ENV, TERM: "xterm-256color", COLORTERM: "truecolor" },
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
    if (this.#container.running) {
      await this.#container.setInactivityTimeout(this.#inactivityMs);
      this.#watch();
      if (!this.#restoring.get()) {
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
    return this.#container.running;
  }

  get canChooseProfile(): boolean {
    return !this.#container.running && this.#transition === undefined;
  }

  async checkpoint() {
    const warning = this.#restoring.get() ? undefined : await this.#profile.saveWithWarning(false);
    return { workspace: (await this.saveWorkspace()) ?? null, warning };
  }

  get dirty(): boolean {
    return this.#unsaved.get();
  }

  #markUnsaved(): void {
    // Until a new container has its files, the mark says whether the last one lost any.
    if (!this.#container.running || this.#restoring.get()) {
      return;
    }
    this.#marks++;
    if (!this.#unsaved.get()) {
      this.#unsaved.set(true);
    }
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

  async #saveUnsaved(isRoutine = false): Promise<void> {
    if (this.dirty) {
      await this.saveWorkspace(isRoutine).catch(() => {});
    }
  }

  /** Starts a `pi-env` daemon for a client outside, waking the sandbox. Call `clientLeft` once it ended. */
  async openDaemon(token: string): Promise<DaemonProcess> {
    await this.#enter("daemon");
    await this.#linkNextFolder();
    this.#untouched = undefined;
    this.#markUnsaved();
    return this.#container.exec(
      [
        "sh",
        "-c",
        `${AWAIT_READY}; ${AWAIT_CODE}; ${writeShell(this.#folder())}; exec ${PI_ENV} serve --token ${token}`,
      ],
      {
        stdin: "pipe",
        stderr: "ignore",
        cwd: this.#folder(),
        env: { ...SHELL_ENV, SHELL: SHELL_PATH },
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
    await this.#enter("desktop");
    this.#untouched = undefined;
    this.#markUnsaved();
    const proc = await this.#container.exec(["sh", "-c", `${AWAIT_READY}; exec desktop`], {
      cwd: this.#folder(),
      env: SHELL_ENV,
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
    const proc = await this.#container.exec(["grim", "-"], {
      env: SHELL_ENV,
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
  }: TypingRequest): Promise<{ ok: boolean; said: string }> {
    await this.ready();
    return this.#inChrome(
      typeSecretScript,
      ticket === undefined ? { site, wholeCard, check: true } : { site, wholeCard, ticket },
    );
  }

  /** Takes a secret off a page of the sandbox's Chrome and hands it to `Control`; what to tell the agent. */
  async keepSecret(from: Taking & { ticket: string }): Promise<{ ok: boolean; said: string }> {
    await this.ready();
    return this.#inChrome(takeSecretScript, from);
  }

  /** Opens an address in a new tab of the desktop's Chrome. */
  async openPage(url: string): Promise<{ ok: boolean; said: string }> {
    await this.startDesktop();
    return this.#inChrome(openPageScript, { url });
  }

  async #inChrome(script: string, request: InChrome): Promise<{ ok: boolean; said: string }> {
    const proc = await this.#container.exec(
      [
        "timeout",
        String(IN_CHROME_TIMEOUT_S),
        "node",
        "--input-type=module",
        "-e",
        forNode(script),
      ],
      { env: SHELL_ENV, stdin: new Blob([JSON.stringify(request)]).stream() },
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
      ...(allowedDomains && { allowedDomains }),
    };
    const egress = this.#egress({ props });
    await this.#container.interceptAllOutboundHttp(egress);
    await this.#container.interceptOutboundHttps("*", egress);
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
      const proc = await this.#container.exec(
        ["sh", "-c", `${AWAIT_READY}; exec desktop ${mode}`],
        { env: SHELL_ENV },
      );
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
      const proc = await this.#container.exec(["node", "--input-type=module", "-e", fieldsScript], {
        signal,
        stderr: "ignore",
        env: SHELL_ENV,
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

  /** Opens one of the desktop gateway's WebSockets. */
  async openDesktop(channel: DesktopChannel): Promise<Response> {
    const token = await this.startDesktop();
    return this.#container
      .getTcpPort(DESKTOP_PORT)
      .fetch(`http://127.0.0.1:${DESKTOP_PORT}/${channel}`, {
        headers: { upgrade: "websocket", authorization: `Bearer ${token}` },
      });
  }

  /** What a server in the sandbox answers; undefined when it sleeps or nothing listens on `port`. */
  async visit(port: number, request: Request): Promise<Response | undefined> {
    if (!this.#container.running || this.#restoring.get()) {
      return undefined;
    }
    this.#lastScript = undefined;
    try {
      return await this.#container.getTcpPort(port).fetch(request);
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
    this.#markUnsaved();
    const proc = await this.#container.exec(["bash", "-c", `${AWAIT_READY}\n${script}`], {
      cwd: this.#folder(),
      env: { ...SHELL_ENV, ...env },
    });
    return new TextDecoder().decode((await proc.output()).stdout);
  }

  /** Saves what servers wrote while no agent worked: all of the machine once `isQuiet`, until then its files. */
  async saveVisits(isQuiet: boolean): Promise<void> {
    if (!this.#container.running || this.#restoring.get() || this.#active > 0) {
      return;
    }
    const hasChanged = await this.#hasChanged((await this.#loadWorkspace())?.r2Key);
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
  async startScript(id: string, script: string, seconds: number): Promise<void> {
    await this.#enter("script");
    this.#untouched = undefined;
    const folder = scriptFolder(id);
    const schedule = scriptFolder(id.split(".", 1)[0] ?? id);
    const prune = `for old in ${schedule} ${schedule}.*; do if [ -e "$old/exit" ]; then rm -rf "$old"; fi; done`;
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
    const proc = await this.#container.exec(
      [
        "sh",
        "-c",
        `${prune}; mkdir -p ${folder} && { setsid sh -c '${run}' < /dev/null 2> /dev/null & } | read -r ready`,
      ],
      { cwd: this.#folder(), env: { ...SHELL_ENV, SCHEDULED_SCRIPT: script } },
    );
    if ((await proc.exitCode) !== 0) {
      throw new Error("The script did not start");
    }
  }

  async lookAtScript(id: string): Promise<ScriptEnd | "running" | "gone"> {
    if (!this.#container.running) {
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

  async killScript(id: string): Promise<void> {
    if (this.#container.running) {
      this.#markUnsaved();
      const folder = scriptFolder(id);
      await this.#read(
        `[ ! -e ${folder}/pid ] || pkill -KILL -s "$(cat ${folder}/pid)"; rm -rf ${folder}`,
      );
    }
  }

  /** Puts a sandbox that only scripts have used back to sleep, as they may run often. */
  async restAfterScripts(): Promise<void> {
    const last = this.#lastScript;
    if (last === undefined || !this.#container.running) {
      return;
    }
    if (this.dirty) {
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

  async #read(command: string): Promise<string> {
    const proc = await this.#container.exec(["sh", "-c", command]);
    return new TextDecoder().decode((await proc.output()).stdout);
  }

  env(): ExecutionEnv {
    return this.#connect().env;
  }

  /** The environment for one command that outlives a restart of the agent's object. */
  envForCommand(run: CommandRun): ExecutionEnv {
    return new LastingEnv(this.#envOptions(this.#connect().connection), run, async (id) => {
      if (this.#container.running) {
        await this.#read(killCommand(id));
      }
    });
  }

  #envOptions(connection: Connection): RemoteExecutionEnvOptions {
    return {
      connection,
      id: `sandbox:${this.#id}`,
      cwd: this.#folder(),
      shellEnv: SHELL_ENV,
    };
  }

  #connect(): { connection: Connection; env: ExecutionEnv } {
    if (this.#current === undefined) {
      const gen = ++this.#epoch;
      const connection = new TrackedConnection(
        { transport: (token, events) => this.#open(gen, token, events) },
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
    if (!this.#container.running) {
      return undefined;
    }
    const saving = { isRoutine, marks: this.#marks, work: this.#doSaveWorkspace(isRoutine) };
    this.#saving = saving;
    try {
      return await saving.work;
    } catch (error) {
      const reason = formatError(error);
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "save_failed", agentId: this.#agentId, error: reason }));
      if (this.#container.running && !this.#restoring.get()) {
        this.#tellAgent(
          `Backing up ${SANDBOX_CWD} failed, so its latest changes exist only in this sandbox: ${reason}`,
        );
      }
      throw error;
    } finally {
      this.#saving = undefined;
    }
  }

  /** What the agent changed in `/workspace`, from the running container; never starts one. */
  /** The workspace's files by path, without those git ignores. Wakes the sandbox. */
  async listFiles(): Promise<Array<string>> {
    await this.#start(this.#epoch, "files");
    const list = `${AWAIT_READY}; ${AWAIT_CODE}; rg --files --hidden --glob '!.git' --sort path | head -n ${MAX_LISTED}`;
    const proc = await this.#container.exec(["sh", "-c", list], { cwd: this.#folder() });
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exitCode]);
    return text.split("\n").filter((path) => path !== "");
  }

  async readChanges(): Promise<WorkspaceChanges | undefined> {
    if (!this.#container.running) {
      return undefined;
    }
    const changes = parseWorkspaceChanges(await this.#askPython(script, "changes"), Date.now());
    try {
      changes.branches = parseBranchHeads(await this.#askPython(branchesScript, "branches"));
    } catch (error: unknown) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "branches_failed", error: formatError(error) }));
    }
    await this.#saveChanges(changes);
    return changes;
  }

  /** What a script of ours prints about the workspace of the running container. */
  async #askPython(code: string, about: string): Promise<string> {
    const proc = await this.#container.exec(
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

  async stop(options?: { force: boolean }): Promise<string | undefined> {
    let warning = this.#restoring.get() ? undefined : await this.#profile.saveWithWarning(true);
    try {
      await this.saveWorkspace();
    } catch (error) {
      if (!options?.force) {
        throw error;
      }
      warning = [warning, `Workspace not saved: ${formatError(error)}`].filter(Boolean).join("\n");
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
    if (startedAt === undefined || !adaptive(this.#running)) {
      return {};
    }
    return {
      startedAt,
      allocationUsd: allocationUsd(SIZES[this.#running], Date.now() - startedAt),
    };
  }

  async #logUsage(): Promise<void> {
    try {
      const usage = parseUsage(await this.#read(READ_USAGE));
      const instance = this.#running;
      const need = adaptive(instance) ? needs(instance, usage) : undefined;
      const sample: SandboxEvent = {
        event: "sandbox_usage",
        instance,
        ...usage,
        ...this.#allocation(),
      };
      if (need && adaptive(instance) && larger(need.size, instance) !== instance) {
        sample.moveTo = need.size;
        sample.causes = need.causes;
      }
      this.#record(sample);
      if (need) {
        await this.#size.remember(need.size);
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
    if (this.#restoring.get()) {
      throw new Error("The sandbox does not have its files yet");
    }
    const begun = Date.now();
    await this.#logUsage();
    const marks = this.#marks;
    const wasBusy = this.#active > 0;
    const existing = await this.#loadWorkspace();
    const checking = Date.now();
    const reuse = existing?.r2Key !== undefined && !(await this.#hasChanged(existing.r2Key));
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
    }: { record: WorkspaceSnapshotRecord; size: number; uploading: number } = reuse
      ? {
          record: { image, r2Key: existing.r2Key, previous: existing.previous, savedAt: packing },
          size: 0,
          uploading: packing,
        }
      : await this.#uploadWorkspace(image, packing, existing);
    const snapshotting = Date.now();
    // Routine backups go without: each snapshot is kept for 30 days.
    if (!isRoutine && !this.#profile.selected) {
      try {
        const snapshot = await this.#container.snapshotContainer({ name: `ws-${Date.now()}` });
        record.containerSnapshotId = snapshot.id;
      } catch {
        // Snapshot failure never discards the R2 backup or blocks container shutdown.
      }
    }
    await this.#saveWorkspaceRecord(record);
    if (marks === this.#marks && !wasBusy) {
      this.#unsaved.set(false);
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
      snapshotMs: Date.now() - snapshotting,
    };
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify(event));
    return record;
  }

  async #uploadWorkspace(
    image: string,
    savedAt: number,
    existing: WorkspaceSnapshotRecord | undefined,
  ) {
    const owner = await this.#loadOwner();
    const r2Key = keyAfter(existing?.r2Key, `workspaces/${owner}/${this.#agentId}`);
    const size = await this.#archiveWorkspace(archiveSlot(r2Key));
    const uploading = Date.now();
    const proc = await this.#container.exec(["cat", ARCHIVE]);
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    // R2 needs the length up front. Streamed, as a workspace can be larger than the Worker's memory.
    await this.#files.put(r2Key, proc.stdout.pipeThrough(new FixedLengthStream(size)), {
      httpMetadata: { contentType: "application/zstd" },
      customMetadata: { owner, agentId: this.#agentId },
    });
    await this.#read(
      `rm -f ${ARCHIVE} ${SAVED}; if [ -e ${SAVED}.new ]; then mv ${SAVED}.new ${SAVED}; fi`,
    );
    const record: WorkspaceSnapshotRecord = { image, r2Key, savedAt };
    if (existing?.r2Key !== undefined) {
      record.previous = { r2Key: existing.r2Key, savedAt: existing.savedAt };
    }
    return { record, size, uploading };
  }

  /** Whether anything in `/workspace` was written, renamed or removed since the last backup began. */
  async #hasChanged(key: string | undefined): Promise<boolean> {
    if (key === undefined) {
      return true;
    }
    const found = await this.#read(
      `if [ -e ${SAVED} ] && [ "$(cat ${SAVED})" = ${archiveSlot(key)} ]; then find ${SANDBOX_CWD}/ -cnewer ${SAVED} -print -quit || echo unknown; else echo unknown; fi`,
    );
    return found !== "";
  }

  /** Deletes the workspace's backups, and has the next container start without them; false while one runs. */
  async deleteBackups(): Promise<boolean> {
    if (this.#container.running || this.#transition !== undefined) {
      return false;
    }
    const saved = await this.#loadWorkspace();
    const owner = await this.#loadOwner();
    await this.#saveWorkspaceRecord(undefined);
    this.#unsaved.set(false);
    await this.#files.delete([
      ...backupKeys(`workspaces/${owner}/${this.#agentId}`),
      memoryKey(owner, this.#agentId),
    ]);
    if (saved !== undefined) {
      this.#tellAgent(
        `The files you had in ${SANDBOX_CWD} were deleted, as you had been archived for a while. What you pushed or sent is still there.`,
      );
    }
    return true;
  }

  /** Has the next container start with the backup before the latest, which then takes that one's place. */
  async usePreviousBackup(): Promise<WorkspaceSnapshotRecord> {
    if (this.#container.running || this.#transition !== undefined) {
      throw new Error("The sandbox is running. Stop it first.");
    }
    const saved = await this.#loadWorkspace();
    if (saved?.previous === undefined) {
      throw new Error("There is no earlier backup");
    }
    const record: WorkspaceSnapshotRecord = { image: saved.image, ...saved.previous };
    if (saved.r2Key !== undefined) {
      record.previous = { r2Key: saved.r2Key, savedAt: saved.savedAt };
    }
    await this.#saveWorkspaceRecord(record);
    return record;
  }

  /** Empty for a container from before images were written down, whose snapshot then goes unused. */
  async #runningImage(): Promise<string> {
    const proc = await this.#container.exec(["sh", "-c", `cat ${IMAGE} 2>/dev/null || true`]);
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exitCode]);
    return text.trim();
  }

  /** Packs `/workspace` into a file in the container; its size. */
  async #archiveWorkspace(slot: number): Promise<number> {
    const pack = packWorkspace(
      SANDBOX_CWD,
      SAVED,
      ARCHIVE,
      this.#project.get() !== undefined,
      slot,
    );
    const proc = await this.#container.exec(["bash", "-c", pack]);
    const { stdout, stderr, exitCode } = await proc.output();
    if (exitCode !== 0) {
      await this.#read(`rm -f ${ARCHIVE}`);
      const reason = new TextDecoder().decode(stderr).trim().split("\n").at(-1);
      throw new Error(`Could not pack ${SANDBOX_CWD}: ${reason}`);
    }
    return Number(new TextDecoder().decode(stdout).trim());
  }

  async #start(epoch: number, reason: WakeReason): Promise<void> {
    const isForScript = reason === "script";
    while (this.#transition !== undefined) {
      await this.#transition;
    }
    if (epoch !== this.#epoch) {
      throw new Error("Sandbox was stopped while starting");
    }
    if (!isForScript) {
      this.#lastScript = undefined;
    } else if (
      this.#lastScript !== undefined ||
      !this.#container.running ||
      this.#restoring.get()
    ) {
      this.#lastScript = Symbol("script");
    }
    // A container still marked as being restored was cut off at it, for example by a deploy.
    if (!this.#container.running || this.#restoring.get()) {
      const run = (async () => {
        const begun = Date.now();
        this.#isPrepared = false;
        this.#isLaunched = false;
        this.#isCheckoutTold = false;
        this.#loadedSecrets = undefined;
        const hasLostWork = this.#unsaved.get();
        const machine = Symbol("machine");
        // Before anyone waiting for this start can use the machine; each of them takes the name off just before.
        this.#untouched = machine;
        if (this.#container.running) {
          await this.#container.destroy("its files were not restored");
        }
        const settings =
          this.#usesSettings() || this.#profile.selected ? await this.#loadSettings() : undefined;
        const owner = await this.#loadOwner();
        if (settings) {
          this.#profile.select(settings.profile);
        }
        const allowedDomains = await this.#loadAllowedDomains();
        this.#routingEnabled ||= settings !== undefined && settings.route !== "off";
        await this.#intercept(owner, allowedDomains, this.#routingEnabled);
        const enableInternet = allowedDomains === undefined;
        if (epoch !== this.#epoch) {
          return;
        }
        const image = this.#container.images.sandbox;
        if (image === undefined) {
          throw new Error("Sandbox container image is not bound");
        }
        const route = this.#routingEnabled ? "desktop --route-on && " : "";
        const entrypoint = [
          "sh",
          "-c",
          `${OVERCOMMIT}${route}cp ${CA} /usr/local/share/ca-certificates/cloudflare-containers-ca.crt && update-ca-certificates >/dev/null && echo '${image}' > ${IMAGE}; ${AWAIT_NETWORK}; touch ${READY}; ${SAMPLE_MEMORY} ${WAIT_FOREVER}`,
        ];
        this.#running = adaptive(this.#instance)
          ? larger(this.#instance, await this.#size.preferred())
          : this.#instance;
        const saved = await this.#loadWorkspace();
        const nextFolder = this.#nextFolder.get();
        await this.#awake();
        if (epoch !== this.#epoch) {
          return;
        }
        this.#cpu = undefined;
        this.#startedAt = Date.now();
        this.noteActivity();
        this.#restoring.set(true);
        // A snapshot has the workspace where it was.
        const moves = nextFolder !== undefined && saved?.r2Key !== undefined;
        const startFrom = async (id: string, check: () => Promise<number>) => {
          try {
            this.#container.start({
              containerSnapshot: { id },
              instance: sizeOf(this.#running),
              enableInternet,
              entrypoint,
            });
            if ((await check()) !== 0) {
              throw new Error("Container snapshot failed readiness probe");
            }
            return true;
          } catch {
            // Snapshot expired or unavailable: the caller drops its handle and falls back to the image.
            if (this.#container.running) {
              await this.#container.destroy("snapshot restore failed").catch(() => {});
            }
            return false;
          }
        };
        let restoredFromSnapshot = false;
        let restoreMs = 0;
        if (
          saved?.containerSnapshotId !== undefined &&
          saved.image === image &&
          !moves &&
          !this.#profile.selected
        ) {
          restoredFromSnapshot = await startFrom(saved.containerSnapshotId, async () => {
            const probe = await this.#container.exec(["sh", "-c", `test ${SANDBOX_CWD} -ef .`], {
              cwd: this.#folder(),
            });
            return probe.exitCode;
          });
          if (!restoredFromSnapshot) {
            const { containerSnapshotId: _, ...cleared } = saved;
            await this.#saveWorkspaceRecord(cleared);
          }
        }
        const isShared =
          this.#project.reusesSetups && saved === undefined && this.#project.get() !== undefined;
        // Before the secrets are loaded, so that a change of them meanwhile is noticed.
        const setups = isShared ? await this.#project.setups(image) : undefined;
        let snapshot = setups?.snapshot;
        const found = snapshot;
        if (
          found !== undefined &&
          !(await startFrom(found.snapshotId, () =>
            this.#settleIn(found, nextFolder ?? this.#folder()),
          ))
        ) {
          await this.#project.dropSnapshot(found);
          snapshot = undefined;
        }
        if (snapshot !== undefined && !(await this.#isCurrent(image, setups))) {
          await this.#container.destroy("its setup was forgotten while it was restored");
          snapshot = undefined;
        }
        if (!restoredFromSnapshot) {
          if (snapshot === undefined) {
            this.#container.start({
              image,
              instance: sizeOf(this.#running),
              enableInternet,
              entrypoint,
            });
          }
          if (nextFolder !== undefined) {
            this.#nextFolder.take(nextFolder);
          }
          if (snapshot === undefined) {
            await this.#linkFolder();
          }
          if (saved?.r2Key !== undefined) {
            const restoring = Date.now();
            await this.#restoreWorkspace({ r2Key: saved.r2Key, savedAt: saved.savedAt });
            restoreMs = Date.now() - restoring;
          }
        }
        try {
          await this.#profile.restore();
        } catch (error) {
          await this.#container.destroy("its Chrome profile could not be restored");
          throw error;
        }
        this.#restoring.set(false);
        await this.#restored(undefined);
        if (this.#project.get() !== undefined) {
          // The last machine may not have had it; only this one's clone knows about this one.
          await this.#project.checkedOut(true);
        }
        if (hasLostWork) {
          this.#tellAgent(replacedNotice(saved, restoredFromSnapshot));
        }
        // A profile's sign-ins are the owner's, so the machine that has one is for its agent alone.
        const isKeeping = setups !== undefined && !this.#profile.selected;
        const launching = Date.now();
        await this.#launch(isKeeping);
        this.#record({
          event: "sandbox_started",
          startedAt: this.#startedAt,
          instance: this.#running,
          reason,
          from: restoredFromSnapshot ? "snapshot" : snapshot !== undefined ? "setup" : "image",
          hasBackup: saved?.r2Key !== undefined,
          totalMs: Date.now() - begun,
          restoreMs,
          launchMs: Date.now() - launching,
        });
        this.#watch();
        if (isKeeping) {
          void this.#shareSetup(machine, image, setups.generation, snapshot);
        }
        const kb = this.#loadKb().then(
          (bytes) => (bytes === undefined ? undefined : { ms: Date.now() - begun, bytes }),
          () => undefined,
        );
        const project =
          this.#project.get() === undefined
            ? Promise.resolve(undefined)
            : this.#read(AWAIT_PROJECT).then(
                () => Date.now() - begun,
                () => undefined,
              );
        const network = this.#read(READ_NETWORK_WAIT).then(
          (said) => parseNetworkWait(said),
          () => undefined,
        );
        void Promise.all([project, kb, network]).then(([projectMs, kbLoad, wait]) =>
          this.#record({
            event: "sandbox_ready",
            instance: this.#running,
            reason,
            networkMs: wait?.ms,
            ...(wait?.fails !== undefined && { networkFails: wait.fails }),
            projectMs,
            kbMs: kbLoad?.ms,
            kbBytes: kbLoad?.bytes,
          }),
        );
        if (!isForScript) {
          this.#markUnsaved();
        }
      })();
      this.#transition = run;
      try {
        await run;
      } finally {
        if (this.#transition === run) {
          this.#transition = undefined;
        }
      }
    }
    if (epoch !== this.#epoch) {
      throw new Error("Sandbox was stopped while starting");
    }
    // The object may have restarted, or failed, between the container's start and this.
    if (!this.#isLaunched) {
      await this.#launch();
    }
    await this.#container.setInactivityTimeout(this.#inactivityMs);
    this.noteActivity();
  }

  /** Records a machine that ends by itself, which its next user would only notice by what is missing. */
  #watch(): void {
    const machine = Symbol();
    this.#watched = machine;
    void this.#container
      .monitor()
      .then(() => "it exited", formatError)
      .then((reason) => {
        if (this.#watched === machine && !this.#container.running) {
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
    this.#keepActivity({
      startedAt: this.#startedAt,
      workedAt: this.#workedAt,
      seenAt: this.#seenAt,
      shellUntil: this.#shellUntil,
      cpu: this.#cpu,
      instance: this.#running,
    });
  }

  /** The agent, or a program it started, works in the machine. */
  noteActivity(): void {
    this.#workedAt = Date.now();
    this.#rememberActivity();
    this.#profile.active(this.#inactivityMs);
  }

  /** Its owner uses the machine, or talks to its agent. */
  noteInteraction(): void {
    this.#seenAt = Date.now();
    this.noteActivity();
  }

  /** Cloudflare's own timer, for when the object is gone: it counts any message, a client's keepalive too. */
  get #inactivityMs(): number {
    return longestSleep(this.#sleep()) * MINUTE_MS;
  }

  /** Has a machine that runs follow what `sleep` says now. */
  async followSleep(): Promise<void> {
    if (this.#container.running) {
      await this.#container.setInactivityTimeout(this.#inactivityMs);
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
    const again = await this.#restOnce();
    // agent-default (not a user rule): 2026-12-29 — say what holds a machine up, at most every 10 minutes, once it has
    // been up 30 minutes past the agent's last work.
    if (
      again !== undefined &&
      Date.now() > this.#workedAt + 30 * MINUTE_MS &&
      Date.now() > this.#heldLoggedAt + 10 * MINUTE_MS
    ) {
      this.#heldLoggedAt = Date.now();
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "sandbox_held",
          agentId: this.#agentId,
          why: this.#heldBy,
          workedMinutesAgo: Math.round((Date.now() - this.#workedAt) / MINUTE_MS),
          seenMinutesAgo: Math.round((Date.now() - this.#seenAt) / MINUTE_MS),
        }),
      );
    }
    return again;
  }

  async #restOnce(): Promise<number | undefined> {
    if (this.#transition !== undefined) {
      this.#heldBy = "transition";
      return Date.now() + BUSY_LOOK_MS;
    }
    if (!this.#container.running) {
      return undefined;
    }
    if (this.#restoring.get()) {
      return this.#destroy("its files were not restored", "idle");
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
    const left = await this.#read(READ_LEFT).catch((error: unknown) => {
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
    // agent-default (not a user rule): 2026-12-28 — retry an unavailable probe until the platform inactivity deadline.
    if (left === undefined && Date.now() < this.#workedAt + this.#inactivityMs) {
      this.#heldBy = "probe failed";
      return Date.now() + BUSY_LOOK_MS;
    }
    const used = cpuOf(left ?? "");
    const before = this.#cpu;
    this.#cpu = used === undefined ? undefined : { at: Date.now(), used };
    this.#rememberActivity();
    const isBusyByItself =
      left?.includes("programs") &&
      used !== undefined &&
      before !== undefined &&
      Date.now() > before.at &&
      (used - before.used) / 1000 / (Date.now() - before.at) > WORKING_CPU_SHARE;
    if (left?.includes("working")) {
      this.#heldBy = "command or script running";
      this.noteActivity();
      return Date.now() + BUSY_LOOK_MS;
    }
    if (isBusyByItself && Date.now() < this.#workedAt + BUSY_HOLD_MS) {
      this.#heldBy = "busy programs";
      this.#profile.active(this.#inactivityMs);
      return Date.now() + BUSY_LOOK_MS;
    }
    const worked = this.#workedAt;
    const seen = this.#seenAt;
    const marks = this.#marks;
    const due = left?.includes("programs")
      ? Math.max(this.#workedAt + this.#sleep().programs * MINUTE_MS, this.restsAt)
      : this.restsAt;
    if (Date.now() < due) {
      this.#heldBy = "programs";
      return due;
    }
    if (left?.includes("programs") && used !== undefined && before === undefined) {
      return Date.now() + BUSY_LOOK_MS;
    }
    await this.#profile.saveWithWarning(true);
    if (this.dirty) {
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
    return this.#destroy("nobody worked on it for a while", "idle");
  }

  async #destroy(reason: string, why: "idle" | "scripts" | "asked"): Promise<undefined> {
    if (why !== "scripts") {
      this.#epoch++;
      this.terminal.end();
      this.#disconnect();
    }
    const going = (async () => {
      if (this.#transition !== undefined) {
        await this.#transition.catch(() => {});
      }
      if (this.#container.running) {
        this.#watched = undefined;
        await this.#container.destroy(reason);
        this.#record({
          event: "sandbox_stopped",
          instance: this.#running,
          ...this.#allocation(),
          why,
        });
        this.#cpu = undefined;
      }
    })();
    this.#transition = going;
    try {
      await going;
    } finally {
      if (this.#transition === going) {
        this.#transition = undefined;
      }
    }
    return undefined;
  }

  /** Starts the machine ahead of the agent's first command, as its project may take a while to set up. */
  async prepare(): Promise<void> {
    await this.#start(this.#epoch, "prepare");
  }

  #launch(isShared = false): Promise<void> {
    this.#launching ??= (async () => {
      await this.#refreshSecrets();
      await this.#startProject(isShared);
      this.#isLaunched = true;
    })().finally(() => {
      this.#launching = undefined;
    });
    return this.#launching;
  }

  /** Starts the machine, if need be, for something that may use the agent's code and secrets as they are now. */
  async #enter(reason: WakeReason): Promise<void> {
    await this.#start(this.#epoch, reason);
    if (!this.#isCheckoutTold && this.#project.get() !== undefined) {
      await this.#project.checkedOut((await this.#read(READ_CHECKOUT)) === "");
      this.#isCheckoutTold = true;
    }
    await this.#refreshSecrets();
  }

  /** One at a time, as tools that run side by side all ask for it. */
  #refreshSecrets(): Promise<void> {
    this.#loading ??= this.#loadSecrets().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async #loadSecrets(): Promise<void> {
    // Without an answer the machine asks for itself, and has none if it gets none either.
    const version = await this.#secrets().catch(() => undefined);
    if (version !== undefined && version === this.#loadedSecrets) {
      return;
    }
    const hadSecrets = this.#loadedSecrets;
    this.#loadedSecrets = undefined;
    const proc = await this.#container.exec(["sh", "-c", LOAD_ENVIRONMENT]);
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
  async ready(): Promise<void> {
    this.#waiting++;
    try {
      if (
        this.#transition === undefined &&
        this.#isPrepared &&
        this.#container.running &&
        !this.#restoring.get()
      ) {
        await this.#refreshSecrets();
        this.noteActivity();
        return;
      }
      await this.#enter("tools");
      if (this.#project.get() !== undefined) {
        const problem = await this.#read(AWAIT_PROJECT);
        this.#project.prepared(problem);
        if (problem && !this.#isPrepared) {
          this.#tellAgent(`Project preparation: ${problem}. See /run/project/log.`);
        }
      }
      this.#isPrepared = true;
    } finally {
      this.#waiting--;
      this.#touch();
    }
  }

  /**
   * Keeps the machine for the project's next agents, right after its setup and before anyone works on it: the
   * project's script waits meanwhile, and with it the agent's tools.
   */
  async #shareSetup(
    machine: symbol,
    image: string,
    generation: number,
    from: ProjectSnapshot | undefined,
  ): Promise<void> {
    const project = this.#project.get();
    const begunAt = Date.now();
    const awake = setInterval(() => void this.#keepAlive().catch(() => {}), KEEP_ALIVE_MS);
    try {
      const commit = (await this.#read(AWAIT_HELD)).trim();
      if (project === undefined || commit === "") {
        return;
      }
      const heldAt = Date.now();
      if (this.#untouched !== machine) {
        return;
      }
      const { id, size } = await this.#container.snapshotContainer({ name: `setup-${begunAt}` });
      const isUntouched = this.#untouched === machine;
      const wasHeld = (await this.#read(RELEASE)).trim() === "held";
      const snapshot: ProjectSnapshot = {
        repo: project.repo,
        branch: project.branch,
        image,
        commit,
        snapshotId: id,
        begunAt: from?.begunAt ?? begunAt,
        savedAt: heldAt,
      };
      const isKept =
        isUntouched && wasHeld && (await this.#project.keepSnapshot(snapshot, generation));
      const event = {
        event: "setup_snapshot",
        repo: project.repo,
        isKept,
        size,
        setupMs: heldAt - begunAt,
        snapshotMs: Date.now() - heldAt,
      };
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify(event));
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "setup_snapshot_failed", error: formatError(error) }));
    } finally {
      clearInterval(awake);
      await this.#read(RELEASE).catch(() => {});
    }
  }

  /** Whether no secret changed, and nobody forgot the project's setups, since `setups` was read. */
  async #isCurrent(image: string, setups: ProjectSetups | undefined): Promise<boolean> {
    const now = await this.#project.setups(image).catch(() => undefined);
    return now !== undefined && now.generation === setups?.generation;
  }

  async #settleIn(from: ProjectSnapshot, folder: string): Promise<number> {
    const proc = await this.#container.exec(["bash", "-c", SETTLE_IN], {
      cwd: "/",
      env: {
        FOLDER: folder,
        FROM: `the machine set up at ${from.commit} on ${new Date(from.savedAt).toISOString()}`,
      },
    });
    return proc.exitCode;
  }

  async #startProject(isShared: boolean): Promise<void> {
    const project = this.#project.get();
    if (project === undefined) {
      return;
    }
    const proc = await this.#container.exec(["sh", "-c", startProject(READY)], {
      env: {
        ...SHELL_ENV,
        ...projectEnv(project),
        PROJECT_HOLD: String(isShared ? HOLD_SECONDS : 0),
      },
    });
    if ((await proc.exitCode) !== 0) {
      throw new Error(`Could not start preparing ${project.repo}`);
    }
  }

  /** Makes the folder a workspace moves to lead to it until it has moved. */
  async #linkNextFolder(): Promise<void> {
    const next = this.#nextFolder.get();
    if (next === undefined) {
      return;
    }
    const link = `mkdir -p "$(dirname '${next}')" && ln -sfn ${SANDBOX_CWD} '${next}'`;
    const proc = await this.#container.exec(["sh", "-c", link], { cwd: "/" });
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
    const proc = await this.#container.exec(["sh", "-c", link], { cwd: "/" });
    if ((await proc.exitCode) !== 0) {
      throw new Error(`Could not make the sandbox's folder ${folder}`);
    }
  }

  /** Leaves no container behind when it fails, as an agent would work in an empty folder and back that up. */
  async #restoreWorkspace(backup: Backup): Promise<void> {
    let reason = "";
    for (let tries = 0; tries < RESTORE_TRIES; tries++) {
      try {
        const object = await this.#files.get(backup.r2Key);
        if (object === null) {
          throw new Error("it is missing from R2");
        }
        const proc = await this.#container.exec(["bash", "-c", UNPACK], { stdin: object.body });
        const { stderr, exitCode } = await proc.output();
        if (exitCode === 0) {
          return;
        }
        throw new Error(new TextDecoder().decode(stderr).trim().split("\n").slice(-3).join("; "));
      } catch (error) {
        reason = formatError(error);
      }
    }
    await this.#container.destroy("its files could not be restored");
    const problem = `The files saved at ${new Date(backup.savedAt).toISOString()} could not be restored, so the sandbox was not started. The backup is untouched. ${reason}`;
    await this.#restored(problem);
    throw new Error(problem);
  }

  /** The bytes it downloaded, none when the machine had what was published; undefined if it failed. */
  async #loadKb(): Promise<number | undefined> {
    const published = (await this.#kb.head(KB_OBJECT)) ?? (await this.#kb.head(KB_TARBALL));
    if (published === null) {
      await this.#failKb("no snapshot published");
      return undefined;
    }
    const reuse = await this.#container.exec(["sh", "-c", KB_REUSE, "kb", published.etag]);
    if ((await reuse.exitCode) === 0) {
      return 0;
    }
    const object = await this.#kb.get(published.key);
    if (object === null) {
      await this.#failKb("no snapshot published");
      return undefined;
    }
    const load = await this.#container.exec(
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
    const proc = await this.#container.exec([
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
    this.#untouched = undefined;
    return this.#daemon(token, events);
  }

  async #daemon(
    token: string,
    events: TransportEvents,
    drain?: () => Promise<void>,
  ): Promise<Transport> {
    const serve = `${AWAIT_READY}; exec ${PI_ENV} serve --token ${token}`;
    const process = await this.#container.exec(["sh", "-c", serve], {
      stdin: "pipe",
      cwd: SANDBOX_CWD,
      env: { HOME: "/root", LANG: "C.UTF-8" },
    });
    if (process.stdin === null || process.stdout === null || process.stderr === null) {
      throw new Error("Container exec did not expose stdio streams");
    }
    const writer = process.stdin.getWriter();
    // oxlint-disable-next-line typescript/no-unsafe-argument -- @cloudflare/workers-types types Container exec stdout as ReadableStream<any>.
    void pump(process.stdout, (chunk) => events.data(chunk), drain).finally(() =>
      events.end("pi-env stdout closed"),
    );
    // oxlint-disable-next-line typescript/no-unsafe-argument -- @cloudflare/workers-types types Container exec stderr as ReadableStream<any>.
    void pump(process.stderr, (chunk) => events.log(new TextDecoder().decode(chunk)));
    void process.exitCode.then(
      (code) => events.end(`pi-env exited with code ${code}`),
      (error: unknown) => events.end(`pi-env failed: ${formatError(error)}`),
    );
    return {
      write: (bytes) => {
        void writer.write(bytes).catch(() => events.end("pi-env stdin closed"));
      },
      close: () => {
        void writer.close().catch(() => {});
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
