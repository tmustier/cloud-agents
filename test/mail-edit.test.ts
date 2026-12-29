import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import {
  draftUpdate,
  editableMail,
  editedCall,
  isEdited,
  losesFiles,
  mailChanges,
} from "../src/mail-edit.ts";
import type { MailEdit } from "../src/mail-edit.ts";

const SEND = "gmail__send_message";
const args = { to: ["Ada <ada@example.com>"], subject: "Tonight", body: "At eight\n" };
const draft = { connection: "gmail", mail: "gmail" };
const reply = { subject: "Re: Tonight", to: ["b@example.com"], cc: ["c@example.com"], ...draft };

const edited = (given: JsonObject, change: MailEdit, shown: JsonObject = draft, tool = SEND) =>
  editedCall(tool, given, shown, change);

it("offers every email as its card shows it, but for a saved draft whose files would be lost", () => {
  expect(editableMail(args, draft)).toEqual({ ...args, cc: [], bcc: [] });
  expect(editableMail({ messageId: "1", body: "Yes" }, reply)).toEqual({
    to: ["b@example.com"],
    cc: ["c@example.com"],
    bcc: [],
    subject: "Re: Tonight",
    body: "Yes",
  });
  const html = "<p>At <b>eight</b></p>";
  expect(editableMail({ ...args, htmlBody: html }, draft)).toMatchObject({
    body: "At eight",
    html,
  });
  const asked = { ...draft, question: { message: "Send to these?" } };
  expect(editableMail(args, asked)).toMatchObject({ subject: "Tonight" });
  const saved = { ...draft, subject: "Saved", body: "Text", to: ["b@example.com"] };
  expect(editableMail({ draftId: "1" }, saved)).toMatchObject({ body: "Text" });
  const superhuman = { ...saved, mail: "superhuman", body: html };
  expect(editableMail({ draft_id: "1" }, superhuman)).toMatchObject({ body: "At eight", html });

  const attached = { ...saved, attachments: [{ filename: "a.pdf" }] };
  expect(losesFiles({ draftId: "1" }, attached)).toBe(true);
  expect(losesFiles({ draftId: "1" }, { ...attached, keptFiles: true })).toBe(false);
  expect(losesFiles({ draftId: "1" }, { mail: "gmail", hasUnnamedFiles: true })).toBe(true);
  for (const [given, shown] of [
    [args, undefined],
    [args, { connection: "linear" }],
    [{ draftId: "1" }, attached],
  ] satisfies Array<[JsonObject, JsonObject | undefined]>) {
    expect(editableMail(given, shown)).toBeUndefined();
  }
});

it("keeps only what changed", () => {
  const same = { to: args.to, cc: [], subject: "Tonight ", body: "At eight" };
  expect(mailChanges(args, draft, same)).toBeUndefined();
  expect(
    mailChanges(args, draft, { ...same, cc: ["Bo <bo@example.com>"], body: "At nine" }),
  ).toEqual({ cc: ["bo@example.com"], body: "At nine" });
  expect(mailChanges(args, draft, { html: "<b>At</b> eight" })).toEqual({
    html: "<b>At</b> eight",
  });
  expect(() => mailChanges(args, draft, { to: ["ada"] })).toThrow("“ada” is not an email");
  expect(() => mailChanges(args, draft, { to: [] })).toThrow("Nobody");
  expect(() => mailChanges({}, undefined, {})).toThrow("can’t be edited");
});

it("puts the owner's words in place of the agent's, in the form the service takes", () => {
  const html = { ...args, htmlBody: "<p>At eight</p>" };
  expect(edited(html, { html: "<p>At <i>nine</i></p>", cc: ["bo@example.com"] })).toEqual({
    name: "send_message",
    args: {
      to: args.to,
      cc: ["bo@example.com"],
      subject: "Tonight",
      htmlBody: "<p>At <i>nine</i></p>",
      body: "At nine",
    },
  });
  expect(edited(html, { subject: "Later" }).args).toEqual({ ...html, subject: "Later" });
  expect(edited(args, { html: "<b>At</b> nine" }).args).toMatchObject({
    htmlBody: "<b>At</b> nine",
    body: "At nine",
  });
  const superhuman = { to: "a@example.com", body: "Hi" };
  expect(
    edited(
      superhuman,
      { to: ["b@example.com", "c@example.com"], html: "<b>Hi</b>" },
      { mail: "superhuman" },
      "superhuman__send_email",
    ).args,
  ).toEqual({ to: "b@example.com, c@example.com", body: "<b>Hi</b>" });
});

