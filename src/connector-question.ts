import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse.ts";

/** What a connector's server wants its owner to say before it does what a call asked, as it sent it. */
export type ConnectorQuestion = { requests: JsonObject; state?: string };

/** What goes back with the same call, once the owner said yes. */
export type ConnectorAnswer = { inputResponses: JsonObject; requestState?: string };

/** https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr */
export function questionIn(result: unknown): ConnectorQuestion | undefined {
  if (!isJsonObject(result) || result["resultType"] !== "input_required") {
    return undefined;
  }
  const { inputRequests, requestState } = result;
  return {
    requests: isJsonObject(inputRequests) ? inputRequests : {},
    ...(typeof requestState === "string" && { state: requestState }),
  };
}

const MISSING_CAPABILITY = -32_021;

/** Whether a server refused a call because the client did not say that it can ask its owner. */
export function wantsToAsk(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if ("code" in error && error.code === MISSING_CAPABILITY) {
    return true;
  }
  const data = "data" in error && isJsonObject(error.data) ? error.data : {};
  if (typeof data["text"] !== "string") {
    return false;
  }
  try {
    const { error: said } = parseJsonObject(data["text"]);
    return isJsonObject(said) && said["code"] === MISSING_CAPABILITY;
  } catch {
    return false;
  }
}

type Form = { key: string; message: string; required: Array<{ name: string; schema: JsonObject }> };

function formsOf({ requests }: ConnectorQuestion): Array<Form> | undefined {
  const forms = Object.entries(requests).map(([key, request]): Form | undefined => {
    if (!isJsonObject(request) || request["method"] !== "elicitation/create") {
      return undefined;
    }
    const params = isJsonObject(request["params"]) ? request["params"] : {};
    if ((params["mode"] ?? "form") !== "form") {
      return undefined;
    }
    const schema = isJsonObject(params["requestedSchema"]) ? params["requestedSchema"] : {};
    const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {};
    const names = Array.isArray(schema["required"]) ? schema["required"] : [];
    return {
      key,
      message: typeof params["message"] === "string" ? params["message"] : "",
      required: names.flatMap((name) => {
        const field = typeof name === "string" ? properties[name] : undefined;
        return typeof name === "string" ? [{ name, schema: isJsonObject(field) ? field : {} }] : [];
      }),
    };
  });
  const known = forms.filter((form) => form !== undefined);
  return known.length === 0 || known.length < forms.length ? undefined : known;
}

/** The question in the server's words, with every box that a yes ticks. */
export function questionText(question: ConnectorQuestion): string {
  return (formsOf(question) ?? [])
    .flatMap(({ message, required }) => [
      message,
      ...required.map(({ name, schema }) => {
        const label = typeof schema["title"] === "string" ? schema["title"] : name;
        return `${label}: ${schema["type"] === "boolean" ? "yes" : JSON.stringify(schema["default"])}`;
      }),
    ])
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * The owner's yes, as the server takes it: a required box is ticked, and any other required field keeps the server's own
 * default. Undefined when a yes is not enough to answer it.
 */
export function yesTo(question: ConnectorQuestion): ConnectorAnswer | undefined {
  const inputResponses: JsonObject = {};
  const forms = formsOf(question);
  if (forms === undefined) {
    return undefined;
  }
  for (const { key, required } of forms) {
    const content: JsonObject = {};
    for (const { name, schema } of required) {
      const value = schema["type"] === "boolean" ? true : schema["default"];
      if (value === undefined) {
        return undefined;
      }
      content[name] = value;
    }
    inputResponses[key] = { action: "accept", content };
  }
  return {
    inputResponses,
    ...(question.state !== undefined && { requestState: question.state }),
  };
}
