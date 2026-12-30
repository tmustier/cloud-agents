import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { changesOn } from "../src/approvals.ts";
import { askView } from "../src/ask-view.ts";
import type { CatalogTool } from "../src/connector-policy.ts";
import { mailArguments, mailSnapshot, sameMailContext } from "../src/mail.ts";
import {
  draftToSend,
  draftUpdate,
  isEdited,
  splitPeople,
  editableMail,
  editedCall,
  mailChanges,
  readMailEdit,
} from "../src/mail-edit.ts";
import type { MailEdit } from "../src/mail-edit.ts";
import { fc } from "./property.ts";

const gmail: CatalogTool = {
  connector: "work",
  name: "send_message",
  mail: "gmail",
  read: false,
  gate: "approve",
  description: "",
  inputSchemaJson: "{}",
};
const source = (message: JsonObject) => ({
  call: async () => ({
    isError: false,
    content: [{ type: "text" as const, text: JSON.stringify(message) }],
  }),
  sendsAsOwner: async () => "me@example.com",
});
const text = fc.constantFrom("Yes", "Café ☕", "مرحبا", "e\u0301", "<code> & tea", "__proto__");
const to = ["ada@example.com"];
const cc = ["bee@example.org"];
const bcc = ["copy@example.net"];
const subject = "Picnic";
const files = [{ filename: "menu.txt", content: "SGk=" }];
const message = {
  id: "m1",
  sender: to.join(),
  subject,
  viewUrl: "https://mail.google.com/mail/?authuser=me%40example.com",
  toRecipients: ["me@example.com", ...cc],
  ccRecipients: ["Ada@example.com", ...bcc],
  bccRecipients: ["not-on-the-card@example.com"],
  plaintextBody: "Original invitation",
};

function approve(args: JsonObject, draft: JsonObject, written: MailEdit) {
  const edit = mailChanges(args, draft, written);
  if (edit === undefined) {
    throw new Error("Expected a change");
  }
  const card = { argumentsJson: JSON.stringify(args), draftJson: JSON.stringify(draft) };
  expect(changesOn(card, readMailEdit(structuredClone(edit)) ?? {})).toEqual(edit);
  return edit;
}

const people = fc.subarray(["sol@example.net", "jo+guest@example.com", "li@example.org"]);
const revision = fc.record(
  {
    to: people,
    cc: people,
    bcc: fc.subarray(["jo@example.org", "copy@example.net"], { minLength: 1 }),
    subject: text,
  },
  { requiredKeys: [] },
);

it("addresses edited Gmail replies and sends to exactly the people left on the card", async () => {
  await fc.assert(
    fc.asyncProperty(fc.boolean(), revision, text, async (reply, change, body) => {
      const tool = { ...gmail, name: reply ? "reply" : "send_message" };
      const args = {
        ...(reply ? { messageId: "m1", replyAll: true } : { to, cc, subject }),
        bcc,
        body: "Old",
        attachments: files,
      };
      const provider = source(message);
      const draft = await mailSnapshot(provider, tool, args);
      const before = { to, cc, bcc, subject: reply ? `Re: ${subject}` : subject, body: "Old" };
      expect(editableMail(args, draft)).toEqual(before);
      const view = askView(`work__${tool.name}`, args, draft);
      expect(Object.fromEntries(view.fields.map(({ name, value }) => [name, value]))).toMatchObject(
        {
          From: "me@example.com",
          To: to.join(),
          Cc: cc.join(),
          Bcc: bcc.join(),
          Subject: before.subject,
          Attached: "menu.txt · 2 bytes",
        },
      );
      expect(view.body).toBe(before.body);
      const expected = { ...before, ...change, body };
      const edit = approve(args, draft, expected);
      const call = editedCall(`work__${tool.name}`, args, draft, edit);
      const method = { ...gmail, name: call.name };
      const current = await mailSnapshot(provider, method, call.args);
      expect(sameMailContext(draft, current, edit)).toBe(true);
      const sending = mailArguments(method, call.args, current);
      expect(sending).toMatchObject({
        to: expected.to,
        cc: expected.cc,
        bcc: expected.bcc,
        body,
        attachments: files,
      });
      expect(sending.replyAll).not.toBe(true);
      expect(draftToSend(call.name, call.args, current)).toEqual({
        ...expected,
        attachments: files,
        ...(reply && { replyToMessageId: "m1" }),
      });
    }),
  );
});

