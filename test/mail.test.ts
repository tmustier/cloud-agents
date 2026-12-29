import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vite-plus/test";
import { askLines, askView, isSaidByCard } from "../src/ask-view.ts";
import type { CatalogTool } from "../src/connector-policy.ts";
import { mailSnapshot, sameMail } from "../src/mail.ts";

const gmail: CatalogTool = {
  connector: "work",
  name: "send_message",
  mail: "gmail",
  read: false,
  gate: "approve",
  description: "",
  inputSchemaJson: "{}",
};
const superhuman: CatalogTool = { ...gmail, mail: "superhuman", name: "send_draft" };
const source = (mail: JsonObject, isError = false) => ({
  call: vi.fn(async () => ({
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(mail) }],
  })),
});
const draft = {
  id: "d1",
  sender: "host@example.com",
  toRecipients: ["guest@example.com"],
  ccRecipients: ["copy@example.com"],
  bccRecipients: ["hidden@example.com"],
  subject: "Picnic",
  plaintextBody: "Bring a plate",
  htmlBody: '<a href="https://example.com/menu">Menu</a>',
  attachments: [{ filename: "plan.txt", id: "file-1" }],
  revision: "r1",
};
const args = { draftId: draft.id };

it("loads all versions of the text and attachments, including undisplayed revision data", async () => {
  const gmailDraft = source(draft);
  const letter = await mailSnapshot(gmailDraft, gmail, args);
  expect(gmailDraft.call).toHaveBeenCalledWith(
    "work",
    "get_draft",
    { draftId: "d1", messageFormat: "FULL_CONTENT" },
    { retryable: true },
  );
  const preview = askLines(askView("work__send_message", args, letter));
  for (const text of [
    "host@example.com",
    "guest@example.com",
    "copy@example.com",
    "hidden@example.com",
    "Picnic",
    "Bring a plate",
    "Menu (https://example.com/menu)",
    "plan.txt",
    "file-1",
  ]) {
    expect(preview).toContain(text);
  }
  const shuffled = Object.fromEntries(Object.entries(letter).toReversed());
  expect(sameMail({ ...letter, question: { message: "Confirm" } }, shuffled)).toBe(true);
  for (const changes of [
    { revision: "r2" },
    { sender: "other@example.com" },
    { toRecipients: ["other@example.com"] },
    { ccRecipients: [] },
    { bccRecipients: [] },
    { htmlBody: "New link" },
    { plaintextBody: "New wording" },
    { attachments: [{ filename: "plan.txt", id: "file-2" }] },
  ]) {
    const current = await mailSnapshot(source({ ...draft, ...changes }), gmail, args);
    expect(sameMail(letter, current)).toBe(false);
  }
});

it("matches a forward only if the quoted message is present in full", async () => {
  const message = { messageId: "m1", to: ["guest@example.com"], forwardText: "From the host" };
  const letter = await mailSnapshot(
    source({ ...draft, id: "m1" }),
    { ...gmail, name: "forward" },
    message,
  );
  const view = askView("work__forward", message, letter);
  expect(view.body).toContain("Menu (https://example.com/menu)");
  expect(askLines(view)).toContain("plan.txt · size unknown · contents not shown");
  const heading = "To: guest@example.com\nSubject: Fwd: Picnic\nBody:\n";
  expect(isSaidByCard(heading + message.forwardText, message, letter)).toBe(false);
  expect(isSaidByCard(heading + String(view.body), message, letter)).toBe(true);
});

it("does not substitute a different draft, an old copy, or ignored message fields", async () => {
  await expect(mailSnapshot(source(draft), gmail, { draftId: "d2" })).rejects.toThrow(
    "requested draft",
  );
  await expect(mailSnapshot(source(draft, true), gmail, args)).rejects.toThrow("Nothing sent");
  await expect(mailSnapshot(source({ id: "d1" }), gmail, args)).rejects.toThrow("full text");
  await expect(mailSnapshot(source(draft), gmail, { ...args, body: "Ignored" })).rejects.toThrow(
    "draftId alone",
  );
});

it("checks the requested Superhuman account and shows quoted text and live attachments", async () => {
  const call = { draft_id: "d1", acting_email: "host@example.com" };
  const data = {
    ...call,
    to: "guest@example.com",
    body: "Invite",
    quoted_content: "Old message",
    attachments: [{ id: "a", name: "list.txt" }],
  };
  const service = source({ draft: data });
  const letter = await mailSnapshot(service, superhuman, call);
  expect(service.call).toHaveBeenCalledWith("work", "get_draft", call, { retryable: true });
  const preview = askLines(askView("work__send_draft", call, letter));
  expect(preview).toContain("Old message");
  expect(preview).toContain("list.txt · size unknown · contents not shown");
  await expect(
    mailSnapshot(service, superhuman, { ...call, acting_email: "other@example.com" }),
  ).rejects.toThrow("another account");
  await expect(mailSnapshot(service, superhuman, { draft_id: "d2" })).rejects.toThrow(
    "requested draft",
  );
});

it("distinguishes different bytes under one name without putting base64 on the card", async () => {
  const pool = source({});
  const attachment = async (content: string) => {
    const message = {
      to: ["guest@example.com"],
      body: "Read <code> as text",
      attachments: [{ filename: "list.txt", content }],
    };
    const letter = await mailSnapshot(pool, gmail, message);
    const shown = askLines(askView("work__send_message", message, letter));
    expect(shown).toContain("list.txt · 4 bytes · contents not shown");
    expect(shown).toContain("Read <code> as text");
    expect(shown).not.toContain(content);
    return shown;
  };
  expect(await attachment("dGVzdA==")).not.toEqual(await attachment("YWJjZA=="));
});

it("gives an actionable error instead of approving unknown recipients, a missing source or an unseen signature", async () => {
  const reply = { ...gmail, name: "reply" };
  const sourceMail = source({ id: "m1", sender: "host@example.com" });
  await expect(
    mailSnapshot(sourceMail, reply, { messageId: "m1", replyAll: true }),
  ).rejects.toThrow("to and cc");
  await expect(
    mailSnapshot(sourceMail, reply, {
      messageId: "m1",
      replyAll: true,
      to: ["guest@example.com"],
      cc: [],
    }),
  ).rejects.toThrow("to and cc");
  await expect(mailSnapshot(sourceMail, reply, { messageId: "m2" })).rejects.toThrow(
    "requested message",
  );
  await expect(
    mailSnapshot(sourceMail, reply, { messageId: "m1", includeSignature: true }),
  ).rejects.toThrow("create a draft");
});

it("shows an available size for saved files and marks unseen contents without showing encoded data", async () => {
  const letter = await mailSnapshot(
    source({
      ...draft,
      attachments: [
        { filename: "brief.doc", size: 14_500, id: "d2" },
        { filename: "small.txt", content: "YQ" },
      ],
    }),
    gmail,
    args,
  );
  const card = askLines(askView("work__send_message", args, letter));
  expect(card).toContain("brief.doc · 14500 bytes · contents not shown");
  expect(card).toContain("small.txt · 1 byte · contents not shown");
  expect(card).not.toContain("YQ");
});
