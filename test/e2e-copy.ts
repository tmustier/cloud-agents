import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The test Worker a live run deploys to, and the file that holds its secrets. */
export type E2eCopy = {
  worker: string;
  apiToken: string;
  secretsFile: string;
  /** Whether it stays for the next run in this checkout, which then deploys over it. */
  kept: boolean;
  release(): void;
};

/** `scripts/test-copy.sh` keeps a copy's secrets in this file, so it can delete one that the runs here kept. */
const KEPT = /^\.test-copy-(e2e-[a-z0-9-]+)\.env$/;

function secretOf(file: string, name: string): string | undefined {
  return new RegExp(`^${name}=(.+)$`, "m").exec(readFileSync(file, "utf8"))?.[1];
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** One run at a time per copy: another run in the same checkout takes another copy. */
function lock(root: string, name: string): (() => void) | undefined {
  const dir = join(root, ".wrangler", "e2e-locks");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
  } catch {
    const holder = Number(readFileSync(file, "utf8"));
    if (Number.isInteger(holder) && isAlive(holder)) {
      return undefined;
    }
    writeFileSync(file, String(process.pid));
  }
  return () => rmSync(file, { force: true });
}

/**
 * The copy this checkout kept from its last run, or a new one that it keeps. Deploying over a copy skips the minute or
 * more a new Worker's address and objects took to answer, and keeps its model sign-in. With `fresh`, a copy for this
 * run alone, deleted at its end.
 */
export function takeCopy(root: string, fresh: boolean): E2eCopy {
  const id = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  if (fresh) {
    const dir = mkdtempSync(join(tmpdir(), "cloud-agents-e2e-"));
    const secretsFile = join(dir, "secrets.env");
    const apiToken = randomBytes(24).toString("hex");
    writeFileSync(
      secretsFile,
      `API_TOKEN=${apiToken}\nPROFILE_KEY=${randomBytes(32).toString("hex")}\n`,
      { mode: 0o600 },
    );
    const release = () => rmSync(dir, { recursive: true, force: true });
    return { worker: `cloud-agents-test-${id}`, apiToken, secretsFile, kept: false, release };
  }
  const known = readdirSync(root)
    .flatMap((file) => {
      const name = KEPT.exec(file)?.[1];
      return name === undefined ? [] : [{ name, file: join(root, file) }];
    })
    .sort((a, b) => statSync(b.file).mtimeMs - statSync(a.file).mtimeMs);
  for (const { name, file } of known) {
    const apiToken = secretOf(file, "API_TOKEN");
    if (apiToken === undefined || secretOf(file, "PROFILE_KEY") === undefined) {
      continue;
    }
    const release = lock(root, name);
    if (release !== undefined) {
      return {
        worker: `cloud-agents-test-${name}`,
        apiToken,
        secretsFile: file,
        kept: true,
        release,
      };
    }
  }
  const name = `e2e-${id}`;
  const secretsFile = join(root, `.test-copy-${name}.env`);
  const apiToken = randomBytes(24).toString("hex");
  writeFileSync(
    secretsFile,
    `API_TOKEN=${apiToken}\nPROFILE_KEY=${randomBytes(32).toString("hex")}\n`,
    { mode: 0o600 },
  );
  const release = lock(root, name) ?? (() => {});
  return { worker: `cloud-agents-test-${name}`, apiToken, secretsFile, kept: true, release };
}
