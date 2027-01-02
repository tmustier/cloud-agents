import type { SessionEvent, UsageCheck } from "./antigravity/bridge-client";
import type { SandboxProvider } from "./sandbox-provider";
import type { TrialFeature } from "./sandbox-trial";
import type { Cause, PreferredSize, Size } from "./sandbox-size";

/** What started a sandbox. */
export type WakeReason =
  | "tools"
  | "script"
  | "terminal"
  | "daemon"
  | "desktop"
  | "files"
  | "prepare";

export const OFFLINE_HINT = "/run/sandbox-offline";
const PEAK = "/run/sandbox-peak-anon";
const STAT = "/sys/fs/cgroup/memory.stat";
/** Seconds that commands kept every CPU busy, then over half of them; removed when the machine gets more. */
export const CPU_BUSY = "/run/sandbox-cpu-busy";
const CPU_TIMES = "/proc/stat";
const COMMANDS = "/run/commands/*/pid /run/schedules/*/command";

/**
 * Keeps the highest memory that programs held, without the file cache that fills the rest and that the kernel gives
 * back when they need it: the memory a smaller machine would have to have. Also counts how long commands that an agent
 * waits for kept the CPUs busy. Part of the container's entrypoint.
 */
// agent-default (not a user rule): 2026-12-27 — every 5 seconds; a briefer peak goes unseen.
// agent-default (not a user rule): 2026-12-31 — CPUs are busy from 90%, and only spells of a minute or more count.
export const sampleUsage = ({
  peak = PEAK,
  stat = STAT,
  times = CPU_TIMES,
  commands = COMMANDS,
  busy = CPU_BUSY,
  seconds = 5,
} = {}) => `(c=0; b=0; s=0; l=0; while :; do a=$(sed -n 's/^anon //p' ${stat}); p=$(cat ${peak} 2>/dev/null || echo 0); [ "\${a:-0}" -gt "$p" ] && echo "$a" > ${peak}
read -r _ us ni sy id io iq si st _ < ${times}; t=$((us + ni + sy + id + io + iq + si + st)); w=$((t - id - io)); d=$((t - c)); e=$((w - b)); [ $c -gt 0 ] && [ $((e * 2)) -gt $d ] && l=$((l + 5)) || l=0; [ $l -gt 0 ] && [ $((e * 10)) -ge $((d * 9)) ] && s=$((s + 5)) || s=0; c=$t; b=$w
if [ $l -ge 60 ]; then for f in ${commands}; do if [ -e "$f" ] && [ ! -e "\${f%/*}/exit" ]; then read -r x y 2>/dev/null < ${busy} || { x=0; y=0; }; [ $s -lt 60 ] || x=$((x + (s == 60 ? 60 : 5))); echo "$x $((y + (l == 60 ? 60 : 5)))" > ${busy}; break; fi; done; fi
sleep ${seconds}; done) >/dev/null 2>&1 &`;
export const SAMPLE_USAGE = sampleUsage();

/** Prints `key value` lines that `parseUsage` reads. */
export const READ_USAGE = [
  `echo "peak $(cat ${PEAK} 2>/dev/null || echo 0)"`,
  `sed -n 's/^\\(anon\\|file\\) /\\1 /p' ${STAT}`,
  `if test -r /sys/fs/cgroup/memory.events; then sed -n 's/^oom_kill /oom /p' /sys/fs/cgroup/memory.events; else sed -n 's/^oom_kill /oom /p' /proc/vmstat; fi`,
  `if test -d ${OFFLINE_HINT}; then echo "offline 1"; fi`,
  `if read -r x y < ${CPU_BUSY}; then echo "cpuFull $x"; echo "cpuHalf $y"; fi 2>/dev/null`,
  `echo "disk $(df -B1 --output=used / | tail -1)"`,
].join("; ");

export type SandboxUsage = {
  offline?: boolean;
  peakAnon: number;
  anon: number;
  file: number;
  oomKills: number;
  diskUsed: number;
  /** How long commands kept every CPU busy, and over half of them, in spells of a minute or more. */
  cpuFullSeconds?: number;
  cpuHalfSeconds?: number;
};

export function parseUsage(output: string): SandboxUsage {
  const values = new Map<string, number>();
  for (const line of output.split("\n")) {
    const [key, value] = line.trim().split(/\s+/);
    const number = Number(value);
    if (key !== undefined && key !== "" && Number.isFinite(number)) {
      values.set(key, number);
    }
  }
  const anon = values.get("anon") ?? 0;
  return {
    ...(values.get("offline") === 1 && { offline: true }),
    peakAnon: Math.max(values.get("peak") ?? 0, anon),
    anon,
    file: values.get("file") ?? 0,
    oomKills: values.get("oom") ?? 0,
    diskUsed: values.get("disk") ?? 0,
    ...(values.has("cpuHalf") && {
      cpuFullSeconds: values.get("cpuFull") ?? 0,
      cpuHalfSeconds: values.get("cpuHalf") ?? 0,
    }),
  };
}