it("answers and forwards under another subject, which Gmail's own tools for it don't take", () => {
  const answer = { messageId: "1", body: "Yes", replyAll: true };
  expect(editedCall("gmail__reply", answer, reply, { body: "No" })).toEqual({
    name: "reply",
    args: { messageId: "1", to: reply.to, cc: reply.cc, body: "No", replyAll: false },
  });
  expect(editedCall("gmail__reply", answer, reply, { subject: "Dinner" })).toEqual({
    name: "send_message",
    args: {
      to: reply.to,
      cc: reply.cc,
      subject: "Dinner",
      body: "Yes",
      replyToMessageId: "1",
    },
  });
  const original = { sender: "ada@example.com", subject: "Tonight", plaintextBody: "At eight" };
  const forward = { messageId: "1", forwardText: "Look", to: ["b@example.com"] };
  const shown = { ...draft, subject: "Fwd: Tonight", forwarded: original };
  expect(editedCall("gmail__forward", forward, shown, { body: "See" })).toEqual({
    name: "forward",
    args: { ...forward, forwardText: "See" },
  });
  expect(editedCall("gmail__forward", forward, shown, { subject: "Dinner" })).toEqual({
    name: "send_message",
    args: {
      to: ["b@example.com"],
      subject: "Dinner",
      body: "Look\n\n---------- Forwarded message ---------\nFrom: ada@example.com\nSubject: Tonight\n\nAt eight",
    },
  });
  const html = { ...shown, forwarded: { ...original, htmlBody: "<p>At <b>eight</b></p>" } };
  expect(
    editedCall("gmail__forward", forward, html, { subject: "Dinner", body: "<See>" }).args,
  ).toMatchObject({
    htmlBody:
      '<div>&lt;See&gt;</div><br><div class="gmail_quote">---------- Forwarded message ---------<br>From: ada@example.com<br>Subject: Tonight<br><br><p>At <b>eight</b></p></div>',
  });
  const files = { ...shown, forwarded: { ...original, attachments: [{ filename: "a.pdf" }] } };
  expect(editableMail(forward, files)).not.toHaveProperty("subject");
  expect(() => mailChanges(forward, files, { subject: "Dinner" })).toThrow("with files");
});

it("writes into a saved draft, and knows whether the service kept it so", () => {
  const saved = { ...draft, to: ["b@example.com"], subject: "Saved", body: "Old", htmlBody: "Old" };
  expect(draftUpdate({ draftId: "1" }, saved, { html: "<b>New</b>" })).toEqual({
    name: "update_draft",
    args: { draftId: "1", htmlBody: "<b>New</b>" },
  });
  const files = [{ filename: "menu.txt", content: "SGk=" }];
  expect(draftUpdate({ draftId: "1" }, saved, { subject: "New" }, files)).toEqual({
    name: "update_draft",
    args: { subject: "New", attachments: files, draftId: "1" },
  });
  expect(draftUpdate(args, draft, { subject: "New" })).toBeUndefined();
  const superhuman = {
    mail: "superhuman",
    acting_email: "me@example.com",
    to: "b@example.com",
    subject: "Saved",
    body: "Old",
  };
  expect(draftUpdate({ draft_id: "1" }, superhuman, { subject: "New" })).toEqual({
    name: "create_or_update_draft",
    args: {
      draft_id: "1",
      acting_email: "me@example.com",
      to: "b@example.com",
      subject: "New",
      body: "Old",
    },
  });
  const before = { to: ["b@example.com"], cc: [], bcc: [], subject: "Saved", body: "Old" };
  const changes = { html: "<p>All</p><p>new</p>" };
  const now = { ...before, body: "All\nnew", html: "<div><p>All</p><p>new</p></div>" };
  expect(isEdited(before, now, changes)).toBe(true);
  expect(isEdited(before, { ...now, subject: "Other" }, changes)).toBe(false);
  expect(isEdited(before, { ...now, body: "Old" }, changes)).toBe(false);
});
