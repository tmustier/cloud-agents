import type { SandboxMachine } from "./sandbox-machine";
import browser from "../container/desktop/desktop-chrome.py?raw";
import script from "./chrome-profile.py?raw";
import { formatError } from "./parse";

export type ChromeProfile = { name: string; id: string };

export function profileName(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9-]{3,32}$/.test(value) ? value : undefined;
}

export function profileKey(owner: string, profile: ChromeProfile): string {
  return `profiles/${owner}/${profile.id}`;
}

export type ProfileAccess = {
  selected: () => ChromeProfile | undefined;
  load: (profile: ChromeProfile) => Promise<ReadableStream<Uint8Array> | null | undefined>;
  select: (profile: ChromeProfile | undefined) => void;
  save: (profile: ChromeProfile, body: ReadableStream, size: number) => Promise<boolean>;
};

const DIRECTORY = "/root/.config/desktop-chrome";
const ARCHIVE = "/run/desktop-profile.tar.gz";
// agent-default (not a user rule): 2026-12-26 — Amp's interval for full profile saves.
const EVERY_MS = 2 * 60_000;

export type ProfileSavePhase =
  | { readonly kind: "idle" }
  | { readonly kind: "saving"; readonly stopping: boolean };

type ActiveSave = {
  readonly stopping: boolean;
  readonly done: Promise<void>;
};

type ProfileMachine = Pick<SandboxMachine, "running" | "exec">;

export class SandboxProfile {
  readonly #machine: ProfileMachine;
  readonly #access: ProfileAccess;
  readonly #tell: (notice: string) => void;
  #timer?: ReturnType<typeof setTimeout>;
  #active?: ActiveSave;
  #queuedStop?: Promise<void>;
  #until = 0;

  constructor(machine: ProfileMachine, access: ProfileAccess, tell: (notice: string) => void) {
    this.#machine = machine;
    this.#access = access;
    this.#tell = tell;
  }

  get phase(): ProfileSavePhase {
    return this.#active === undefined
      ? { kind: "idle" }
      : { kind: "saving", stopping: this.#active.stopping };
  }

  get selected() {
    return this.#access.selected();
  }

  select(profile: ChromeProfile | undefined): void {
    this.#access.select(profile);
  }

  async restore(): Promise<void> {
    const profile = this.selected;
    if (!profile) {
      return;
    }
    const body = await this.#access.load(profile);
    if (body === undefined) {
      this.#access.select(undefined);
      return;
    }
    const proc = await this.#machine.exec(
      ["python3", "-I", "-c", script, body ? "restore" : "create", DIRECTORY],
      body ? { stdin: body } : {},
    );
    if ((await proc.exitCode) !== 0) {
      throw new Error(`Could not restore Chrome profile ${profile.name}`);
    }
  }

  active(duration: number): void {
    this.#until = Date.now() + duration;
    this.#schedule();
  }

  #schedule(): void {
    if (!this.selected || this.#timer || !this.#machine.running || Date.now() >= this.#until) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.save()
        .catch((error: unknown) => this.#tell(`Chrome profile not saved: ${formatError(error)}`))
        .finally(() => this.#schedule());
    }, EVERY_MS);
  }

  async saveWithWarning(stopping: boolean): Promise<string | undefined> {
    try {
      await this.save(stopping);
      return undefined;
    } catch (error) {
      const warning = `Chrome profile not saved: ${formatError(error)}`;
      this.#tell(warning);
      return warning;
    }
  }

  async save(stopping = false): Promise<void> {
    const profile = this.selected;
    if (!profile || !this.#machine.running) {
      return;
    }
    if (stopping) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#until = 0;
      if (this.#active?.stopping === true) {
        return this.#active.done;
      }
      if (this.#queuedStop !== undefined) {
        return this.#queuedStop;
      }
      if (this.#active !== undefined) {
        const prior = this.#active.done;
        const queued = prior
          .catch(() => undefined)
          .then(() => {
            const latest = this.selected;
            if (!latest || !this.#machine.running) {
              return;
            }
            return this.#runSave(latest, true);
          })
          .finally(() => {
            if (this.#queuedStop === queued) {
              this.#queuedStop = undefined;
            }
          });
        this.#queuedStop = queued;
        return queued;
      }
      return this.#runSave(profile, true);
    }
    if (this.#active !== undefined) {
      return this.#active.done;
    }
    return this.#runSave(profile, false);
  }

  #runSave(profile: ChromeProfile, stopping: boolean): Promise<void> {
    const done = this.#upload(profile, stopping).finally(() => {
      if (this.#active?.done === done) {
        this.#active = undefined;
      }
    });
    this.#active = { stopping, done };
    return done;
  }

  async #upload(profile: ChromeProfile, stopping: boolean): Promise<void> {
    if (stopping) {
      // Chrome batches writes to its cookie store until shutdown.
      // agent-default (not a user rule): 2026-12-26 — don't let a hung browser prevent sandbox shutdown.
      const close = await this.#machine.exec([
        "sh",
        "-c",
        `if [ -d /run/desktop ]; then if [ -x /usr/local/sbin/desktop-chrome ]; then exec timeout 15 flock /run/desktop/lock /usr/local/sbin/desktop-chrome close "$2"; fi; exec timeout 15 flock /run/desktop/lock python3 -I -c "$1" close "$2"; fi`,
        "close-chrome",
        browser,
        DIRECTORY,
      ]);
      if ((await close.exitCode) !== 0) {
        this.#tell("Chrome did not finish closing. Recent profile changes may be missing.");
      }
    }
    const proc = await this.#machine.exec([
      "python3",
      "-I",
      "-c",
      script,
      "save",
      DIRECTORY,
      ARCHIVE,
    ]);
    const { stdout, exitCode } = await proc.output();
    const size = Number(new TextDecoder().decode(stdout));
    if (exitCode !== 0 || !Number.isSafeInteger(size) || size < 0) {
      throw new Error(`Could not pack Chrome profile ${profile.name}`);
    }
    if (size === 0) {
      return;
    }
    try {
      const upload = await this.#machine.exec(["cat", ARCHIVE]);
      if (upload.stdout === null) {
        throw new Error("Chrome profile is unreadable");
      }
      const body: ReadableStream = upload.stdout;
      if (!(await this.#access.save(profile, body, size))) {
        this.#tell(`Chrome profile ${profile.name} was deleted. Its changes will not be saved.`);
      }
    } finally {
      const clean = await this.#machine.exec(["rm", "-f", ARCHIVE]);
      await clean.exitCode;
    }
  }
}
