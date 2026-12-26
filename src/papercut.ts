import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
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

export function papercutTool(target: "sandbox" | "runner") {
  return defineTool({
    name: "papercut",
    description:
      "Record small tool, UI or workflow friction you directly encountered, once per distinct snag in a task. Goes to your owner's papercuts in sessions_sql, not an issue tracker. Use sanitized text only; skip if unsure. Not for blockers, tracked bugs, requested work, status or speculation.",
    // agent-default (not a user rule): 2026-12-26 — field lengths from Vibes.
    parameters: obj({
      note: str({
        description: "One or two sentences: what got in the way and its effect.",
        minLength: 1,
        maxLength: 600,
      }),
      surface: str({
        description:
          "Short tool, command or UI name, e.g. agent-browser or gh pr merge. No arguments.",
        minLength: 1,
        maxLength: 240,
      }),
      context: opt(
        str({
          description: "Short task context if helpful. The starting repo is automatic.",
          maxLength: 240,
        }),
      ),
    }),
    callers: ["model"],
    replay: "safe",
    execute: async ({ note, surface, context }, api, ctx) => {
      if (!note.trim() || !surface.trim() || [note, surface, context ?? ""].some(sensitive)) {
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
        output: [{ type: "text", text: "Recorded in papercuts." }],
        details: {
          note: note.trim(),
          surface: surface.trim(),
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
