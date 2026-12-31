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

/**
 * Keeps the highest memory that programs held, without the file cache that fills the rest and that the kernel gives
 * back when they need it: the memory a smaller machine would have to have. Part of the container's entrypoint.
 */
// agent-default (not a user rule): 2026-12-27 — every 5 seconds; a briefer peak goes unseen.
export const SAMPLE_MEMORY = `(while :; do a=$(sed -n 's/^anon //p' ${STAT}); p=$(cat ${PEAK} 2>/dev/null || echo 0); [ "\${a:-0}" -gt "$p" ] && echo "$a" > ${PEAK}; sleep 5; done) >/dev/null 2>&1 &`;

/** Prints `key value` lines that `parseUsage` reads. */
export const READ_USAGE = [
  `echo "peak $(cat ${PEAK} 2>/dev/null || echo 0)"`,
  `sed -n 's/^\\(anon\\|file\\) /\\1 /p' ${STAT}`,
  `if test -r /sys/fs/cgroup/memory.events; then sed -n 's/^oom_kill /oom /p' /sys/fs/cgroup/memory.events; else sed -n 's/^oom_kill /oom /p' /proc/vmstat; fi`,
  `if test -d ${OFFLINE_HINT}; then echo "offline 1"; fi`,
  `echo "disk $(df -B1 --output=used / | tail -1)"`,
].join("; ");

export type SandboxUsage = {
  offline?: boolean;
  peakAnon: number;
  anon: number;
  file: number;
  oomKills: number;
  diskUsed: number;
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
  };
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
  /** What the machine started from: its own snapshot, a project's shared setup, or the bare image. */
  from: "snapshot" | "setup" | "image" | "memory";
  hasBackup: boolean;
  /** Why a start with a backup didn't begin from its container snapshot: none was kept, it was of another image, … */
  snapshotUnused?: "unsupported" | "none" | "image" | "moves" | "profile";
  /** Why starting from the snapshot failed, so that it began from the image instead. */
  snapshotFailure?: string;
  totalMs: number;
  restoreMs: number;
  launchMs: number;
};
