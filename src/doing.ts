import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

const DOING = {
  type: "string",
  description:
    'What this does, in 3 to 8 words for your owner, who sees it while the command runs: "Running the unit tests".',
};

/** `extension`, whose `bash` also takes what a command is for, as a list of agents shows no command. */
export function withDoing(extension: Extension<ToolRegistration>): Extension<ToolRegistration> {
  const tools = extension.tools?.map((tool): ToolRegistration => {
    const { parameters } = tool;
    if (tool.name !== "bash" || !isJsonObject(parameters)) {
      return tool;
    }
    const known = isJsonObject(parameters["properties"]) ? parameters["properties"] : {};
    return { ...tool, parameters: { ...parameters, properties: { ...known, doing: DOING } } };
  });
  return tools === undefined ? extension : { ...extension, tools };
}
