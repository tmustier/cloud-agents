import type { Context } from "@earendil-works/chord/context";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { ExecutionError, err } from "@earendil-works/pi-durable/env";
import type {
  ExecutionEnv,
  Result,
  ShellExecOptions,
  ShellExecResult,
} from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { RemoteExecutionEnvOptions } from "@earendil-works/pi-env";
import { isJsonObject } from "./parse";

const COMMANDS = "/run/commands";
// agent-default (not a user rule): 2026-12-24 — how long a finished command's output is kept, in minutes.
const KEPT_MINUTES = 10;
// agent-default (not a user rule): 2026-12-30 — sweep expired outputs at most once a minute per sandbox object.
const SWEEP_MS = 60_000;
// agent-default (not a user rule): 2026-12-28 — wait one output polling interval for the shell to finish before following it.
const FOLLOW_SECONDS = 0.05;

/** Which run of a command to start, or to follow if a restart cut off the one following it. */
export type CommandRun = { id: string; isRestarted: boolean };

const folderOf = (id: string, commands = COMMANDS) => `${commands}/${id}`;

// Whoever follows a command waits for its lock: after a restart nobody reaps it, so its pid stays in use once it ends.
// Ubuntu 26.04's date (uutils 0.10.0) prints %3N without its leading zeros, so it counts in %N.
const RUN = String.raw`
echo $$ > "$1/pid.tmp"; mv "$1/pid.tmp" "$1/pid"
merged='exec 2>&1; exec "$@"'
if [ -n "$3" ]; then
  begun=$(date +%s%N)
  timeout -s KILL "$3" sh -c "$merged" sh bash -c "$2" 9>&-; code=$?
  if { [ "$code" = 124 ] || [ "$code" = 137 ]; } && [ $(($(date +%s%N) - begun)) -ge "$4"000000 ]; then touch "$1/timed-out"; fi
else
  sh -c "$merged" sh bash -c "$2" 9>&-; code=$?
fi
echo "$code" > "$1/exit.tmp"; mv "$1/exit.tmp" "$1/exit"
`;

const CLEAN = String.raw`
if [ -d "$6" ]; then
  find "$6" -mindepth 2 -maxdepth 2 -name pid -mmin +${KEPT_MINUTES} -exec sh -c '
    for pid do
      old=${"${pid%/pid}"}
      {
        flock -n 8 || continue
        if [ ! -e "$old/exit" ] || [ -n "$(find "$old/exit" -mmin +${KEPT_MINUTES} -print -quit)" ]; then rm -rf -- "$old"; fi
      } 8<"$old/lock"
    done
  ' sh {} +
fi
`;

export class CommandHistory {
  readonly root: string;
  #nextSweep = 0;

  constructor(root = COMMANDS) {
    this.root = root;
  }

  takeSweep(now = Date.now()): boolean {
    if (now < this.#nextSweep) {
      return false;
    }
    this.#nextSweep = now + SWEEP_MS;
    return true;
  }
}

const START = String.raw`
mkdir -p "$1" || exit 137
exec 9> "$1/lock"; flock 9 || exit 137
setsid sh -c "$5" sh "$1" "$2" "$3" "$4" < /dev/null > "$1/out" 2> /dev/null &
exec 9>&-
if flock -w ${FOLLOW_SECONDS} "$1/lock" true; then
  cat "$1/out"
  IFS= read -r code 2>/dev/null < "$1/exit" || exit 137
  exit "$code"
fi
`;

/** Follows a command's output from its byte `from`, of which the first is 1. */
const follow = (from = 1) => String.raw`
tries=0
while [ ! -e "$1/pid" ] && [ "$tries" -lt 100 ]; do sleep ${FOLLOW_SECONDS}; tries=$((tries + 1)); done
flock "$1/lock" true &
tail -c +${from} -f -s ${FOLLOW_SECONDS} --pid=$! "$1/out" 2>/dev/null
exit "$(cat "$1/exit" 2>/dev/null || echo 137)"
`;

/** Ends everything the command started, also what outlived its shell. */
export const killCommand = (id: string) =>
  `[ ! -e ${folderOf(id)}/pid ] || pkill -KILL -s "$(cat ${folderOf(id)}/pid)"`;

/**
 * Whether the machine is there again with its programs, for a command whose connection ended: waits while it may still
 * come back. False when it is gone, or when something other than the connection failed since `begun`.
 */
export type IsBack = (begun: number) => Promise<boolean>;

/**
 * Runs a command apart from the connection that asked for it, so that it goes on when a deploy restarts the agent's
 * object, and the agent can follow it again from its first output.
 */
export class LastingEnv extends RemoteExecutionEnv {
  readonly #run: CommandRun;
  readonly #history: CommandHistory;
  readonly #kill: (id: string) => Promise<void>;
  readonly #isBack: IsBack;

  constructor(
    options: RemoteExecutionEnvOptions,
    run: CommandRun,
    kill: (id: string) => Promise<void>,
    history: CommandHistory,
    isBack: IsBack = async () => false,
  ) {
    super(options);
    this.#isBack = isBack;
    this.#run = run;
    this.#history = history;
    this.#kill = kill;
  }