/** The processor and, on Cloudflare, the place of a machine, as `key value` lines that `parseHardware` reads. */
export const READ_HARDWARE = [
  "sed -n '/^model name/{s/^[^:]*: */cpu /p;q;}' /proc/cpuinfo",
  // https://developers.cloudflare.com/containers/platform-details/environment-variables/
  String.raw`tr '\0' '\n' < /proc/1/environ | sed -n 's/^CLOUDFLARE_LOCATION=/location /p'`,
].join("; ");

export function parseHardware(output: string) {
  const cpu = /^cpu (.{1,100})$/m.exec(output)?.[1];
  const location = /^location (\w{1,20})$/m.exec(output)?.[1];
  return { ...(cpu !== undefined && { cpu }), ...(location !== undefined && { location }) };
}

type Allocation = { startedAt?: number; allocationUsd?: number };

type Attempt = { startedAt: number; instance: string; reason: WakeReason };
export type StartStage =
  | "prepare"
  | "start"
  | "restore"
  | "network"
  | "profile"
  | "launch"
  | "project";

/** What is kept of a sandbox's life, to choose its size and how long it stays up by. */
export type SandboxEvent = { provider?: SandboxProvider; trialArm?: SandboxProvider } & (
  | { event: "sandbox_assigned"; instance: string }
  | { event: "sandbox_fallback"; instance: string; feature: TrialFeature }
  | ({ event: "sandbox_starting" } & Attempt)
  | ({
      event: "sandbox_failed";
      stage: StartStage;
      from?: SandboxStart["from"];
      machineId?: string;
      totalMs: number;
    } & Attempt)
  | ({ event: "sandbox_started" } & SandboxStart)
  | ({
      /** A new machine whose requests reached no Egress for as long as it waited, which is put away for another. */
      event: "sandbox_no_network";
      from?: SandboxStart["from"];
      machineId?: string;
      networkMs: number | undefined;
      networkFails?: string;
    } & Attempt)
  | ({
      /** How long after a start its project was set up. */
      event: "sandbox_ready";
      from: SandboxStart["from"];
      machineId?: string;
      totalMs: number;
      /** How long the machine waited for its requests to reach Egress before it let anything run. */
      networkMs: number | undefined;
      /** Whether a request got through in the end; missing from machines started before it was said. */
      network?: "got" | "none";
      /** It replaced a machine that got no network. */
      replaced?: boolean;
      /** What its failed attempts met meanwhile: curl's exit code, the HTTP status and how often, as `6:000x12`. */
      networkFails?: string;
      projectMs: number | undefined;
    } & Attempt)
  | {
      event: "sandbox_kb";
      instance: string;
      kbMs: number;
      /** What the knowledge base's load downloaded: 0 when the machine had the published image. */
      kbBytes: number | undefined;
    }
  | {
      /** What an agent's prepared workspace came to as an image for others. */
      event: "sandbox_image";
      instance: string;
      imageMs: number;
      imageBytes: number;
      isKept: boolean;
      /** A file that setup wrote outside the workspace, for which it runs on every machine. */
      outside?: string;
    }
  | ({
      /**
       * What became of the Antigravity CLI's session as a turn began (`SessionEvent` of its bridge), with what the
       * request after it read: all of the conversation anew unless changes were only told.
       */
      event: "sandbox_agy_session";
      instance: string;
      model: string;
      input?: number;
      cacheRead?: number;
      output?: number;
      cost?: number;
    } & Omit<SessionEvent, "type" | "seq" | "turn">)
  | ({
      /** How the usage a turn of the Antigravity CLI counted compares with what it wrote down in its own database. */
      event: "sandbox_agy_usage";
      instance: string;
      model: string;
    } & UsageCheck)
  | {
      /** A count of the Antigravity CLI that can't be true, such as a request larger than its context window. */
      event: "sandbox_agy_impossible";
      instance: string;
      model: string;
      why: string;
      size: number;
      input: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
    }
  | ({
      event: "sandbox_usage";
      instance: string;
      moveTo?: Size;
      causes?: Array<Cause>;
    } & SandboxUsage &
      Allocation)
  | ({
      event: "sandbox_stopped";
      instance: string;
      why: "idle" | "scripts" | "asked";
    } & Allocation)
  | ({
      /** It ended without being asked to, for the reason that Cloudflare gives. */
      event: "sandbox_stopped";
      instance: string;
      why: "lost";
      reason: string;
    } & Allocation)
);

export type SandboxStart = Attempt & {
  machineId?: string;
  preferred?: PreferredSize;
  memoryMib?: number;
  diskMb?: number;
  vcpu?: number;
  /** The processor's name, and where Cloudflare placed the machine. */
  cpu?: string;
  location?: string;
  /** What the machine started from: its own snapshot, its memory, or the bare image. */
  from: "snapshot" | "image" | "memory";
  hasBackup: boolean;
  /** Whether its workspace is on a project image: a new agent's, or one that came back with its layer. */
  projectImage?: "new" | "layer" | "failed";
  /** Why a start with a backup didn't begin from its container snapshot: none was kept, it was of another image, … */
  snapshotUnused?: "unsupported" | "none" | "image" | "moves" | "profile";
  /** Why starting from the snapshot failed, so that it began from the image instead. */
  snapshotFailure?: string;
  totalMs: number;
  restoreMs: number;
  launchMs: number;
};