it("forwards the note and original together through the owner's Gmail unless files have to stay with the original", async () => {
  await fc.assert(
    fc.asyncProperty(text, fc.boolean(), fc.boolean(), async (body, attached, rich) => {
      const tool = { ...gmail, name: "forward" };
      const args = { to, messageId: "m1", forwardText: "Old" };
      const original = { ...message, ...(attached && { attachments: files }) };
      const provider = source(original);
      const draft = await mailSnapshot(provider, tool, args);
      const view = askView("work__forward", args, draft);
      expect(view.quoted).toContain(message.plaintextBody);
      expect(draft.isOwnSend === true).toBe(!attached);
      const note = rich ? { html: `<b>${body}</b>` } : { body };
      const edit = approve(args, draft, note);
      const call = editedCall("work__forward", args, draft, edit);
      const newer = await mailSnapshot(
        source({ ...original, plaintextBody: "Different invitation" }),
        tool,
        call.args,
      );
      expect(sameMailContext(draft, newer, edit)).toBe(false);
      const own = draftToSend(call.name, call.args, draft);
      if (attached) {
        expect(own).toBeUndefined();
        expect(call.args).toMatchObject({ to, messageId: "m1" });
        expect(() => mailChanges(args, draft, { subject: "New" })).toThrow("with files");
      } else {
        expect(own).toMatchObject({ to, subject: `Fwd: ${subject}` });
        const sent = String(own?.[rich ? "htmlBody" : "body"]);
        expect(sent.startsWith(note.html ?? body)).toBe(true);
        expect(sent).toContain(message.plaintextBody);
        expect(sent).not.toContain("Old");
      }
    }),
  );
});

it("puts the files back on a Gmail draft and detects any drift behind the edited card", async () => {
  await fc.assert(
    fc.property(text, fc.boolean(), fc.uint8Array({ minLength: 1 }), (value, writeText, bytes) => {
      const attachments = [
        { filename: "menu.txt", content: Buffer.from(bytes).toString("base64") },
      ];
      const args = { draftId: "d1" };
      const draft = {
        mail: "gmail",
        messageId: "v1",
        threadId: "t1",
        from: "host@example.com",
        to,
        cc,
        bcc,
        subject,
        body: "Original text alternative",
        htmlBody: "<b>Original</b>",
        attachments,
        keptFiles: true,
      };
      const edit = approve(
        args,
        draft,
        writeText ? { html: `<b>New</b> ${value}` } : { subject: value },
      );
      const fields = writeText ? { htmlBody: edit.html ?? "" } : { subject: value };
      const saved = draftUpdate(args, draft, edit, attachments);
      expect(saved).toEqual({ name: "update_draft", args: { ...args, ...fields, attachments } });
      const next = { ...draft, ...fields, messageId: "v2", ...(writeText && { body: "" }) };
      const before = editableMail(args, draft);
      if (before === undefined) {
        throw new Error("Expected an editable draft");
      }
      const matches = (now: JsonObject) => {
        const card = editableMail(args, now);
        return (
          card !== undefined && isEdited(before, card, edit) && sameMailContext(draft, now, edit)
        );
      };
      expect(matches(next)).toBe(true);
      for (const change of [
        { from: "other@example.com" },
        { threadId: "t2" },
        { to: cc },
        { cc: [] },
        { bcc: to },
        { subject: "Different" },
        { htmlBody: "<b>Other</b>" },
        { attachments: [{ filename: "menu.txt", content: "" }] },
        { body: "Other alternative" },
      ]) {
        expect(matches({ ...next, ...change })).toBe(false);
      }
      expect(editableMail(args, { ...draft, keptFiles: false })).toBeUndefined();
    }),
  );
});

const addressee = fc.constantFrom(
  '"Lake, Ada" <ada@example.com>',
  '"Lee; Jo" <jo@example.org>',
  String.raw`"Dee \"Tea\", Li" <li@example.com>`,
  "باسم <basim@example.com>",
  "name+tag@example.net",
);
it("keeps quoted names together and Superhuman's account and recipients intact when only the subject changes", async () => {
  await fc.assert(
    fc.property(
      fc.uniqueArray(addressee, { minLength: 1 }),
      fc.boolean(),
      text,
      (list, asString, next) => {
        const to = asString ? list.join(", ") : list;
        const args = { draft_id: "d1" };
        const draft = {
          mail: "superhuman",
          acting_email: "host@example.org",
          to,
          subject,
          body: "<b>Yes</b>",
        };
        const shown = editableMail(args, draft);
        expect(shown?.to).toEqual(list);
        const edit = approve(args, draft, { to: splitPeople(list.join(", ")), subject: next });
        expect(edit).toEqual({ subject: next });
        expect(draftUpdate(args, draft, edit)).toEqual({
          name: "create_or_update_draft",
          args: { ...args, acting_email: draft.acting_email, to, subject: next, body: draft.body },
        });
      },
    ),
  );
});
