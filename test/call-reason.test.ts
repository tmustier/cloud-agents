import "./node-worker";
import type { JsonObject, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { ownsReason, reasonIn, withReason, withReasonSaid } from "../src/call-reason.ts";
import { takesReason } from "../src/connector-policy.ts";
import type { CatalogTool } from "../src/connector-policy.ts";
import { connectorExtensions } from "../src/connectors.ts";

const SEND = {
  type: "object",
  properties: { to: { type: "array" }, body: { type: "string" } },
  required: ["to"],
};

const tool = (more: Partial<CatalogTool>): CatalogTool => ({
  connector: "gmail",
  name: "send_message",
  description: "Sends an email.",
  inputSchemaJson: JSON.stringify(SEND),
  gate: "run",
  read: false,
  ...more,
});

it("asks a call that shows its owner a card to say why, and no other", () => {
  expect(takesReason(tool({ gate: "approve" }))).toBe(true);
  expect(takesReason(tool({ mail: "gmail" }))).toBe(true);
  expect(takesReason(tool({}))).toBe(false);
  expect(takesReason(tool({ gate: "approve", isOwn: true }))).toBe(false);
  const own = { ...SEND, properties: { ...SEND.properties, reason: { type: "string" } } };
  expect(ownsReason(own)).toBe(true);
  expect(takesReason(tool({ gate: "approve", inputSchemaJson: JSON.stringify(own) }))).toBe(false);
});

it("puts the reason in the schema as an argument that can't be left out", () => {
  const schema = withReason(SEND);
  expect(schema["required"]).toEqual(["to", "reason"]);
  expect(Object.keys(schema["properties"] ?? {})).toEqual(["to", "body", "reason"]);
  expect(withReason({})).toMatchObject({ type: "object", required: ["reason"] });
});

it("parts the reason from what the service gets, and puts it back for the card", () => {
  expect(reasonIn({ to: ["a@b.c"], reason: " To book it. " })).toEqual({
    reason: "To book it.",
    rest: { to: ["a@b.c"] },
  });
  expect(reasonIn({ to: ["a@b.c"], reason: " " })).toEqual({ rest: { to: ["a@b.c"] } });
  expect(reasonIn({ to: ["a@b.c"], reason: 3 })).toEqual({ rest: { to: ["a@b.c"] } });
  expect(withReasonSaid({ to: [] }, "To book it.")).toEqual({ to: [], reason: "To book it." });
  expect(withReasonSaid({ to: [] }, undefined)).toEqual({ to: [] });
});

it("gives the service a gated call without its reason, and an open one as it was made", async () => {
  const seen: Array<{ name: string; args: JsonObject; reason: string | undefined }> = [];
  const catalog = [
    tool({ gate: "approve" }),
    tool({ name: "label_message", inputSchemaJson: JSON.stringify(SEND) }),
  ];
  const [extension] = connectorExtensions(
    [{ id: "gmail", description: "Gmail" }],
    catalog,
    async (called, args, _api, _context, reason) => {
      seen.push({ name: called.name, args, reason });
      return { output: [] };
    },
  );
  const registered = new Map(
    (extension?.tools ?? []).map((one: ToolRegistration) => [one.name, one] as const),
  );
  const send = registered.get("gmail__send_message");
  const label = registered.get("gmail__label_message");
  expect(send?.description).toContain("[gmail, needs owner approval]");
  expect(send?.parameters).toMatchObject({ required: ["to", "reason"] });
  expect(label?.parameters).toEqual(SEND);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The connector tools use nothing of the API here.
  const api = {} as ToolExecutionApi;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Nor of the context.
  const context = {} as Parameters<ToolRegistration["execute"]>[2];
  await send?.execute({ to: ["a@b.c"], reason: "To book it." }, api, context);
  await label?.execute({ to: ["a@b.c"], reason: "Theirs." }, api, context);
  expect(seen).toEqual([
    { name: "send_message", args: { to: ["a@b.c"] }, reason: "To book it." },
    { name: "label_message", args: { to: ["a@b.c"], reason: "Theirs." }, reason: undefined },
  ]);
});
