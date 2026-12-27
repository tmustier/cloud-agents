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

type Choice = { value: string; label: string };

function choicesOf(schema: JsonObject): Array<Choice> {
  const { enum: values, enumNames: names, oneOf } = schema;
  if (Array.isArray(oneOf)) {
    return oneOf.flatMap((one) =>
      isJsonObject(one) && typeof one["const"] === "string"
        ? [{ value: one["const"], label: String(one["title"] ?? one["const"]) }]
        : [],
    );
  }
  return Array.isArray(values)
    ? values.flatMap((value, at) =>
        typeof value === "string"
          ? [{ value, label: String((Array.isArray(names) ? names[at] : undefined) ?? value) }]
          : [],
      )
    : [];
}

/** A yes to one call is not a yes to later ones, so an option such as Gmail's `ALLOW_TOOL_ALWAYS` is never taken. */
const YES_ONCE = /^(allow|approve|accept|confirm|yes)([ _-]?(once|this[ _-]time))?$/i;

/** What a yes puts in one required field; undefined when it says nothing about it. */
function filledIn(schema: JsonObject): { value: JsonObject[string]; label: string } | undefined {
  if (schema["type"] === "boolean") {
    return { value: true, label: "Yes" };
  }
  const choices = choicesOf(schema);
  if (choices.length > 0) {
    const yes = choices.filter(({ value }) => YES_ONCE.test(value));
    return yes.find(({ value }) => /once|time/i.test(value)) ?? yes[0];
  }
  const value = schema["default"];
  return value === undefined ? undefined : { value, label: JSON.stringify(value) };
}

const lines = (all: Array<string>): string => all.filter((line) => line !== "").join("\n");

/** What a server asks, in its own words, and each field with what a yes puts there. */
export type QuestionText = { message: string; answers: string };

export function questionText(question: ConnectorQuestion): QuestionText {
  const forms = formsOf(question) ?? [];
  return {
    message: lines(forms.map(({ message }) => message)),
    answers: lines(
      forms.flatMap(({ required }) =>
        required.map(({ name, schema }) => {
          const label = typeof schema["title"] === "string" ? schema["title"] : name;
          return `${label}${/[?:.]$/.test(label) ? "" : ":"} ${filledIn(schema)?.label ?? ""}`;
        }),
      ),
    ),
  };
}

/**
 * The owner's yes, as the server takes it: a required box is ticked, a choice is allowed this once, and any other required
 * field keeps the server's own default. Undefined when a yes is not enough to answer it.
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
      const filled = filledIn(schema);
      if (filled === undefined) {
        return undefined;
      }
      content[name] = filled.value;
    }
    inputResponses[key] = { action: "accept", content };
  }
  return {
    inputResponses,
    ...(question.state !== undefined && { requestState: question.state }),
  };
}
