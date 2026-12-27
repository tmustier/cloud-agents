import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { askView, gmailDraft } from "../src/ask-view.ts";
import { questionIn, questionText, wantsToAsk, yesTo } from "../src/connector-question.ts";

const asks = (requestedSchema: JsonObject, message = "Send it?") => ({
  resultType: "input_required",
  requestState: "s1",
  inputRequests: { a: { method: "elicitation/create", params: { message, requestedSchema } } },
});

const question = (requestedSchema: JsonObject) => {
  const found = questionIn(asks(requestedSchema));
  if (found === undefined) {
    throw new Error("no question");
  }
  return found;
};

const choice = (...values: Array<string>) =>
  yesTo(question({ properties: { c: { enum: values } }, required: ["c"] }))?.inputResponses;

describe("a question by a connector's server", () => {
  it("is told apart from an answer", () => {
    expect(questionIn({ content: [] })).toBeUndefined();
    expect(question({})).toMatchObject({ state: "s1" });
  });

  it("is answered by a yes that ticks only what is required", () => {
    const one = question({
      properties: {
        ok: { type: "boolean", title: "I am sure" },
        format: { type: "string", default: "plain" },
        always: { type: "boolean", title: "Don't ask again" },
      },
      required: ["ok", "format"],
    });
    expect(yesTo(one)).toEqual({
      inputResponses: { a: { action: "accept", content: { ok: true, format: "plain" } } },
      requestState: "s1",
    });
    expect(questionText(one)).toEqual({
      message: "Send it?",
      answers: 'I am sure: Yes\nformat: "plain"',
    });
  });

  it("allows a choice this once, and never always", () => {
    expect(choice("ALLOW_TOOL_ALWAYS", "ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "DENY_ONCE")).toEqual(
      { a: { action: "accept", content: { c: "ALLOW_ONCE" } } },
    );
    expect(choice("approve", "reject")).toEqual({
      a: { action: "accept", content: { c: "approve" } },
    });
    expect(choice("ALLOW_ALWAYS", "DENY_ONCE")).toBeUndefined();
    expect(choice("red", "blue")).toBeUndefined();
  });

  it("is not answered when it wants more than a yes", () => {
    expect(
      yesTo(question({ properties: { why: { type: "string" } }, required: ["why"] })),
    ).toBeUndefined();
    expect(yesTo({ requests: {} })).toBeUndefined();
    expect(yesTo({ requests: { a: { method: "sampling/createMessage" } } })).toBeUndefined();
    expect(
      yesTo({ requests: { a: { method: "elicitation/create", params: { mode: "url" } } } }),
    ).toBeUndefined();
  });

  it("is noticed when the server refuses a client that can't ask", () => {
    const text = '{"error":{"code":-32021,"message":"needs confirmation"},"id":6,"jsonrpc":"2.0"}';
    expect(wantsToAsk(Object.assign(new Error("400"), { data: { status: 400, text } }))).toBe(true);
    expect(wantsToAsk(Object.assign(new Error("no"), { code: -32_021 }))).toBe(true);
    expect(wantsToAsk(Object.assign(new Error("no"), { data: { text: "oops" } }))).toBe(false);
    expect(wantsToAsk(new Error("no"))).toBe(false);
  });

  it("shows the Gmail draft it is about", () => {
    const draft = gmailDraft(
      '{"id":"r-1","subject":"Hi","toRecipients":["a@example.com"],"plaintextBody":"Hello"}',
    );
    const asked = { message: "To: a＠example.\u2060com\n\nBody:\nHello", answers: "Allow? Once" };
    expect(
      askView("gmail__send_message", { draftId: "r-1" }, { ...draft, question: asked }),
    ).toEqual({
      title: "Send this message?",
      fields: [
        { name: "To", value: "a@example.com" },
        { name: "Subject", value: "Hi" },
        { name: "Gmail asks", value: "Allow? Once" },
      ],
      body: "Hello",
    });
    const warns = { ...asked, message: "They are outside your company." };
    expect(
      askView("gmail__send_message", { draftId: "r-1" }, { ...draft, question: warns }).body,
    ).toBe("They are outside your company.\n\nHello");
    const unseen = askView("gmail__send_message", { draftId: "r-1" }, { question: asked });
    expect(unseen.body).toBe(asked.message);
    expect(unseen.fields[0]).toEqual({ name: "DraftId", value: "r-1" });
  });
});
