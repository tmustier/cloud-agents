import type { ToolEvent } from "./bridge-client";

const TASKS = new Map([
  ["status", "Check a background command"],
  ["kill", "Stop a background command"],
  ["send_input", "Write to a background command"],
]);

/** What the CLI calls "Run invoke_subagent" and the like, in the words of a person. */
export function titleOf({ title, kind, input }: ToolEvent): string {
  switch (title) {
    case "Run invoke_subagent":
      return typeof input["Role"] === "string"
        ? `Start a subagent: ${input["Role"]}`
        : "Start a subagent";
    case "Run manage_subagents":
      return input["Action"] === "kill" ? "Stop subagents" : "Check on subagents";
    case "Run manage_task":
      return TASKS.get(String(input["Action"])) ?? "Manage background commands";
    case "Run update_steps":
      return "Update the plan";
    case "Run schedule":
      return "Set a timer";
    default:
      return title || kind;
  }
}
