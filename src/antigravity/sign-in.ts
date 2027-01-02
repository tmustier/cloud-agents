import { shortened } from "../clip.ts";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import type { AgentRecord } from "../protocol";
import type { SignIn } from "../models";

export const ANTIGRAVITY = "antigravity";

export const ANTIGRAVITY_SIGN_IN: SignIn = {
  provider: ANTIGRAVITY,
  name: "Google Antigravity",
  subscription: "Google AI plan, in Antigravity",
  signsIn: true,
  takesKey: false,
};

/**
 * The path at the sandbox's own host (`ENVIRONMENT_HOST`) where the sign-in's files are put and fetched, as base64 of
 * a gzipped tar of them under the home directory.
 */
export const SIGN_IN_PATH = "/antigravity";

/** The path at the same host where an agent's machine keeps the memory of the CLI's session, and a new one gets it. */
export const MEMORY_PATH = "/antigravity/memory";

/** Where that memory is stored, beside the backups of the agent's workspace. */
export const memoryKey = (owner: string, agentId: string): string =>
  `workspaces/${owner}/${agentId}/antigravity.tar.zst`;

// agent-default (not a user rule): 2026-12-26 — far above what the CLI keeps of a sign-in, a few kilobytes.
export const MOST_SIGN_IN_CHARS = 1024 * 1024;

/** The machine `owner` signs in on. It is no agent: it has no conversation and holds no work. */
export function signInMachine(owner: string): string {
  return `antigravity-sign-in:${owner}`;
}

export const AGY = "/opt/agy/agy";
export const PROXY = "http://127.0.0.1:7421";
/** Carries the ticket that lets a machine store or fetch the sign-in's files. */
export const SIGN_IN_HEADER = "X-Antigravity-Start";

const SIGN_INS = "/run/antigravity-sign-in";
/** The folder of one sign-in, which `AGY_ATTEMPT` names. The CLI keeps everything it writes under its home there. */
const ATTEMPT = `${SIGN_INS}/$AGY_ATTEMPT`;

/**
 * Bash that leaves the CLI installed and its connections going out as it makes them (`leavesUntouched`). The CLI
 * updates itself where it runs; here it must not, between a sign-in's two steps. Its installer fails when two run at
 * once. What keeps running gets no hold of the lock.
 */
export const WITH_AGY = `
export HOME=/root AGY_CLI_DISABLE_AUTO_UPDATE=true HTTPS_PROXY=${PROXY}
exec 9>/run/agy.lock && flock 9
is_proxying() { curl -fsS -m 2 ${PROXY}/ready >/dev/null 2>&1; }
if ! is_proxying; then
  if [ -x /usr/local/sbin/browser-proxy ]; then
    (setsid nohup /usr/local/sbin/browser-proxy >/tmp/agy-proxy.log 2>&1 9>&- &)
  else
    (setsid nohup node /usr/local/sbin/browser-proxy.ts >/tmp/agy-proxy.log 2>&1 9>&- &)
  fi
  for _ in $(seq 50); do is_proxying && break; sleep 0.2; done
fi
if [ ! -x ${AGY} ]; then
  mkdir -p /opt/agy
  curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /opt/agy >/tmp/agy-install.log 2>&1 \\
    || { echo "FAILED The Antigravity CLI could not be installed: $(tail -n 1 /tmp/agy-install.log)"; exit 0; }
fi
exec 9>&-`;

/** Starts the CLI's own sign-in and prints what it says, with Google's link in it. The CLI then waits for a code. */
export const START_SIGN_IN = `${WITH_AGY}
mkdir -p "${ATTEMPT}/home" && cd "${ATTEMPT}" && mkfifo in || { echo "FAILED The sign-in has no folder on its machine."; exit 0; }
export HOME="$PWD/home"
setsid nohup sh -c 'echo $$ >group; sleep 900 >in & ${AGY} login --no-browser <in >out 2>&1; echo $? >exit' >/dev/null 2>&1 &
for _ in $(seq 100); do
  grep -q 'https://accounts.google.com/' out 2>/dev/null && break
  [ -e exit ] && break
  sleep 0.2
done
cat out`;