  override async exec(
    command: string | ReadonlyArray<string>,
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    if (typeof command !== "string") {
      return super.exec(command, options, context);
    }
    const { id, isRestarted } = this.#run;
    const folder = folderOf(id, this.#history.root);
    if (isRestarted) {
      const kept = await this.exists(folder, context);
      if (!kept.ok || !kept.value) {
        return err(
          new ExecutionError(
            "unknown",
            "The command was interrupted and may have partially run: the sandbox it ran in is gone",
          ),
        );
      }
    }
    const { timeout, ...rest } = options ?? {};
    const seconds = timeout === undefined ? "" : String(timeout);
    const milliseconds = timeout === undefined ? "" : String(Math.floor(timeout * 1000));
    const sweep = !isRestarted && this.#history.takeSweep();
    const follower = [folder, command, seconds, milliseconds, RUN];
    let received = 0;
    const counted: ShellExecOptions = {
      ...rest,
      onOutput: (text, from, info) => {
        received += Buffer.byteLength(text) + (info.skipped?.bytes ?? 0);
        rest.onOutput?.(text, from, info);
      },
    };
    const run = async (script: string, args: ReadonlyArray<string>) => {
      const begun = Date.now();
      const ended = await super.exec(["sh", "-c", script, "sh", ...args], counted, context);
      return { ended, begun };
    };
    let { ended: result, begun } = isRestarted
      ? await run(follow(), follower)
      : await run((sweep ? CLEAN : "") + START + follow(), [
          ...follower,
          ...(sweep ? [this.#history.root] : []),
        ]);
    while (
      !result.ok &&
      result.error.code === "unknown" &&
      !context.abortSignal?.aborted &&
      (await this.#isBack(begun)) &&
      (await this.exists(folder, context).then((kept) => kept.ok && kept.value))
    ) {
      ({ ended: result, begun } = await run(follow(received + 1), follower));
    }
    if (!result.ok) {
      await this.#kill(id);
      return result;
    }
    if ((result.value.exitCode === 124 || result.value.exitCode === 137) && timeout !== undefined) {
      const isTimedOut = await this.exists(`${folder}/timed-out`, context);
      if (isTimedOut.ok && isTimedOut.value) {
        const error = new ExecutionError("timeout", `timeout:${timeout}`);
        if (result.value.spillPath !== undefined) {
          error.spillPath = result.value.spillPath;
        }
        return err(error);
      }
    }
    return result;
  }
}

export type WakeCommand = { id: string; command: string; seconds: number; doing?: string };

// agent-default (not a user rule): 2026-12-31 — time limit in seconds for a background command.
const WAKE_SECONDS = 30 * 60;

export function withWakeParameter(tool: ToolRegistration): ToolRegistration {
  const { parameters } = tool;
  if (tool.name !== "bash" || !isJsonObject(parameters)) {
    return tool;
  }
  const known = isJsonObject(parameters["properties"]) ? parameters["properties"] : {};
  return {
    ...tool,
    parameters: {
      ...parameters,
      properties: {
        ...known,
        timeout: {
          type: "number",
          description: `Timeout in seconds (default ${WAKE_SECONDS} with wake:true, otherwise none).`,
        },
        wake: {
          type: "boolean",
          description:
            "Run in the background and return immediately. One message wakes you when it ends with the exit code, duration and last output. Give the command without a trailing &.",
        },
      },
    },
  };
}

/** Whether it ends a line with `&` and never waits for that. */
const leavesJob = (command: string): boolean =>
  /(?<![&<>\\])&[ \t]*(?:#.*|echo\s+"?\$!.*)?$/m.test(command) &&
  !/^\s*wait\b|[;&]\s*wait\b/m.test(command);

/** `extension`, its `bash` following the same run of a command again after a restart. */
export function withLastingCommands(
  extension: Extension<ToolRegistration>,
  envFor: (run: CommandRun) => ExecutionEnv,
  checkMemory: () => Promise<void>,
  start: (request: WakeCommand) => Promise<void>,
): Extension<ToolRegistration> {
  const tools = extension.tools?.map((tool): ToolRegistration => {
    if (tool.name !== "bash") {
      return tool;
    }
    return {
      ...withWakeParameter(tool),
      replay: "safe",
      execute: async (args, api, context) => {
        const candidate = crypto.randomUUID();
        const id = await api.memo("command", candidate, context);
        const input = isJsonObject(args) ? args : {};
        const command = input["command"];
        if (input["wake"] === true) {
          const seconds = input["timeout"] ?? WAKE_SECONDS;
          const doing = input["doing"];
          if (
            typeof command !== "string" ||
            typeof seconds !== "number" ||
            Number.isNaN(new Date(Date.now() + seconds * 1000).getTime()) ||
            seconds <= 0
          ) {
            throw new Error(
              "Invalid timeout: wake needs a command and a positive number of seconds.",
            );
          }
          await start({ id, command, seconds, ...(typeof doing === "string" && { doing }) });
          const text = `Started ${id} (time limit: ${seconds} seconds). One message will wake you when it ends with the exit code, duration and end of the output. To stop it, use schedule with action=stop and id=${id}.`;
          return {
            output: [{ type: "text", text }],
            structuredOutput: { output: text, truncated: false, exitCode: 0 },
          };
        }
        const env = envFor({ id, isRestarted: id !== candidate });
        let failed = true;
        try {
          const result = await tool.execute(args, { ...api, env }, context);
          failed = result.isError === true;
          if (typeof command === "string" && leavesJob(command)) {
            api.diagnostic({
              severity: "info",
              code: "untracked_background",
              message:
                "A job left running with & is not tracked and won't wake you. For a completion message, use bash with wake:true instead of &.",
            });
          }
          return result;
        } finally {
          // agent-default (not a user rule): 2026-12-30 — pipelines can mask a kill; spare ordinary successes another round trip.
          if (failed || /\b(Killed|SIGKILL)\b/i.test(api.retainedOutput().text)) {
            await checkMemory();
          }
        }
      },
    };
  });
  return tools === undefined ? extension : { ...extension, tools };
}
