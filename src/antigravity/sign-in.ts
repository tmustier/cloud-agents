import type { AuthInteraction } from "@earendil-works/pi-ai";
import type { AgentRecord } from "../protocol";
import type { SignIn } from "../models";

export const ANTIGRAVITY = "antigravity";

export const ANTIGRAVITY_SIGN_IN: SignIn = {
  provider: ANTIGRAVITY,
  name: "Google Antigravity",
  subscription: "Google AI plan, in Antigravity",
  takesKey: false,
};

/**
 * The path at the sandbox's own host (`ENVIRONMENT_HOST`) where the sign-in's files are put and fetched, as base64 of
 * a gzipped tar of them under the home directory.
 */
export const SIGN_IN_PATH = "/antigravity";

// agent-default (not a user rule): 2026-12-26 — far above what the CLI keeps of a sign-in, a few kilobytes.
export const MOST_SIGN_IN_CHARS = 1024 * 1024;

/** The machine `owner` signs in on. It is no agent: it has no conversation and holds no work. */
export function signInMachine(owner: string): string {
  return `antigravity-sign-in:${owner}`;
}

export const AGY = "/opt/agy/agy";
export const PROXY = "http://127.0.0.1:7421";
const WAITING = "/run/antigravity-sign-in";

/**
 * Bash that leaves the CLI installed and its connections going out as it makes them (`leavesUntouched`). The CLI
 * updates itself where it runs; here it must not, between a sign-in's two steps.
 */
export const WITH_AGY = `
export HOME=/root AGY_CLI_DISABLE_AUTO_UPDATE=true HTTPS_PROXY=${PROXY}
is_proxying() { curl -fsS -m 2 ${PROXY}/ready >/dev/null 2>&1; }
if ! is_proxying; then
  (setsid nohup node /usr/local/sbin/browser-proxy.ts >/tmp/agy-proxy.log 2>&1 &)
  for _ in $(seq 50); do is_proxying && break; sleep 0.2; done
fi
if [ ! -x ${AGY} ]; then
  mkdir -p /opt/agy
  curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /opt/agy >/tmp/agy-install.log 2>&1 \\
    || { echo "FAILED The Antigravity CLI could not be installed: $(tail -n 1 /tmp/agy-install.log)"; exit 0; }
fi`;

/** Starts the CLI's own sign-in and prints what it says, with Google's link in it. The CLI then waits for a code. */
export const START_SIGN_IN = `${WITH_AGY}
rm -rf ${WAITING} "$HOME/.gemini"
mkdir -p ${WAITING} && cd ${WAITING} && mkfifo in
(setsid nohup sleep 900 >in 2>/dev/null &)
(setsid nohup sh -c '${AGY} login --no-browser <in >out 2>&1; echo $? >exit' >/dev/null 2>&1 &)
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
 * `SIGN_IN_PATH`, after checking that they alone sign a CLI in. Prints `OK` and the models the plan has, or `FAILED`
 * and why.
 */
export function finishSignIn(ca: string, host: string): string {
  return `${WITH_AGY}
cd ${WAITING} 2>/dev/null || { echo "FAILED No sign-in was waiting for a code. Start again."; exit 0; }
said() { grep -v '^$' out | tail -n 1 | cut -c1-200; }
[ ! -e exit ] || { echo "FAILED $(said)"; exit 0; }
pgrep -x agy >/dev/null || { echo "FAILED The Antigravity CLI no longer waits for a code. Start again."; exit 0; }
timeout 5 sh -c 'printf "%s\\n" "$AGY_CODE" >in' || { echo "FAILED The Antigravity CLI took no code."; exit 0; }
for _ in $(seq 300); do [ -e exit ] && break; sleep 0.2; done
[ -e exit ] || { echo "FAILED The Antigravity CLI did not answer within a minute."; exit 0; }
[ "$(cat exit)" = 0 ] || { echo "FAILED $(said)"; exit 0; }
cd "$HOME"
tar -czf ${WAITING}/kept.tgz ${NOT_THE_SIGN_IN} .gemini
rm -rf .gemini && tar -xzf ${WAITING}/kept.tgz
${AGY} login --status >/dev/null 2>&1 || {
  echo "FAILED Signed in, but not by the files the CLI keeps under ~/.gemini: $(tar -tzf ${WAITING}/kept.tgz | grep -v '/$' | tr '\\n' ' ' | cut -c1-600)"
  rm -rf ${WAITING} .gemini; exit 0
}
base64 -w 0 ${WAITING}/kept.tgz | curl -fsS --noproxy '*' --retry 2 --cacert ${ca} -X PUT --data-binary @- https://${host}${SIGN_IN_PATH} >/dev/null \\
  || { echo "FAILED The sign-in could not be stored."; rm -rf ${WAITING} .gemini; exit 0; }
echo OK
timeout 20 ${AGY} models 2>/dev/null | head -n 60
rm -rf ${WAITING} .gemini`;
}

export const SIGN_IN_HEADER = "X-Antigravity-Start";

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
  return { error: failureIn(said) ?? lastLine(said) ?? "The Antigravity CLI gave no link." };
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
  return text.trim().split("\n").at(-1)?.slice(0, 200) || undefined;
}

/** Bash that leaves nothing of a sign-in on the machine, which then stops by itself when nobody uses it. */
export const END_SIGN_IN = `pkill -x agy; rm -rf ${WAITING} /root/.gemini`;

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

/**
 * The sign-ins of each owner, one after the other: they share a machine, the files on it and the wait for what it
 * stores, so one that was given up has to be over before the next starts.
 */
export class AntigravitySignIns {
  readonly #awaited = new Set<string>();
  readonly #last = new Map<string, Promise<void>>();

  /** Whether a sign-in of `owner` is running, whose files may be stored. */
  isAwaited(owner: string): boolean {
    return this.#awaited.has(owner);
  }

  /** Does `signIn` once the owner's earlier ones are over, then `cleanUp`, for which only the next one waits. */
  async run<T>(
    owner: string,
    signal: AbortSignal | undefined,
    signIn: () => Promise<T>,
    cleanUp: () => Promise<void>,
  ): Promise<T> {
    const before = this.#last.get(owner);
    const over = Promise.withResolvers<void>();
    this.#last.set(owner, over.promise);
    await before;
    if (signal?.aborted === true) {
      over.resolve();
      signal.throwIfAborted();
    }
    this.#awaited.add(owner);
    try {
      return await signIn();
    } finally {
      this.#awaited.delete(owner);
      void cleanUp().then(
        () => over.resolve(),
        () => over.resolve(),
      );
    }
  }
}
