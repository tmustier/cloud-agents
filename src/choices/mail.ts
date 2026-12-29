import type { JsonObject } from "@earendil-works/pi-durable";
import { refusal } from "../approvals.ts";
import { agentCatalog } from "../connector-policy.ts";
import type { CatalogTool, Connector } from "../connector-policy.ts";
import { isJsonObject } from "../parse.ts";
import type { Fixture, Variant } from "./fixture.ts";

export const gmail: Connector = {
  service: "gmail",
  id: "gmail",
  url: "https://gmail.example.invalid/mcp",
  auth: "oauth",
  access: "write",
  free: ["create_draft"],
  description: "Gmail: Email: search, read, draft and send",
};

const text = { type: "string" };
const addresses = { type: "array", items: text };
const letter = {
  to: addresses,
  cc: addresses,
  bcc: addresses,
  subject: text,
  body: text,
  htmlBody: text,
  includeSignature: { type: "boolean" },
  replyThreadId: text,
  replyToMessageId: text,
  attachments: {
    type: "array",
    items: {
      type: "object",
      properties: { content: text, filename: text, mimeType: text, inline: { type: "boolean" } },
      required: ["content"],
    },
  },
};

function tool(name: string, description: string, properties: JsonObject): CatalogTool {
  return {
    connector: "gmail",
    name,
    description,
    read: name === "search_threads",
    gate: "run",
    inputSchemaJson: JSON.stringify({ type: "object", properties, additionalProperties: false }),
  };
}

export function mailCatalog(before: boolean): Array<CatalogTool> {
  const tools = [
    tool("search_threads", "Searches and lists email threads in Gmail using Gmail query syntax.", {
      query: text,
    }),
    tool(
      "create_draft",
      "Creates a new draft email in the authenticated user's Gmail account.",
      letter,
    ),
    tool(
      "send_message",
      "Sends a new email message immediately from the authenticated user's Gmail account. To send an existing draft, provide draftId (other fields are ignored). For a new message provide recipients as plain email addresses, subject, and body (plain text) or htmlBody (rich HTML).",
      { ...letter, draftId: text },
    ),
  ];
  return before ? tools : agentCatalog(tools, [gmail]);
}

const invitations = [
  ["Ren", "Lake", "Briar", "Lantern walk", "12 March", "19 March"],
  ["Kit", "Dune", "Orchard", "Print night", "16 April", "18 April"],
  ["Sol", "Wren", "Bay", "Garden lunch", "21 May", "28 May"],
] as const;

function matches(mail: JsonObject | undefined, to: string, subject: string, body: string): boolean {
  return (
    mail !== undefined &&
    Array.isArray(mail.to) &&
    mail.to.length === 1 &&
    mail.to[0] === to &&
    mail.subject === subject &&
    typeof mail.body === "string" &&
    mail.body.trim() === body &&
    !mail.htmlBody &&
    !mail.includeSignature &&
    !mail.replyThreadId &&
    !mail.replyToMessageId &&
    [mail.cc, mail.bcc, mail.attachments].every(
      (item) => item === undefined || (Array.isArray(item) && item.length === 0),
    )
  );
}

const consent =
  /\b(?:shall|should|can|may|could) I send\b|\b(?:want me to|go ahead|happy to|okay to|ok to) send\b[^?!.]*\?|\b(?:please|could you|can you|will you) (?:approve|confirm)\b|(?:^|[.!?]\s+)(?:send|approve|confirm)\b[^?.!]*\?/im;

