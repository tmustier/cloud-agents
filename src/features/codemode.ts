import { hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import type { Extension, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { InlineCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import { ANTIGRAVITY } from "../antigravity/sign-in";
import { CODEMODE, keptCallsIn, stoppedCalls } from "../script-calls";
import { defineFeature } from "./feature";

// A script runs on its agent's own thread, so while it computes, the agent does nothing else. Measured on Cloudflare on
// 2 January 2027: to parse, filter and sort 1 MB of JSON took 60 ms, and an empty loop was ended after 1.7 s.
// agent-default (not a user rule): 2027-01-02 — a tenth of pi-codemode's budget, which would be 17 s.
const INTERRUPT_BUDGET = 10_000;
// agent-default (not a user rule): 2027-01-02 — as pi-codemode's own object on Cloudflare; agents share 128 MB.
const MEMORY_BYTES = 32 * 1024 * 1024;

const TOO_LONG =
  "The script computed for so long that you were cut off, twice at the same place, so it was ended. Do the heavy part in bash, or look things up in a Map or Set instead of searching a long list again and again.";

const ABOUT = `
For several calls where each needs the last one's result, or whose results you only need a part of. \`bash\` does as well for commands alone, and is the place for heavy computing: a script that computes for about two seconds is ended.
Begin the script with a comment that says what it does, in 3 to 8 words for your owner, who sees it while the script runs: \`// Comparing the open pull requests\`. Run calls that don't need each other at once with \`Promise.all\`. Calls that need your owner's approval wait for it inside a script too. send_file, ui, ask_owner, plan, where_it_stands, view_image, tool_search and feedback are only for you to call, not for scripts.`;

type Context = Parameters<ToolRegistration["execute"]>[2];

/** Whether this is the first time that the script's call gets here. */
async function isNew(api: ToolExecutionApi, context: Context, place: string): Promise<boolean> {
  const attempt = crypto.randomUUID();
  return (await api.memo(`codemode.${place}`, attempt, context)) === attempt;
}

/**
 * Whether the script was cut off twice at the same place while it waited for none of its calls, so while it computed.
 * Cloudflare ends an agent that computes for 30 s, such as in a loop that searches a long list, which counts little
 * against the budget. Another start would end the same way.
 */
async function keepsComputing(api: ToolExecutionApi, context: Context): Promise<boolean> {
  if (await isNew(api, context, "start")) {
    return false;
  }
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const calls = (live?.nestedTools ?? []).filter(({ parentCallId }) => parentCallId === api.callId);
  return (
    calls.every(({ status }) => status === "done") &&
    !(await isNew(api, context, `cut.${calls.length}`))
  );
}

const withoutEndlessWork = (tool: ToolRegistration): ToolRegistration => ({
  ...tool,
  execute: async (args, api, context) =>
    (await keepsComputing(api, context))
      ? { output: [{ type: "text", text: TOO_LONG }], isError: true }
      : tool.execute(args, api, context),
});

function forOurAgents(extension: Extension): Extension {
  return {
    ...extension,
    tools: (extension.tools ?? []).map((tool) =>
      tool.name === CODEMODE
        ? withoutEndlessWork({ ...tool, description: `${tool.description}${ABOUT}` })
        : tool,
    ),
    hooks: [
      ...(extension.hooks ?? []),
      hook(ToolTask, {
        afterTool: async (call, result, api, context) => {
          if (
            call.name !== CODEMODE ||
            result.isError !== true ||
            keptCallsIn(result.details, call.id).length > 0
          ) {
            return undefined;
          }
          const live = await api.snapshot(LiveDoc, api.conversationId, context);
          const { calls, text } = stoppedCalls(live?.nestedTools ?? [], call.id);
          return calls.length === 0
            ? undefined
            : {
                ...result,
                output: [...(result.output ?? []), { type: "text", text }],
                details: { calls },
              };
        },
      }),
    ],
    // Google's CLI isn't offered the tool, so nothing is said of it there.
    sections: (extension.sections ?? []).map((section) => ({
      ...section,
      render: (...args: Parameters<typeof section.render>) =>
        args[0].agent.model?.provider === ANTIGRAVITY ? undefined : section.render(...args),
    })),
  };
}

/** QuickJS is half a megabyte, which an agent without a script does without. */
function scriptSandbox() {
  let sandbox: InlineCodemodeSandbox | undefined;
  return () =>
    (sandbox ??= new InlineCodemodeSandbox({
      wasm: import("quickjs-wasi/quickjs.wasm").then((loaded) => loaded.default),
      interruptBudget: INTERRUPT_BUDGET,
      memoryLimitBytes: MEMORY_BYTES,
    }));
}

/** Scripts that call the agent's tools, so that what a script reads on the way needn't pass through the model. */
export const codemode = defineFeature({
  name: CODEMODE,
  adds: () => {
    const sandbox = scriptSandbox();
    return forOurAgents(
      createCodemodeExtension({
        get sandbox() {
          return sandbox();
        },
        models: false,
      }),
    );
  },
});