// The CLI keeps conversations, logs, caches and the skills it ships with beside its sign-in; none of them is one.
const NOT_THE_SIGN_IN = [
  "builtin",
  "log",
  "crashes",
  "media_cas",
  "conversations",
  "brain",
  "implicit",
  "conversation_summaries.db*",
]
  .map((name) => `--exclude=.gemini/antigravity-cli/${name}`)
  .join(" ");

/**
 * Gives the waiting CLI the code in `AGY_CODE`, and once it is signed in puts the files it keeps that in at
 * `SIGN_IN_PATH`, after checking that they alone sign a CLI in under another home, as they have to in a sandbox.
 * Prints `OK` and the models the plan has, or `FAILED` and why.
 */
export function finishSignIn(ca: string, host: string): string {
  return `${WITH_AGY}
cd "${ATTEMPT}" 2>/dev/null || { echo "FAILED No sign-in was waiting for a code. Start again."; exit 0; }
said() { grep -v '^$' out | tail -n 1 | cut -c1-200; }
[ ! -e exit ] || { echo "FAILED $(said)"; exit 0; }
kill -0 "$(cat group)" 2>/dev/null || { echo "FAILED The Antigravity CLI no longer waits for a code. Start again."; exit 0; }
timeout 5 sh -c 'printf "%s\\n" "$AGY_CODE" >in' || { echo "FAILED The Antigravity CLI took no code."; exit 0; }
for _ in $(seq 300); do [ -e exit ] && break; sleep 0.2; done
[ -e exit ] || { echo "FAILED The Antigravity CLI did not answer within a minute."; exit 0; }
[ "$(cat exit)" = 0 ] || { echo "FAILED $(said)"; exit 0; }
tar -czf kept.tgz -C home ${NOT_THE_SIGN_IN} .gemini
mkdir -p elsewhere && tar -xzf kept.tgz -C elsewhere
export HOME="$PWD/elsewhere"
${AGY} login --status >/dev/null 2>&1 || {
  echo "FAILED Signed in, but not by the files the CLI keeps under ~/.gemini: $(tar -tzf kept.tgz | grep -v '/$' | tr '\\n' ' ' | cut -c1-600)"
  exit 0
}
base64 -w 0 kept.tgz | curl -fsS --noproxy '*' --retry 2 --cacert ${ca} -X PUT -H "${SIGN_IN_HEADER}: $AGY_ATTEMPT" --data-binary @- https://${host}${SIGN_IN_PATH} >/dev/null \\
  || { echo "FAILED The sign-in could not be stored."; exit 0; }
echo OK
timeout 20 ${AGY} models 2>/dev/null | head -n 60`;
}

// agent-rule (not a user rule): 2026-12-27 — Thomas agreed to isolation; only the owner's Antigravity sandbox starting its CLI gets the sign-in.
export function usesAntigravity(
  owner: string,
  agentId: string,
  record: Pick<AgentRecord, "id" | "owner" | "model" | "target" | "archivedAt"> | undefined,
): boolean {
  return (
    record !== undefined &&
    record.id === agentId &&
    record.owner === owner &&
    record.archivedAt === undefined &&
    (record.target ?? "sandbox") === "sandbox" &&
    record.model.startsWith(`${ANTIGRAVITY}/`) &&
    record.model.slice(ANTIGRAVITY.length + 1).trim() !== ""
  );
}

/** Bash that stops startup if the owner's current sign-in cannot be installed. */
export function takeSignIn(ca: string, host: string): string {
  return `if ! curl -fsS --noproxy '*' --cacert ${ca} -H "${SIGN_IN_HEADER}: $AGY_START" -o /run/antigravity.b64 https://${host}${SIGN_IN_PATH} ||
   ! (set -o pipefail; base64 -d /run/antigravity.b64 | tar -xz -C /root); then
  rm -f /run/antigravity.b64
  echo "FAILED The Antigravity CLI could not load your sign-in."
  exit 0
fi
unset AGY_START
rm -f /run/antigravity.b64`;
}

