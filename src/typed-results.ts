import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

const isList = (value: JsonValue): value is Array<JsonValue> => Array.isArray(value);

function textsIn(value: JsonValue, texts: Array<string>): void {
  if (typeof value === "string") {
    texts.push(value);
  } else if (isList(value)) {
    value.forEach((one) => textsIn(one, texts));
  } else if (isJsonObject(value)) {
    Object.values(value).forEach((one) => textsIn(one, texts));
  }
}

function withTexts(value: JsonValue, next: () => string): JsonValue {
  if (typeof value === "string") {
    return next();
  }
  if (isList(value)) {
    return value.map((one) => withTexts(one, next));
  }
  return isJsonObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, withTexts(one, next)]))
    : value;
}

/** A result with each of its texts as `clean` gives it back: what the model reads, and what a script gets. */
export async function withCleanTexts(
  result: ToolExecutionResult,
  clean: (texts: Array<string>) => Promise<Array<string>>,
): Promise<ToolExecutionResult> {
  const { output = [], structuredOutput } = result;
  const texts = output.flatMap((item) => (item.type === "text" ? [item.text] : []));
  if (structuredOutput !== undefined) {
    textsIn(structuredOutput, texts);
  }
  if (texts.length === 0) {
    return result;
  }
  const cleaned = (await clean(texts)).values();
  const next = () => cleaned.next().value ?? "";
  return {
    ...result,
    ...(result.output !== undefined && {
      output: output.map((item) => (item.type === "text" ? { ...item, text: next() } : item)),
    }),
    ...(structuredOutput !== undefined && { structuredOutput: withTexts(structuredOutput, next) }),
  };
}
