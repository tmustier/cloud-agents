import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { editableMail, editedArguments, isEdited, mailChanges } from "../src/mail-edit.ts";

const SEND = "gmail__send_message";
const args = { to: ["Ada <ada@example.com>"], subject: "Tonight", body: "At eight\n" };
const draft = { connection: "gmail", mail: "gmail" };

it("offers what the card shows, and nothing where an edit would be lost", () => {
  expect(editableMail(SEND, args, draft)).toEqual({ ...args, cc: [] });
  expect(
    editableMail("gmail__reply", { body: "Yes" }, { ...draft, to: ["b@example.com"] }),
  ).toEqual({ to: ["b@example.com"], cc: [], body: "Yes" });
  const saved = { ...draft, subject: "Saved", body: "Text", to: ["b@example.com"] };
  expect(editableMail(SEND, { draftId: "1" }, saved)).toMatchObject({ body: "Text" });
  const refused: Array<[JsonObject, JsonObject | undefined]> = [
    [args, undefined],
    [args, { connection: "linear" }],
    [args, { ...draft, question: { message: "Send to these?" } }],
    [{ draftId: "1" }, { ...saved, attachments: [{ filename: "a.pdf" }] }],
    [{ draft_id: "1" }, { ...saved, mail: "superhuman" }],
  ];
  for (const [given, shown] of refused) {
    expect(editableMail(SEND, given, shown)).toBeUndefined();
  }
});

it("keeps only what changed", () => {
  const same = { to: args.to, cc: [], subject: "Tonight ", body: "At eight" };
  expect(mailChanges(SEND, args, draft, same)).toBeUndefined();
  expect(
    mailChanges(SEND, args, draft, { ...same, cc: ["Bo <bo@example.com>"], body: "At nine" }),
  ).toEqual({ cc: ["bo@example.com"], body: "At nine" });
  expect(() => mailChanges(SEND, args, draft, { to: ["ada"] })).toThrow("“ada” is not an email");
  expect(() => mailChanges(SEND, args, draft, { to: [] })).toThrow("Nobody");
  expect(() => mailChanges("linear__save", {}, undefined, {})).toThrow("can’t be edited");
});

it("puts the owner's words in place of the agent's, in the form the service takes", () => {
  const html = { ...args, htmlBody: "<p>At eight</p>" };
  const changes = { body: "At nine", cc: ["bo@example.com"] };
  const sent = editedArguments(SEND, html, draft, changes);
  expect(sent).toEqual({ ...args, ...changes });
  expect(isEdited(SEND, sent, draft, changes)).toBe(true);
  expect(isEdited(SEND, sent, draft, { body: "At ten" })).toBe(false);
  expect(editedArguments(SEND, html, draft, { subject: "Later" })).toEqual({
    ...html,
    subject: "Later",
  });
  expect(
    editedArguments("gmail__forward", { messageId: "1", forwardText: "Look" }, draft, {
      body: "See below",
    }),
  ).toEqual({ messageId: "1", forwardText: "See below" });
  const superhuman = { to: "a@example.com", body: "Hi" };
  expect(
    editedArguments(
      "superhuman__send_email",
      superhuman,
      { mail: "superhuman" },
      {
        to: ["b@example.com", "c@example.com"],
      },
    ),
  ).toEqual({ to: "b@example.com, c@example.com", body: "Hi" });
});
