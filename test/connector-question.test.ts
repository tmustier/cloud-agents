import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { addedTo, askView, gmailDraft, isRelinked, trueLinks } from "../src/ask-view.ts";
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

  describe("about an email that its card shows", () => {
    const letter = {
      to: ["a@example.com", "b@example.com"],
      subject: "Hi – you",
      body: "Hello\n\n+44 1",
    };
    const real = String.raw`To: alex＠example.${"\u2060"}com  ${"\n\n"}Subject: Test 3: edit me on the card  ${"\n\n"}Attachments: menu.txt  ${"\n\n"}Body:  ${"\n"}Hi Alex,${"\n\n"}\- The formatting should stay${"\n"}\- See https://www.google.com/url?q=https://test.com`;
    const listed = {
      mail: "gmail",
      from: "alex.sender@example.com",
      connection: "gmail",
      to: ["alex@example.com"],
      subject: "Test 3: edit me on the card",
      attachments: [{ filename: "menu.txt" }],
      body: "",
      htmlBody:
        '<p>Hi Alex,</p><ul><li>The formatting should stay</li><li><b>See</b><a href="https://test.com"> this</a></li></ul>',
    };

    it("adds nothing with the email itself, however Gmail lays its text out", () => {
      expect(addedTo(preview("Hello\n\n\\+44 1"), letter)).toBe("");
      expect(addedTo(preview("Hello\n\n\\+44 1"), { draftId: "r-1" }, letter)).toBe("");
      expect(addedTo(real, { draftId: "r-1" }, listed)).toBe("");
      const answers = "Allow cloud-agents to use send_message for this recipient? Allow once";
      const view = askView(
        "gmail__send_message",
        { draftId: "r-1" },
        { ...listed, question: { message: real, answers } },
      );
      expect(view.says).toBeUndefined();
      expect(view.title).toBe("Send this email?");
      expect(view.fields.map(({ name }) => name)).toEqual(["From", "To", "Subject", "Attached"]);
    });

    it("adds nothing when Gmail only straightens the quotes of a subject or a file's name", () => {
      const curly = {
        to: ["a@example.com"],
        subject: "Where is Ada’s “lost” will — in Québec?",
        attachments: [{ filename: "Ada’s letter.pdf" }],
        body: "Hello",
      };
      const headings = `To: a＠example.\u2060com  \n\nSubject: Where is Ada's "lost" will — in Québec?  \n\nAttachments: Ada's letter.pdf  `;
      expect(addedTo(preview("Hello", headings), curly)).toBe("");
      const other = `To: a@example.com\nSubject: Where is Bob's will?\nAttachments: Ada's letter.pdf`;
      expect(addedTo(preview("Hello", other), curly)).toBe("Subject: Where is Bob's will?");
    });

    it("adds what the card doesn't show, and that alone", () => {
      const same = "Hello\n\n+44 1";
      expect(addedTo(`They are outside your company.\n${preview(same)}`, letter)).toBe(
        "They are outside your company.",
      );
      expect(addedTo(preview(same, "To: c＠example.com\n\nSubject: Hi – you"), letter)).toBe(
        "To: c＠example.com",
      );
      expect(addedTo(preview(same, "Subject: Hi – you"), letter)).toBe(
        "It doesn’t name To: a@example.com, b@example.com",
      );
      const { to, ...answer } = { ...letter, messageId: "m-1" };
      expect(addedTo(preview(same, "Subject: Hi – you"), answer, { to })).toBe("");
      expect(addedTo(preview(same, "To: c@example.com\nSubject: Hi – you"), answer, { to })).toBe(
        "To: c@example.com",
      );
      expect(addedTo(preview(same, "To: a@example.com, b@example.com\nSubject: Yo"), letter)).toBe(
        "Subject: Yo",
      );
      expect(
        addedTo(
          preview(same).replace("The email will use clickable text.", "It will cc your team."),
          letter,
        ),
      ).toContain("It will cc your team.");
      const headings = "To: a@example.com, b@example.com\nSubject: Hi – you";
      for (const line of [
        "To: a@example.com, b@example.com",
        "Bcc: b@example.com",
        "Attachments: receipt.txt",
      ]) {
        expect(addedTo(preview(same, `${headings}\n${line}`), letter)).toBe(line);
      }
      expect(addedTo(preview(same), { ...letter, cc: ["d@example.com"] })).toContain(
        "Cc: d@example.com",
      );
    });

    it("is shown whole where the card can't show the email", () => {
      expect(addedTo(preview("Hello"), { draftId: "r-1" })).toBe(preview("Hello"));
      expect(addedTo("Send it?", letter)).toBe("Send it?");
    });

    it("needs the reply subject and recipients on the card", () => {
      const reply = { messageId: "m-1", to: ["a@example.com"], body: "Yes" };
      const asked = preview("Yes", "To: a@example.com\n\nSubject: Re: Hi");
      expect(addedTo(asked, reply)).toBe("Subject: Re: Hi");
      expect(addedTo(asked, reply, { subject: "Re: Hi" })).toBe("");
      expect(addedTo(asked, reply, { subject: "Re: Something else" })).not.toBe("");
      expect(addedTo(asked, { messageId: "m-1", body: "Yes" })).not.toBe("");
    });
  });

  it("shows where a link leads that Google saved as one through its own page", () => {
    // As Google saved `https://test.com/a?b=1&c=2` on 29 December 2026.
    const html =
      '<a href="https://www.google.com/url?q=https://test.com/a?b%3D1%26c%3D2&amp;source=gmail&amp;ust=1798664979752000&amp;sa=E">this page</a>';
    expect(trueLinks(html, true)).toBe('<a href="https://test.com/a?b=1&amp;c=2">this page</a>');
    expect(
      gmailDraft(
        JSON.stringify({
          id: "r-1",
          plaintextBody:
            "See https://www.google.com/url?q=https://test.com/a?b%3D1%26c%3D2&source=gmail&ust=1798665041414000&sa=E.",
          htmlBody: html,
        }),
      ),
    ).toMatchObject({ body: "See https://test.com/a?b=1&c=2.", htmlBody: trueLinks(html, true) });
    const own = "https://www.google.com/url?q=https://test.com";
    expect(trueLinks(own, false)).toBe(own);
  });

  it("says when the recipient gets Google's links in place of those on the card", () => {
    const gmail = { mail: "gmail" };
    for (const body of ["See https://a.example/b", "See example.com.", "www.test.org/a"]) {
      expect(isRelinked({ body }, gmail)).toBe(true);
      expect(askView("gmail__send_message", { to: ["a@b.com"], body }, gmail).note).toBeDefined();
    }
    for (const body of ["Write to me@example.com", "menu.txt, e.g. at 8.30"]) {
      expect(isRelinked({ body }, gmail)).toBe(false);
    }
    expect(isRelinked({ body: "https://a.example" }, { mail: "superhuman" })).toBe(false);
    // Links typed into the draft in Gmail stay as they are, until the text is saved from here.
    const call = { draftId: "r-1" };
    const link = '<a href="https://a.example">a</a>';
    expect(isRelinked(call, { ...gmail, htmlBody: link })).toBe(false);
    expect(isRelinked(call, { ...gmail, htmlBody: link }, link)).toBe(true);
    expect(isRelinked(call, { ...gmail, relinked: true })).toBe(true);
    expect(isRelinked(call, { ...gmail, relinked: true }, "No link")).toBe(false);
  });
});
