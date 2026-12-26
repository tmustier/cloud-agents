import { defineTool } from "@earendil-works/pi-durable";
import type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { isUnreachable } from "./bridge-client";
import type { Bridge, ToolEvent } from "./bridge-client";
import { parseCallId, STEP_TOOL } from "./conversation";
import type { CallPlace } from "./conversation";

// agent-default (not a user rule): 2026-12-26 — tries to hear from a machine that may only have been slow to answer.
const TRIES = 5;
const TRY_AGAIN_MS = 1000;

export type StepSource = {
  /** The bridge started as `epoch`; undefined when another was started since. */
  bridge: (epoch: string) => Bridge | undefined;
  /** Ends the CLI's turn: one step of it can't be stopped alone. */
  stopTurn: () => Promise<void>;
};

const says = (text: string, isError = false): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  isError,
});

/** An edit as the bridge writes it, as a patch: its lines are not numbered, as the CLI does not say where they are. */
function patchOf(output: string): string | undefined {
  return output.startsWith("--- ")
    ? output.replaceAll(/^--- (.*)$/gm, "@@ -1 +1 @@ $1")
    : undefined;
}

function ended(step: ToolEvent): ToolExecutionResult {
  const { output = "", status } = step;
  const patch = step.kind === "edit" ? patchOf(output) : undefined;
  return {
    ...says(output, status === "failed"),
    ...(patch !== undefined && { details: { patch } }),
  };
}

async function followStep(
  { seq, end }: CallPlace,
  bridge: Bridge,
  show: (output: string) => void,
  signal: AbortSignal | undefined,
): Promise<ToolExecutionResult> {
  let after = seq - 1;
  let id: string | undefined;
  let shown = "";
  for (let failures = 0; ;) {
    try {
      for (const event of await bridge.events(after, signal)) {
        after = event.seq;
        if (event.type === "tool" && event.seq === seq) {
          ({ id } = event);
        }
        if (event.type === "tool" && event.id === id) {
          const output = event.output ?? "";
          if (event.status !== "running") {
            return ended(event);
          }
          if (output.startsWith(shown)) {
            show(output.slice(shown.length));
            shown = output;
          }
        } else if (event.type === "call" && event.seq > end) {
          // That call may be a part of this step, and Pi runs it only once this round of calls is over.
          return says(`${shown}\n(It went on while the CLI called ${event.name}.)`.trim());
        }
      }
      failures = 0;
    } catch (error) {
      if (!isUnreachable(error) || signal?.aborted === true) {
        throw error;
      }
      failures++;
      if (failures === TRIES) {
        return says(error.message, true);
      }
      await scheduler.wait(TRY_AGAIN_MS);
    }
  }
}

function following(tool: ToolRegistration, source: StepSource): ToolRegistration {
  return {
    ...tool,
    execute: async (args, api, context) => {
      const place = parseCallId(api.callId);
      if (place === undefined) {
        return tool.execute(args, api, context);
      }
      const bridge = source.bridge(place.epoch);
      if (bridge === undefined) {
        return says("The machine was restarted while this ran.", true);
      }
      const { abortSignal } = context;
      try {
        return await followStep(place, bridge, (output) => api.output(output), abortSignal);
      } catch (error) {
        if (abortSignal?.aborted === true) {
          await source.stopTurn();
        }
        throw error;
      }
    },
  };
}

/** `extension`, whose tools only wait for the CLI's own step when a call stands for one: nothing runs twice. */
export function withSteps(
  extension: Extension<ToolRegistration>,
  source: StepSource,
): Extension<ToolRegistration> {
  const tools = extension.tools?.map((tool) => following(tool, source));
  return tools === undefined ? extension : { ...extension, tools };
}

export function stepTool(source: StepSource): ToolRegistration {
  return following(
    defineTool({
      name: STEP_TOOL,
      description: "Shows a step the Antigravity CLI took by itself. It is not for calling.",
      parameters: obj({ title: str() }, { open: true }),
      replay: "safe",
      execute: async () => says("Only the Antigravity CLI takes such steps.", true),
    }),
    source,
  );
}
