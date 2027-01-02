import type { SessionEvent, UsageCheck } from "./antigravity/bridge-client";
import type { SandboxProvider } from "./sandbox-provider";
import type { TrialFeature } from "./sandbox-trial";
import type { Cause, PreferredSize, Size } from "./sandbox-size";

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
export const CPU_BUSY = "/run/sandbox-cpu-busy";
const CPU_TIMES = "/proc/stat";
const COMMANDS = "/run/commands/*/pid /run/schedules/*/command";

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

type Allocation = {
  startedAt?: number;
  allocationUsd?: number;
  /** Of allocationUsd, what the time up with nothing running and no turn of its agent cost. */
  idleUsd?: number;
  idleMs?: { programs: number; busy: number };
};

type Attempt = { startedAt: number; instance: string; reason: WakeReason };
export type StartStage =
  | "prepare"
  | "start"
  | "restore"
  | "network"
  | "profile"
  | "launch"
  | "project";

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
      event: "sandbox_no_network";
      from?: SandboxStart["from"];
      machineId?: string;
      networkMs: number | undefined;
      networkFails?: string;
    } & Attempt)
  | ({
      event: "sandbox_ready";
      from: SandboxStart["from"];
      machineId?: string;
      totalMs: number;
      networkMs: number | undefined;
      network?: "got" | "none";
      replaced?: boolean;
      networkFails?: string;
      projectMs: number | undefined;
    } & Attempt)
  | {
      event: "sandbox_kb";
      instance: string;
      kbMs: number;
      kbBytes: number | undefined;
    }
  | {
      event: "sandbox_image";
      instance: string;
      imageMs: number;
      imageBytes: number;
      isKept: boolean;
      outside?: string;
    }
  | ({
      event: "sandbox_agy_session";
      instance: string;
      model: string;
      input?: number;
      cacheRead?: number;
      output?: number;
      cost?: number;
    } & Omit<SessionEvent, "type" | "seq" | "turn">)
  | ({
      event: "sandbox_agy_usage";
      instance: string;
      model: string;
    } & UsageCheck)
  | {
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
  cpu?: string;
  location?: string;
  from: "snapshot" | "image" | "memory";
  hasBackup: boolean;
  projectImage?: "new" | "layer" | "failed";
  snapshotUnused?: "unsupported" | "none" | "image" | "moves" | "profile";
  snapshotFailure?: string;
  totalMs: number;
  restoreMs: number;
  launchMs: number;
};
