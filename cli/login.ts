import { createInterface } from "node:readline/promises";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../src/parse.ts";

type Ask = (method: string, path: string, body?: unknown) => Promise<JsonObject>;

// agent-default (not a user rule): 2026-12-26 — how often to ask whether a code was typed in at the provider.
const POLL_MS = 2000;

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** Signs in to a model provider's subscription from the terminal, by the steps the page shows (`/logins`). */
export async function login(ask: Ask, provider: string, method: string | undefined): Promise<void> {
  let step = await ask(
    "POST",
    "/logins",
    method === undefined ? { provider } : { provider, method },
  );
  const id = text(step["id"]) ?? "";
  const said = new Set<string>();
  const say = (line: string) => {
    if (!said.has(line)) {
      said.add(line);
      console.log(line);
    }
  };
  while (step["state"] === "waiting") {
    const { open, code, ask: asked } = step;
    if (isJsonObject(open)) {
      say(`Open ${text(open["url"]) ?? ""}`);
    }
    if (isJsonObject(code)) {
      say(`Open ${text(code["url"]) ?? ""} and type the code ${text(code["text"]) ?? ""}`);
    }
    if (isJsonObject(asked)) {
      const options = Array.isArray(asked["options"]) ? asked["options"].filter(isJsonObject) : [];
      const choices = options.map((option) => text(option["id"])).join(", ");
      if (!process.stdin.isTTY) {
        throw new Error("Run login in a terminal to answer the provider’s prompt");
      }
      const lines = createInterface({ input: process.stdin, output: process.stderr });
      const answer = await lines.question(
        `${text(asked["message"]) ?? ""}${choices === "" ? "" : ` (${choices})`} `,
      );
      lines.close();
      step = await ask("POST", `/logins/${id}`, { answer: answer.trim() });
    } else {
      await new Promise((resolve) => {
        setTimeout(resolve, POLL_MS);
      });
      step = await ask("GET", `/logins/${id}`);
    }
  }
  if (step["state"] !== "done") {
    throw new Error(text(step["error"]) ?? "The sign-in failed");
  }
  console.log(`Signed in to ${provider}`);
}