/** What a sign-in step printed: Google's link, or why there is none. */
export function linkIn(said: string): { url: string } | { error: string } {
  const url = /https:\/\/accounts\.google\.com\/\S+/.exec(said)?.[0];
  if (url !== undefined) {
    return { url };
  }
  return {
    error: failureIn(said) ?? lastLine(said) ?? "The Antigravity CLI didn’t return a sign-in link.",
  };
}

/** Why the last step failed, when it says so. */
export function failureIn(said: string): string | undefined {
  const failed = /^FAILED (.*)$/m.exec(said)?.[1];
  if (failed === undefined) {
    return undefined;
  }
  if (failed.includes("timed out")) {
    return "The Antigravity CLI waits five minutes for the code, and they were over. Start again.";
  }
  if (failed.includes("invalid_grant")) {
    return "Google did not take that code. Start again, and paste the code from the new link.";
  }
  return failed.replace(/^Error: /, "");
}

/** The models listed after `OK`, as the CLI printed them. */
export function modelsIn(said: string): string | undefined {
  const [, models] = said.split(/^OK$/m);
  return models?.trim() || undefined;
}

function lastLine(text: string): string | undefined {
  return shortened(text.trim().split("\n").at(-1) ?? "", 200) || undefined;
}

// agent-default (not a user rule): 2026-12-29 — how long the CLI may take to end by itself before it is killed.
const END_SECONDS = 5;

/**
 * Bash that leaves nothing of one sign-in on the machine, which then stops by itself when nobody uses it. The folder
 * goes last, as a CLI that is still ending may write to it. A machine's init may leave ended processes as zombies.
 */
export const END_SIGN_IN = `cd "${ATTEMPT}" 2>/dev/null || exit 0
group=$(cat group)
is_running() { pgrep -g "$group" -r R,S,D,T,t >/dev/null 2>&1; }
for signal in TERM KILL; do
  kill -s "$signal" -- "-$group" 2>/dev/null
  for _ in $(seq ${END_SECONDS * 20}); do is_running || break 2; sleep 0.05; done
done
cd / && rm -rf "${ATTEMPT}"`;

/** Runs bash on the machine of a sign-in and gives what it printed. */
export type RunOnMachine = (script: string, env: Record<string, string>) => Promise<string>;

/**
 * Signs in to Antigravity with the CLI's own flow: the person opens Google's link and gives the code it ends with.
 * The CLI exchanges it and its files reach `Control` from the machine itself. Resolves with the plan's models.
 */
export async function signInToAntigravity(
  run: RunOnMachine,
  interaction: AuthInteraction,
  finish: string,
): Promise<string | undefined> {
  interaction.notify({ type: "progress", message: "Starting the Antigravity CLI…" });
  const link = linkIn(await run(START_SIGN_IN, {}));
  interaction.signal?.throwIfAborted();
  if ("error" in link) {
    throw new Error(link.error);
  }
  interaction.notify({ type: "auth_url", url: link.url });
  const code = await interaction.prompt({
    type: "text",
    message:
      "Sign in there, then paste the code Google shows. The Antigravity CLI waits five minutes for it.",
    placeholder: "4/0A…",
    ...(interaction.signal !== undefined && { signal: interaction.signal }),
  });
  const said = await run(finish, { AGY_CODE: code.trim() });
  const failure = failureIn(said);
  if (failure !== undefined || !/^OK$/m.test(said)) {
    throw new Error(failure ?? lastLine(said) ?? "The Antigravity CLI did not sign in.");
  }
  return modelsIn(said);
}

/** Which sign-in of each owner may store its files: the newest, by its own ticket, until it ends or is cancelled. */
export class SignInTickets {
  readonly #newest = new Map<string, { ticket: string; signal: AbortSignal | undefined }>();

  issue(owner: string, signal?: AbortSignal): string {
    const ticket = crypto.randomUUID();
    this.#newest.set(owner, { ticket, signal });
    return ticket;
  }

  allows(owner: string, ticket: string): boolean {
    const newest = this.#newest.get(owner);
    return newest?.ticket === ticket && newest.signal?.aborted !== true;
  }

  end(owner: string, ticket: string): void {
    if (this.#newest.get(owner)?.ticket === ticket) {
      this.#newest.delete(owner);
    }
  }
}
