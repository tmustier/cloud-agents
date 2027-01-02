import type { Ladder, Size } from "./sandbox-size";

export type ProcessOptions = {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  stdin?: ReadableStream<Uint8Array> | "pipe";
  stderr?: "ignore";
  largeOutput?: true;
  marksLoss?: true;
};

export type RangeSource = {
  size: number;
  read: (offset: number, length: number) => Promise<ReadableStream<Uint8Array>>;
};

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

export type MachineNetwork = {
  egress: () => Fetcher & {
    guestTunnel?: (address: GuestAddress) => Promise<Response>;
    guestTunnelClose?: (address: GuestAddress) => Promise<void>;
  };
  routed: boolean;
  allowedDomains?: ReadonlyArray<string>;
};

export interface SandboxMachine {
  readonly running: boolean;
  readonly paused?: boolean;
  readonly lastStart?: { from: "memory" | "image"; machineId?: string };
  readonly renewAt?: number;
  pause?(): Promise<void>;
  readonly image: string;
  readonly instance: string;
  readonly memoryTier?: { size: Size; memoryMib: number; vcpu: number };
  readonly sizes: Ladder;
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
  stageFile?(path: string, source: RangeSource): Promise<void>;
  fetch?(port: number, request: Request): Promise<Response>;
  snapshot?(name: string): Promise<{ id: string; size: number }>;
  monitor?(): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  destroy(reason: string): Promise<void>;
  allocation(instance: string, ms: number): number | undefined;
}

export const ENVIRONMENT_HOST = "environment.cloud-agents.internal";
export const NETWORK_CHECK_PATH = "/network";

export const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
