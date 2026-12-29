import { defineTool } from "@earendil-works/pi-durable";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { SelectedModel } from "./models";

declare const WORKER_REVISION: string;

// https://github.com/tmustier/vibes/blob/main/scripts/papercut
const SENSITIVE = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i,
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[baprs]-[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|(?:sk|rk)_(?:live|test)_\w{12,}|npm_\w{20,})/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /\bBearer\s+[\w.~+/=-]{12,}/i,
  /:\/\/[^\s/]+@/,
  /\b(?:api[_ -]?key|(?:access|auth|session)[_ -]?token|password|passwd|secret|session[_ -]?id|cookie)\s*(?:=|:|\bis\b)\s*["']?[^\s,;"']{8,}/i,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
  /(?:\d[ -]?){13,19}/,
];

function sensitive(text: string): boolean {
  return SENSITIVE.some((pattern) => pattern.test(text));
}

export function feedbackTool(target: "sandbox" | "runner") {
  return defineTool({
    name: "feedback",
    description:
      "Report what got in your way, once for each distinct thing in a task: in tools, websites, repositories, your instructions or the platform you run on. An agent sorts the reports each day and has the causes fixed. Nobody replies, so what your owner needs to know now goes in your answer too. Report what you met yourself, not guesses, status or work you were asked to do. Leave out secrets and private or customer content.",
    // agent-default (not a user rule): 2026-12-26 — field lengths from Vibes.
    parameters: obj({
      kind: oneOf(["snag", "blocker", "missing"], {
        description:
          "snag: you worked past it. blocker: it stopped part of the work, or left it to your owner. missing: a tool, access or information that you would have used.",
      }),
      note: str({
        description:
          "One or two sentences: what happened and what it cost, such as time, a wrong turn or a part left undone.",
        minLength: 1,
        maxLength: 600,
      }),
      surface: str({
        description:
          "Short tool, command or UI name, e.g. agent-browser or gh pr merge. No arguments.",
        minLength: 1,
        maxLength: 240,
      }),
      wanted: opt(
        str({
          description:
            "What would have helped, and what you would have used it for. For something missing, always.",
          maxLength: 600,
        }),
      ),
      context: opt(
        str({
          description: "Short task context if helpful. The starting repo is automatic.",
          maxLength: 240,
        }),
      ),
    }),
    callers: ["model"],
    replay: "safe",
    execute: async ({ kind, note, surface, wanted, context }, api, ctx) => {
      if (
        !note.trim() ||
        !surface.trim() ||
        [note, surface, wanted ?? "", context ?? ""].some(sensitive)
      ) {
        return {
          isError: true,
          output: [
            {
              type: "text",
              text: "Not recorded. Use a nonempty note and surface without private data or credentials.",
            },
          ],
        };
      }
      const agent = await api.agent(ctx);
      const model: SelectedModel | undefined = agent.model;
      return {
        output: [{ type: "text", text: "Recorded." }],
        details: {
          kind,
          note: note.trim(),
          surface: surface.trim(),
          wanted: wanted?.trim() || null,
          context: context?.trim() || null,
          target,
          revision: WORKER_REVISION,
          thinking: model?.persistent ? "persistent" : agent.thinkingLevel,
          speed: model?.speed ?? "standard",
          contextWindow:
            (model && api.models.getModel(model.provider, model.modelId)?.contextWindow) || null,
        },
      };
    },
  });
}
