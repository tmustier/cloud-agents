import { Buffer } from "node:buffer";
import type { MachineProcess, ProcessOptions } from "./sandbox-machine";

declare const GUEST_SKILLS: { sha256: string; size: number; base64: string };
const archive = typeof GUEST_SKILLS === "object" ? GUEST_SKILLS : undefined;
export const SKILLS_SHA256 = archive?.sha256 ?? "";
export const SKILLS_SIZE = archive?.size ?? 0;

export function skillsArchive(): Response {
  if (!archive) {
    throw new Error("Skills are not bundled in this development build");
  }
  return new Response(Buffer.from(archive.base64, "base64"));
}

type Runtime = { digest: string; archive: () => Response };
type Run = (argv: Array<string>, options: ProcessOptions) => Promise<MachineProcess>;

const current = `[ -d /opt ] && cd /opt &&
  [ "$(cat skills/.runtime-version 2>/dev/null)" = "$1" ] &&
  [ -s skills/.runtime-files ] &&
  [ -s /usr/local/libexec/guest-browser-parts ] &&
  [ -s /etc/opt/chrome/policies/managed/cloud-agents.json ] &&
  [ -x /usr/local/libexec/install-browser.sh ] &&
  [ -x /usr/local/libexec/ensure-guest-browser ] &&
  [ -x /usr/bin/google-chrome ] && [ -x /usr/bin/google-chrome-stable ] &&
  [ -x /usr/bin/chromium ] && [ -x /usr/local/bin/agent-browser ] &&
  while IFS= read -r file; do test -f "$file" || exit 1; done < skills/.runtime-files`;

const install = `mkdir -p /opt
work=$(mktemp -d /opt/.runtime.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
cd "$work"
cat > runtime.tar.gz
echo "$1  runtime.tar.gz" | sha256sum -c -
tar --no-same-owner -xzf runtime.tar.gz
sh -e scripts/install-guest-runtime.sh "$1" "$2"`;

export async function ensureGuestRuntime(
  run: Run,
  runtime: Runtime = { digest: SKILLS_SHA256, archive: skillsArchive },
) {
  const version = runtime.digest;
  if (!version) {
    throw new Error("Guest runtime not bundled");
  }
  const check = await run(["sh", "-c", current, "runtime", version], { cwd: "/" });
  const result = await check.output();
  if (result.exitCode === 0) {
    return;
  }
  if (result.exitCode !== 1) {
    throw new Error(`Guest runtime check failed (${result.exitCode})`);
  }
  const bundle = runtime.archive();
  if (!bundle.ok || !bundle.body) {
    throw new Error("Missing guest runtime archive");
  }
  const update = await run(["sh", "-ec", install, "runtime", version, "/"], {
    cwd: "/",
    stdin: bundle.body,
  });
  const { exitCode, stderr } = await update.output();
  if (exitCode !== 0) {
    throw new Error(`Guest runtime update failed: ${new TextDecoder().decode(stderr)}`);
  }
}
