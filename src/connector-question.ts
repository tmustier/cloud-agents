import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse.ts";

export type ConnectorQuestion = { requests: JsonObject; state?: string };

export type ConnectorAnswer = { inputResponses: JsonObject; requestState?: string };

// https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr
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
      message: lines(
        [params["message"], schema["title"], schema["description"]].filter(
          (text): text is string => typeof text === "string",
        ),
      ),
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

// agent-rule (not a user rule): 2026-12-27 — an owner's yes approves one call, so an option such as Gmail's `ALLOW_TOOL_ALWAYS` is not taken.
const YES_ONCE = /^(allow|approve|accept|confirm|yes)([ _-]?(once|this[ _-]time))?$/i;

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

export type QuestionText = { message: string; answers: string };

export function questionText(question: ConnectorQuestion): QuestionText {
  const forms = formsOf(question) ?? [];
  return {
    message: lines(forms.map(({ message }) => message)),
    answers: lines(
      forms.flatMap(({ required }) =>
        required.map(({ name, schema }) => {
          const label = typeof schema["title"] === "string" ? schema["title"] : name;
          const description =
            typeof schema["description"] === "string" ? schema["description"] : "";
          return lines([
            `${label}${/[?:.]$/.test(label) ? "" : ":"} ${filledIn(schema)?.label ?? ""}`,
            description,
          ]);
        }),
      ),
    ),
  };
}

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

export function gmailOnce(question: ConnectorQuestion, tool: string): boolean {
  const [request, another] = Object.values(question.requests);
  if (
    another !== undefined ||
    !isJsonObject(request) ||
    request["method"] !== "elicitation/create"
  ) {
    return false;
  }
  const params = request["params"];
  if (
    !isJsonObject(params) ||
    (params["mode"] ?? "form") !== "form" ||
    !Object.keys(params).every((key) => ["message", "mode", "requestedSchema"].includes(key))
  ) {
    return false;
  }
  const schema = params["requestedSchema"];
  if (
    !isJsonObject(schema) ||
    !Object.keys(schema).every((key) => ["properties", "required", "type"].includes(key)) ||
    !Array.isArray(schema["required"]) ||
    schema["required"].length !== 1 ||
    schema["required"][0] !== "approval_choice"
  ) {
    return false;
  }
  const properties = schema["properties"];
  if (!isJsonObject(properties) || Object.keys(properties).length !== 1) {
    return false;
  }
  const choice = properties["approval_choice"];
  if (
    !isJsonObject(choice) ||
    !Object.keys(choice).every((key) => ["enum", "enumNames", "type", "title"].includes(key))
  ) {
    return false;
  }
  const filled = filledIn(choice);
  return (
    filled?.value === "ALLOW_ONCE" &&
    (filled.label === "Allow once" || filled.label === "ALLOW_ONCE") &&
    ["this recipient", "these recipients"].some(
      (who) => choice["title"] === `Allow cloud-agents to use ${tool} for ${who}?`,
    )
  );
}
