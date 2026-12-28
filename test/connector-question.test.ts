import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { askView, gmailDraft, isSaidByCard } from "../src/ask-view.ts";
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

const preview = (
  text: string,
  headings = "To: b＠example.\u2060com, a＠example.\u2060com  \n\nSubject: Hi – you  ",
) =>
  `${headings}\n\nBody:  \n${text}\n\n*Note: This preview shows full links for your review. The email will use clickable text.*`;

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

  describe("after the owner approved the call", () => {
    const letter = {
      to: ["a@example.com", "b@example.com"],
      subject: "Hi – you",
      body: "Hello\n\n+44 1",
    };
    it("needs no second yes to the same email", () => {
      expect(isSaidByCard(preview("Hello\n\n\\+44 1"), letter)).toBe(true);
      expect(isSaidByCard(preview("Hello\n\n\\+44 1"), { draftId: "r-1" }, letter)).toBe(true);
    });

    it("needs one to anything the card did not show", () => {
      const same = "Hello\n\n+44 1";
      expect(isSaidByCard(preview(`${same}\n\nMy signature`), letter)).toBe(false);
      expect(isSaidByCard(preview(same, "To: c＠example.com\n\nSubject: Hi – you"), letter)).toBe(
        false,
      );
      expect(isSaidByCard(preview(same, "Subject: Hi – you"), letter)).toBe(false);
      expect(
        isSaidByCard(preview(same, "To: a@example.com, b@example.com\nSubject: Yo"), letter),
      ).toBe(false);
      expect(isSaidByCard(`They are outside your company.\n${preview(same)}`, letter)).toBe(false);
      expect(isSaidByCard(preview(same), { draftId: "r-1" })).toBe(false);
      expect(isSaidByCard("Send it?", letter)).toBe(false);
    });

    it("takes a reply's subject from the message it answers, but not its recipients", () => {
      const reply = { messageId: "m-1", to: ["a@example.com"], body: "Yes" };
      const asked = preview("Yes", "To: a@example.com\n\nSubject: Re: Hi");
      expect(isSaidByCard(asked, reply)).toBe(true);
      expect(isSaidByCard(asked, { messageId: "m-1", body: "Yes" })).toBe(false);
    });
  });
});
