import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { normalizeRunnerId } from "../src/runner-protocol.ts";
import { resolveLocalPiEnvBinary } from "./runner.ts";

const ENTRY = join("cli", "runner-daemon.ts");

/** Where runner `id` keeps its own copies, `current` being a link to the one in use. */
export function runnerHome(id: string): string {
  const data =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.env["XDG_DATA_HOME"] || join(homedir(), ".local", "share");
  return join(data, "cloud-agents", "runner", id);
}

/**
 * Copies the runner's code and helper out of the checkout at `repo`, tries the copy in `cwd`, and only then makes it
 * the one that starts. Answers the program to run, whose path stays the same from copy to copy.
 */
export async function installRunnerCopy(
  repo: string,
  home: string,
  cwd: string,
  helper: string,
): Promise<string> {
  const copy = join(home, new Date().toISOString().replaceAll(/[-:.]/g, ""));
  mkdirSync(join(copy, "bin"), { recursive: true });
  try {
    for (const part of ["cli", "src", "package.json"]) {
      cpSync(join(repo, part), join(copy, part), { recursive: true });
    }
    cpSync(helper, join(copy, "bin", "pi-env"));
    chmodSync(join(copy, "bin", "pi-env"), 0o755);
    const trial = spawn(process.execPath, [join(copy, ENTRY), "--try", "--cwd", cwd], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let errors = "";
    trial.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString("utf8");
    });
    await once(trial, "close");
    if (trial.exitCode !== 0) {
      throw new Error(`The new copy of the runner does not work: ${errors.trim()}`);
    }
  } catch (error) {
    rmSync(copy, { recursive: true, force: true });
    throw error;
  }
  const link = join(home, `.${basename(copy)}`);
  symlinkSync(basename(copy), link);
  renameSync(link, join(home, "current"));
  return join(home, "current", ENTRY);
}

/** Deletes the copies that came before the running one. */
export function removeOlderCopies(running: string): void {
  const home = dirname(running);
  for (const name of readdirSync(home)) {
    if (/^\d{8}T\d+Z$/.test(name) && name < basename(running)) {
      rmSync(join(home, name), { recursive: true, force: true });
    }
  }
}

/** Whether `current` leads to another copy than the one at `running`. */
export function isReplaced(running: string): boolean {
  const current = join(dirname(running), "current");
  return existsSync(current) && realpathSync(current) !== realpathSync(running);
}

if (import.meta.main) {
  const [id = "", cwd = homedir()] = process.argv.slice(2);
  const repo = join(import.meta.dirname, "..");
  console.log(
    await installRunnerCopy(
      repo,
      runnerHome(normalizeRunnerId(id)),
      cwd,
      resolveLocalPiEnvBinary(),
    ),
  );
}
