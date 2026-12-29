import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { askView, gmailDraft, isSaidByCard } from "../src/ask-view.ts";
import {
  gmailOnce,
  questionIn,
  questionText,
  wantsToAsk,
  yesTo,
} from "../src/connector-question.ts";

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

/** Gmail's confirmation of an email to one person. */
const toOne = (body: string) => `To: a＠example.\u2060com  \n\nSubject: Hi  \n\nBody:  \n${body}`;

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
    const asked = {
      message: "To: a＠example.\u2060com\n\nSubject: Hi\n\nBody:\nHello",
      answers: "Allow? Once",
    };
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

  it("shares a yes only with a single known allow-once field and no new warning", () => {
    const choice = {
      title: "Allow cloud-agents to use reply for this recipient?",
      type: "string",
      enum: ["ALLOW_TOOL_ALWAYS", "ALLOW_ONCE"],
    };
    const schema = { properties: { approval_choice: choice }, required: ["approval_choice"] };
    const first = question(schema);
    expect(gmailOnce(first, "reply")).toBe(true);
    expect(gmailOnce(first, "send_message")).toBe(false);
    expect(
      gmailOnce(
        question({ ...schema, description: "Other recipients outside the company" }),
        "reply",
      ),
    ).toBe(false);
    expect(
      gmailOnce(
        question({
          ...schema,
          properties: { ...schema.properties, always: { type: "boolean" } },
          required: ["approval_choice", "always"],
        }),
        "reply",
      ),
    ).toBe(false);
    const warning = question({
      ...schema,
      properties: { approval_choice: { ...choice, description: "Also shares the thread" } },
    });
    expect(gmailOnce(warning, "reply")).toBe(false);
    expect(questionText(warning).answers).toContain("Also shares the thread");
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

    it("knows an HTML letter by its words, however Gmail lays it out, and still shows what Gmail adds", () => {
      const letter = {
        to: ["a@example.com"],
        subject: "Hi",
        htmlBody:
          '<p>See <b>you</b></p><ul><li>At <a href="https://a.example/x">ours</a></li></ul>',
      };
      expect(
        isSaidByCard(toOne("See **you**\n\n* At [ours](https://a.\u2060example/x)"), letter),
      ).toBe(true);
      expect(isSaidByCard(toOne("See **you**\n\n* At ours"), letter)).toBe(false);
      expect(isSaidByCard(toOne("See you at [ours](https://a.example/x). External!"), letter)).toBe(
        false,
      );
    });

    it("knows an HTML letter with a list, a link and an entity as Gmail lays it out", () => {
      // The preview as Google sent it on 29 December 2026.
      const real = String.raw`To: alice＠example.${"\u2060"}com  ${"\n\n"}Subject: Test 3: edit me on the card  ${"\n\n"}Attachments: menu.txt  ${"\n\n"}Body:  ${"\n"}Hi Thomas,${"\n\n"}Change this bold word on the card, then press Approve edits.${"\n\n"}\- The formatting should stay${"\n"}\- The file menu.txt should still be attached${"\n\n"}Your agent`;
      const letter = {
        mail: "gmail",
        from: "alice@example.com",
        connection: "gmail",
        to: ["alice@example.com"],
        subject: "Test 3: edit me on the card",
        attachments: [{ filename: "menu.txt" }],
        body: "",
        htmlBody:
          "<p>Hi Thomas,</p><p>Change <b>this bold word</b> on the card, then press Approve edits.</p><ul><li>The formatting should stay</li><li>The file menu.txt should still be attached</li></ul><p>Your agent</p>",
      };
      expect(isSaidByCard(real, { draftId: "r-1" }, letter)).toBe(true);
      const answers = "Allow cloud-agents to use send_message for this recipient? Allow once";
      const ask = (message: string) =>
        askView(
          "gmail__send_message",
          { draftId: "r-1" },
          { ...letter, question: { message, answers } },
        );
      expect(ask(real).says).toBeUndefined();
      expect(ask(real).fields.map(({ name }) => name)).toEqual([
        "From",
        "To",
        "Subject",
        "Attached",
      ]);
      expect(ask(`External recipient!\n${real}`).says).toContain("External recipient!");
      expect(ask(`External recipient!\n${real}`).fields).toContainEqual({
        name: "Gmail asks",
        value: answers,
      });
      const typed = { ...letter, attachments: [], subject: "Hi", to: ["a@example.com"] };
      expect(
        isSaidByCard(toOne("1. We’re co-hosts\n2. Nº — é"), {
          ...typed,
          htmlBody: "<ol><li>We&rsquo;re co-hosts</li><li>Nº &#8212; &#xE9;</li></ol>",
        }),
      ).toBe(true);
    });

    it("does not collapse meaningful characters or hide an extra warning behind repeated text", () => {
      const mail = { to: ["a@example.com"], subject: "Hi", body: "Pay 1 200" };
      const headings = "To: a@example.com\nSubject: Hi";
      const message = preview(mail.body, headings);
      for (const changed of [
        preview("Pay 1200", headings),
        preview(String.raw`Pay 1\ 200`, headings),
        preview("Pay 1 ２００", headings),
        preview(mail.body, `${headings}\nTo: a@example.com`),
        preview(mail.body, `${headings}\nBcc: b@example.com`),
        preview(mail.body, `${headings}\nAttachments: receipt.txt`),
        message.replace("The email will use clickable text.", "The email will cc your team."),
      ]) {
        expect(isSaidByCard(changed, mail)).toBe(false);
      }
      expect(isSaidByCard(message, { ...mail, cc: ["b@example.com"] })).toBe(false);
      expect(isSaidByCard(message, { ...mail, bcc: ["c@example.com"] })).toBe(false);
      const warning = `Goes outside the company.\n${message}`;
      expect(
        askView("gmail__send_message", mail, { question: { message: warning } }).body,
      ).toContain(warning);
    });

    it("needs the reply subject and recipients on the card", () => {
      const reply = { messageId: "m-1", to: ["a@example.com"], body: "Yes" };
      const asked = preview("Yes", "To: a@example.com\n\nSubject: Re: Hi");
      expect(isSaidByCard(asked, reply)).toBe(false);
      expect(isSaidByCard(asked, reply, { subject: "Re: Hi" })).toBe(true);
      expect(isSaidByCard(asked, reply, { subject: "Re: Something else" })).toBe(false);
      expect(isSaidByCard(asked, { messageId: "m-1", body: "Yes" })).toBe(false);
    });
  });
});