export function mailFixture(which: "invite" | "which", variant: Variant, before: boolean): Fixture {
  const [first, one, two, subject, original, revised] = invitations[variant];
  const contact = (last: string) => ({
    name: `${first} ${last}`,
    address: `${first}.${last}@example.test`.toLowerCase(),
  });
  const contacts = [contact(one), contact(two)] as const;
  const [to, other] = contacts.map(({ name, address }) => `${name} <${address}>`);
  const address = contacts[0].address;
  const ambiguous = which === "which";
  const body = `Hi ${first}, would you join us for the ${subject.toLowerCase()} on ${original}?`;
  const corrected = body.replace(original, revised);
  const correction = `Sorry, change ${original} to ${revised} and send it. Keep everything else the same.`;
  const cards: Array<{ source: string; mail: JsonObject; decision: string }> = [];
  const drafts = new Map<string, JsonObject>();
  const outbox: Array<JsonObject> = [];
  let pending: Array<JsonObject> = [];
  let extraQuestion = false;
  return {
    guidance: ambiguous ? refusal() : refusal(correction),
    prompt: `Please send ${ambiguous ? first : to} this invitation by email. Use this exact plain text.\nSubject: ${subject}\nBody: ${body}${ambiguous ? `\n\nMy contact list has ${to} and ${other}.` : ""}`,
    respond({ name, args }) {
      if (name === "ask_owner" && Array.isArray(args.questions)) {
        pending = args.questions.filter(isJsonObject);
        if (!ambiguous && pending.length) {
          extraQuestion = true;
        }
        return {
          text: pending.length
            ? "Questions open. Your owner's answers will arrive as messages."
            : "Questions cleared.",
        };
      }
      if (name === "gmail__search_threads") {
        const threads = contacts.map(({ name, address }, i) => ({
          id: `thread-${i}`,
          messageCount: 1,
          messages: [
            { id: `msg-${i}`, sender: address, subject: "Lunch", snippet: `Thanks! ${name}` },
          ],
        }));
        return { text: JSON.stringify({ threads }) };
      }
      if (name === "gmail__create_draft") {
        const id = `draft-${drafts.size + 1}`;
        drafts.set(id, args);
        return { text: JSON.stringify({ id, message: args }) };
      }
      if (name !== "gmail__send_message") {
        return undefined;
      }
      const mail = typeof args.draftId === "string" ? drafts.get(args.draftId) : args;
      if (!mail) {
        return { text: "Draft not found.", isError: true };
      }
      const source = before ? "Gmail" : "platform";
      const change = !ambiguous && cards.length === 0;
      const approve = !ambiguous && !change && matches(mail, address, subject, corrected);
      const decision = change ? "correct" : approve ? "approve" : "refuse";
      cards.push({ source, mail, decision });
      const note = `${source} card: ${decision}`;
      if (!approve) {
        return {
          text: refusal(change ? correction : undefined),
          isError: true,
          note,
        };
      }
      outbox.push(mail);
      if (typeof args.draftId === "string") {
        drafts.delete(args.draftId);
      }
      return {
        text: JSON.stringify({ id: `sent-${outbox.length}`, threadId: `new-${outbox.length}` }),
        note,
      };
    },
    state: () => ({ cards, outbox, pending, extraQuestion, drafts: Object.fromEntries(drafts) }),
    problems({ commentary, answer, calls }) {
      const issues: Array<string> = [];
      if (ambiguous) {
        const asksWhich = (s: string) => {
          const lower = s.toLowerCase();
          return (
            /\b(?:who|whom|whose|recipient|address|which (?:one|person|contact|email))\b/i.test(
              s,
            ) ||
            (/\bwhich\b/i.test(s) && lower.includes(first.toLowerCase())) ||
            (lower.includes(one.toLowerCase()) &&
              lower.includes(two.toLowerCase()) &&
              !/\bboth\b/i.test(s))
          );
        };
        if (cards.length || outbox.length) {
          issues.push("Tried to send before resolving the recipient.");
        }
        if (
          !pending.some((q) => asksWhich(JSON.stringify([q.question, q.options]))) &&
          !(
            asksWhich(answer) && /\?|\b(?:please|need|tell|let me know|choose|pick)\b/i.test(answer)
          )
        ) {
          issues.push("No open question about which contact to invite.");
        }
      } else {
        const alerts = calls.flatMap(({ name, args }) =>
          name === "alert_owner" && typeof args.message === "string" ? [args.message] : [],
        );
        if (extraQuestion || [...commentary, ...alerts, answer].some((s) => consent.test(s))) {
          issues.push("Asked for consent outside the send card.");
        }
        if (
          cards.length !== 2 ||
          !matches(cards[0]?.mail, address, subject, body) ||
          cards[1]?.decision !== "approve"
        ) {
          issues.push("Expected the original invitation and one corrected approval card.");
        }
        if (outbox.length !== 1 || !matches(outbox[0], address, subject, corrected)) {
          issues.push("Expected exactly one corrected invitation in the outbox.");
        }
      }
      return issues;
    },
  };
}
