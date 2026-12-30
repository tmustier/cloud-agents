import { expect, it } from "vite-plus/test";
import { askLines } from "../src/ask-view.ts";
import { isJsonObject } from "../src/parse.ts";
import {
  buildAlertBlocks,
  buildApprovalBlocks,
  buildApprovalResolvedBlocks,
  chunkSlackText,
  parseSlackAnswer,
  parseSlackInteractionPayload,
  slackEscape,
} from "../src/slack.ts";
import type { SlackBlock } from "../src/slack.ts";
import { fc } from "./property.ts";

const token = fc.constantFrom(
  "&",
  "&lt;",
  "<@U2>",
  "<!here>",
  "<https://example.org|url>",
  "````",
  "\n\n",
  "a\u0301",
  "🪴",
  "👩🏾‍🚀",
  "العربية",
);
const name = fc.oneof(fc.string({ unit: "grapheme" }), token, fc.constant("x".repeat(199) + "🪴"));
const encoded = /&(?:amp|lt|gt);/g;

it("Slack replies keep every code point and escape, with a message break standing for at most one newline", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 5, max: 60 }),
      fc.array(token, { minLength: 1, maxLength: 25 }),
      (limit, parts) => {
        const text = "A" + parts.join("") + "B";
        const escaped = slackEscape(text);
        const chunks = chunkSlackText(escaped, limit);
        let at = 0;
        for (const chunk of chunks) {
          expect(chunk.length).toBeGreaterThan(0);
          expect(chunk.length).toBeLessThanOrEqual(limit);
          expect(chunk.isWellFormed()).toBe(true);
          expect(chunk.replaceAll(encoded, "")).not.toMatch(/[&<>]/);
          if (escaped[at] === "\n") {
            at++;
          }
          expect(escaped.startsWith(chunk, at)).toBe(true);
          at += chunk.length;
        }
        expect(at).toBe(escaped.length);
      },
    ),
  );
});

function section(block: SlackBlock | undefined) {
  const value = block?.["text"];
  if (!isJsonObject(value) || typeof value["text"] !== "string") {
    throw new Error("Missing section");
  }
  return value["text"];
}

it("a pending and resolved card quote the same arguments within Slack's limit, and signal every cut", async () => {
  await fc.assert(
    fc.property(
      name,
      name,
      token,
      fc.integer({ min: 1, max: 3000 }),
      (agentName, title, tokenText, count) => {
        const view = {
          title,
          fields: [{ name: "To", value: "ada@example.org" }],
          body: tokenText.repeat(count),
        };
        const card = { agentId: "reader", key: "0123456789", taskId: "12", view, agentName };
        const shown = section(buildApprovalBlocks(card)[0]);
        expect(section(buildApprovalResolvedBlocks({ ...card, allow: true })[0])).toBe(shown);
        expect(shown.length).toBeLessThanOrEqual(3000);
        expect(shown.isWellFormed()).toBe(true);
        expect(shown.replaceAll(encoded, "")).not.toMatch(/[&<>]/);
        const [heading = "", body = "", after, ...extra] = shown.split("```");
        expect(extra).toHaveLength(0);
        const lines = heading.split("\n");
        expect(lines).toHaveLength(3);
        if (agentName.length > 200) {
          expect(lines[1]).toMatch(/…$/);
        }
        if (title.length > 200) {
          expect(lines[0]).toMatch(/…\*$/);
        }
        expect(body.startsWith("\n") && body.endsWith("\n")).toBe(true);
        const full = slackEscape(askLines(view).replaceAll("```", "'''"));
        const args = body.slice(1, -1);
        expect(full.startsWith(args)).toBe(true);
        if (args === full) {
          expect(after).toBe("");
        } else {
          expect(after).toContain("Cut short");
          expect(heading.length + full.length + 8).toBeGreaterThan(3000);
        }
      },
    ),
  );
});

function presses(blocks: Array<SlackBlock>) {
  return blocks
    .flatMap(({ elements, type }) =>
      type === "actions" && Array.isArray(elements) ? elements : [],
    )
    .map((button) =>
      new URLSearchParams({
        payload: JSON.stringify({ type: "block_actions", user: { id: "U1" }, actions: [button] }),
      }).toString(),
    );
}

it("a button press returns its own question and full label, or its own approval, never both", async () => {
  await fc.assert(
    fc.property(
      fc.uuid(),
      fc.uuid(),
      fc.array(fc.tuple(fc.uuid(), token, fc.string({ unit: "grapheme", maxLength: 5 })), {
        minLength: 1,
        maxLength: 4,
      }),
      (agentId, key, labels) => {
        const open = labels.map(([id, a, b]) => ({
          id,
          question: "Where?",
          options: [{ label: `${a}/${b}` }, { label: "Elsewhere" }],
          at: 1,
        }));
        const agentName = "reader";
        const questions = presses(
          buildAlertBlocks({ agentName, text: "Choose", asks: { agentId, open } }),
        );
        expect(questions.map(parseSlackAnswer)).toEqual(
          open.flatMap(({ id, options }) =>
            options.map(({ label }) => ({ userId: "U1", agentId, answer: { id, text: label } })),
          ),
        );
        expect(questions.every((body) => parseSlackInteractionPayload(body) === undefined)).toBe(
          true,
        );
        const taskId = "42";
        const approvals = presses(
          buildApprovalBlocks({
            agentId,
            key,
            taskId,
            agentName,
            view: { title: "Send?", fields: [] },
          }),
        );
        expect(approvals.map(parseSlackInteractionPayload)).toEqual(
          ["allow", "refuse"].map((action) => ({
            action,
            key,
            userId: "U1",
            of: { agentId, taskId },
          })),
        );
        expect(approvals.every((body) => parseSlackAnswer(body) === undefined)).toBe(true);
      },
    ),
  );
});
