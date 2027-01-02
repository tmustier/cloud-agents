import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";
import { keptArgument } from "./script-calls";

const DOING = {
  type: "string",
  description:
    'What this does, in 3 to 8 words for your owner, who sees it while the command runs: "Running the unit tests".',
};

export function withDoing(extension: Extension<ToolRegistration>): Extension<ToolRegistration> {
  const tools = extension.tools?.map((tool): ToolRegistration => {
    const { parameters } = tool;
    if (tool.name !== "bash" || !isJsonObject(parameters)) {
      return tool;
    }
    const known = isJsonObject(parameters["properties"]) ? parameters["properties"] : {};
    return {
      ...tool,
      parameters: { ...parameters, properties: { ...known, doing: DOING } },
      subject: (args) => keptArgument(args, "doing"),
    };
  });
  return tools === undefined ? extension : { ...extension, tools };
}
