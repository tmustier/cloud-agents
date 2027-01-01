import type { Ladder, Size } from "./sandbox-size";

export type ProcessOptions = {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  stdin?: ReadableStream<Uint8Array> | "pipe";
  stderr?: "ignore";
  /** For output that may be large: it comes whole, but what the command prints last may come after it ended. */
  largeOutput?: true;
  /**
   * An empty chunk then stands for output that was lost, where it was, instead of an error that ends the process; and
   * a process whose stream breaks off is followed again.
   */
  marksLoss?: true;
};

export type RangeSource = {
  size: number;
  read: (offset: number, length: number) => Promise<ReadableStream<Uint8Array>>;
};

/** The transport lost or corrupted output. The command itself may have run. */
export class ProcessOutputError extends Error {}

export type MachineProcess = {
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly stderr: ReadableStream<Uint8Array> | null;
  readonly exitCode: Promise<number>;
  output(): Promise<{ stdout: ArrayBuffer; stderr: ArrayBuffer; exitCode: number }>;
  kill(): void;
};

export const READY = "/run/sandbox-ready";
export const IMAGE = "/run/sandbox-image";

export type GuestAddress = { provider: "e2b" | "sailbox"; id: string };

/** A private route to the same policy and credentials, whether intercepted by the host or tunneled from the guest. */
export type MachineNetwork = {
  egress: () => Fetcher & {
    guestTunnel?: (address: GuestAddress) => Promise<Response>;
    guestTunnelClose?: (address: GuestAddress) => Promise<void>;
  };
  routed: boolean;
  allowedDomains?: ReadonlyArray<string>;
};

/** A managed Linux guest. A fresh start provides /workspace and pi-env; READY marks the end of network setup. */
export interface SandboxMachine {
  readonly running: boolean;
  readonly paused?: boolean;
  /** The latest remote start, including a failed install whose VM has already been removed. */
  readonly lastStart?: { from: "memory" | "image"; machineId?: string };
  readonly renewAt?: number;
  pause?(): Promise<void>;
  readonly image: string;
  readonly instance: string;
  /** Machines with fixed disk can select a memory tier independently of the billing instance. */
  readonly memoryTier?: { size: Size; memoryMib: number; vcpu: number };
  readonly sizes: Ladder;
  /** Gives the running machine a larger size without stopping it; false when it could not. */
  grow?(size: Size): Promise<boolean>;
  readonly network: "managed" | "proxy" | "offline";
  readonly builtInSkills: boolean;
  readonly antigravity: boolean;
  readonly desktop: boolean;
  readonly networkProbe?: string;
  readonly networkFailure?: AbortSignal;
  ensureNetwork?(): Promise<void>;
  readonly shellEnv: Record<string, string>;
  configure(network: MachineNetwork): Promise<void>;
  start(instance: string, snapshotId?: string): Promise<"fresh" | "resumed">;
  exec(argv: Array<string>, options?: ProcessOptions): Promise<MachineProcess>;
  /** Stages a file at a unique, caller-owned path. All writes settle before returning or throwing. */
  stageFile?(path: string, source: RangeSource): Promise<void>;
  fetch?(port: number, request: Request): Promise<Response>;
  snapshot?(name: string): Promise<{ id: string; size: number }>;
  monitor?(): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  destroy(reason: string): Promise<void>;
  allocation(instance: string, ms: number): number | undefined;
}

export const ENVIRONMENT_HOST = "environment.cloud-agents.internal";
/** Egress answers it at once, to say that the machine's requests reach it. */
export const NETWORK_CHECK_PATH = "/network";

export const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
