import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildAlertBlocks,
  buildApprovalBlocks,
  buildApprovalResolvedBlocks,
  chunkSlackText,
  parseSlackCommand,
  parseSlackEventPayload,
  parseSlackAnswer,
  parseSlackInteractionPayload,
  signSlackRequest,
  slackPostMessage,
  stripBotMention,
  verifySlackSignature,
} from "../src/slack";
import type { SlackBlock } from "../src/slack";
import { askView } from "../src/ask-view.ts";
import { isJsonObject } from "../src/parse";

const OWNER_SLACK_ID = "U0OWNER01";

function sectionText(block: SlackBlock | undefined): string {
  const text = block?.["text"];
  return isJsonObject(text) && typeof text["text"] === "string" ? text["text"] : "";
}

describe("slack helpers", () => {
  it("never sends private alerts to a channel or an existing conversation ID", async () => {
    const post = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", post);
    try {
      for (const user of ["C123", "G123", "D123", "U1,other", "#chat", ""]) {
        const reply = await slackPostMessage({ botToken: "test", user, text: "fixture" });
        expect(reply.ok).toBe(false);
      }
      expect(post).not.toHaveBeenCalled();
      for (const user of [OWNER_SLACK_ID, "W1234"]) {
        const reply = await slackPostMessage({ botToken: "test", user, text: "fixture" });
        expect(reply.ok).toBe(true);
        expect(post).toHaveBeenLastCalledWith(
          "https://slack.com/api/chat.postMessage",
          expect.objectContaining({ body: JSON.stringify({ channel: user, text: "fixture" }) }),
        );
      }
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends an agent's own Markdown, named after the agent", () => {
    const blocks = buildAlertBlocks({ agentName: "kb-view-keeper", text: "**Down** since 18:00" });
    expect(blocks[0]).toEqual({ type: "markdown", text: "**Down** since 18:00" });
    expect(JSON.stringify(blocks[1])).toContain("kb-view-keeper");
  });

  it("puts an agent's options under its message, and reads which one was pressed", () => {
    const at = 1;
    const options = [{ label: "Yes/now" }, { label: "No" }];
    const open = [
      { id: "q1", question: "Release it?", options, pick: "No", at },
      { id: "q2", question: "Which name?", options: [], at },
    ];
    const blocks = buildAlertBlocks({ agentName: "A", text: "T", asks: { agentId: "a1", open } });
    expect(blocks.map(({ type }) => type)).toEqual(["markdown", "actions", "context"]);
    const buttons = blocks[1]?.["elements"];
    const [yes, no] = Array.isArray(buttons) ? buttons : [];
    expect(no).toMatchObject({ style: "primary", text: { text: "1. No" } });
    const payload = JSON.stringify({
      type: "block_actions",
      user: { id: "U1" },
      actions: [yes],
      response_url: "https://hooks.slack.com/actions/T1/1",
    });
    const body = `payload=${encodeURIComponent(payload)}`;
    expect(parseSlackAnswer(body)).toEqual({
      userId: "U1",
      agentId: "a1",
      answer: { id: "q1", text: "Yes/now" },
      responseUrl: "https://hooks.slack.com/actions/T1/1",
    });
    expect(parseSlackInteractionPayload(body)).toBeUndefined();
    expect(parseSlackAnswer("payload=nothing")).toBeUndefined();
  });

  it("lets several options be ticked and sent together, starting with those the agent recommends", () => {
    const options = ["Cache", "Retries", "Logs"].map((label) => ({ label }));
    const open = [
      { id: "q1", question: "Build?", options, multiple: true as const, picks: ["Cache"], at: 1 },
    ];
    const blocks = buildAlertBlocks({ agentName: "A", text: "T", asks: { agentId: "a1", open } });
    const elements = blocks[1]?.["elements"];
    const [boxes, send] = Array.isArray(elements) ? elements.filter(isJsonObject) : [];
    expect(boxes).toMatchObject({ type: "checkboxes", initial_options: [{ value: "Cache" }] });
    const pressed = (action: unknown, ticked: ReadonlyArray<string>) =>
      parseSlackAnswer(
        `payload=${encodeURIComponent(
          JSON.stringify({
            type: "block_actions",
            user: { id: "U1" },
            actions: [action],
            state: {
              values: {
                [String(blocks[1]?.["block_id"])]: {
                  [String(boxes?.["action_id"])]: {
                    type: "checkboxes",
                    selected_options: ticked.map((value) => ({ value })),
                  },
                },
              },
            },
          }),
        )}`,
      );
    expect(pressed(send, ["Cache", "Logs"])?.answer).toEqual({ id: "q1", text: "Cache; Logs" });
    expect(pressed(send, [])).toBeUndefined();
    expect(pressed(boxes, ["Cache"])).toBeUndefined();
  });

  it("shows a name as it is, not as a link or a mention", () => {
    const input = {
      agentName: "<!channel> & <https://evil.example|you>",
      agentId: "a1",
      taskId: "1",
      view: askView("send", { to: "<@U1>" }),
      key: "0123456789",
    };
    const shown = JSON.stringify([
      buildApprovalBlocks(input),
      buildApprovalResolvedBlocks({ ...input, allow: true, actor: "U1" })[0],
    ]);
    expect(shown).toContain("&lt;!channel&gt; &amp;");
    expect(shown).not.toMatch(/<[!@h]/);
  });

  it("says why the agent makes the call above what the call would do", () => {
    const card = {
      agentName: "Letters",
      agentId: "a1",
      taskId: "5",
      key: "abcd",
      view: askView("send", { to: "ada", reason: "To book\nthe <terrace>." }),
    };
    const shown = sectionText(buildApprovalBlocks(card)[0]);
    expect(shown).toContain("from Letters\nTo book the &lt;terrace&gt;.\n```\nTo: ada\n```");
    const long = { ...card, view: askView("send", { to: "ada", reason: "why ".repeat(900) }) };
    const cut = sectionText(buildApprovalBlocks(long)[0]);
    expect(cut.length).toBeLessThan(900);
    expect(cut).toContain("…\n```\nTo: ada");
  });

  it("credits the shared request on a pending or settled card without letting names format Slack", () => {
    const card = {
      agentName: "Calendar",
      agentId: "a1",
      taskId: "5",
      key: "abcd",
      view: askView("send", { to: "ada" }),
    };
    const alex = { name: "Alex <@U1> |\n```", url: "https://example.org/a/a1#m3" };
    const writers = [{ name: "you" }, alex];
    expect(sectionText(buildApprovalBlocks(card)[0])).not.toContain("Asked by");
    for (const first of [
      buildApprovalBlocks({ ...card, writers })[0],
      buildApprovalResolvedBlocks({ ...card, writers, allow: false })[0],
    ]) {
      const shown = sectionText(first);
      expect(shown).toContain("Asked by you and <https://example.org/a/a1#m3|Alex &lt;@U1&gt;");
      expect(shown).not.toContain("<@U1>");
      expect(shown.split("```")).toHaveLength(3);
    }
    const many = sectionText(
      buildApprovalBlocks({ ...card, writers: Array.from({ length: 200 }, () => alex) })[0],
    );
    expect(many.length).toBeLessThanOrEqual(3000);
    expect(many).toContain("Asked by 200 people");
  });

  it("keeps an approval within Slack's limit, however much escaping adds", () => {
    const html = { html: "<p>&nbsp;</p>".repeat(1000) };
    const input = {
      agentName: "<b>".repeat(200),
      agentId: "a1",
      taskId: "t1",
      key: "0123456789",
    };
    const calls: Array<JsonObject> = [
      html,
      { a: "x".repeat(9000) },
      { a: "```\nApproved" },
      { to: "ada" },
    ];
    for (const args of calls) {
      const view = askView("send", args);
      const blocks = [
        buildApprovalBlocks({ ...input, view })[0],
        buildApprovalResolvedBlocks({ ...input, view, allow: true, actor: "U1" })[0],
      ];
      for (const block of blocks) {
        const text = sectionText(block);
        expect(text.length).toBeLessThanOrEqual(3000);
        const [, , after] = text.split("```");
        expect(text.split("```")).toHaveLength(3);
        expect(after).toMatch(JSON.stringify(args).length > 3000 ? /^\n\*Cut short here/ : /^$/);
        expect(text.replaceAll(/&(?:amp|lt|gt);/g, "")).not.toMatch(/[&<>]/);
      }
    }
  });

  it("signs and verifies Slack requests with replay protection", async () => {
    const secret = "test-signing-secret";
    const body = JSON.stringify({ type: "url_verification", challenge: "abc123" });
    const now = 1_765_313_000;
    const ts = String(now);
    const sig = await signSlackRequest(secret, ts, body);

    expect(
      await verifySlackSignature({
        signingSecret: secret,
        timestamp: ts,
        signature: sig,
        rawBody: body,
        nowSeconds: now,
      }),
    ).toBe(true);

    expect(
      await verifySlackSignature({
        signingSecret: secret,
        timestamp: ts,
        signature: `${sig.slice(0, -1)}0`,
        rawBody: body,
        nowSeconds: now,
      }),
    ).toBe(false);

    expect(
      await verifySlackSignature({
        signingSecret: secret,
        timestamp: String(now - 301),
        signature: await signSlackRequest(secret, String(now - 301), body),
        rawBody: body,
        nowSeconds: now,
      }),
    ).toBe(false);
  });

  it("parses url_verification, DMs, mentions, and ignores bots", () => {
    expect(parseSlackEventPayload({ type: "url_verification", challenge: "xyz" })).toEqual({
      kind: "challenge",
      challenge: "xyz",
    });

    expect(
      parseSlackEventPayload({
        type: "event_callback",
        event_id: "Ev123",
        event: {
          type: "app_mention",
          channel: "C123",
          ts: "1700.001",
          user: OWNER_SLACK_ID,
          text: "<@U999BOT>   Check Linear issues",
        },
      }),
    ).toEqual({
      kind: "message",
      isDm: false,
      hasFiles: false,
      eventId: "Ev123",
      channel: "C123",
      threadTs: "1700.001",
      messageTs: "1700.001",
      user: OWNER_SLACK_ID,
      text: "Check Linear issues",
    });

    expect(
      parseSlackEventPayload({
        type: "event_callback",
        event: {
          type: "message",
          channel_type: "im",
          channel: "D123",
          ts: "1700.002",
          thread_ts: "1700.001",
          user: OWNER_SLACK_ID,
          text: "Follow up",
        },
      }),
    ).toMatchObject({ kind: "message", threadTs: "1700.001", messageTs: "1700.002" });

    expect(
      parseSlackEventPayload({
        type: "event_callback",
        event: {
          type: "message",
          channel_type: "im",
          bot_id: "B123",
          channel: "D123",
          ts: "1700.003",
          text: "bot echo",
        },
      }),
    ).toEqual({ kind: "ignore" });

    expect(
      parseSlackEventPayload({
        type: "event_callback",
        event: {
          type: "message",
          channel_type: "im",
          subtype: "file_share",
          channel: "D",
          ts: "1",
          user: OWNER_SLACK_ID,
        },
      }),
    ).toMatchObject({ kind: "message", hasFiles: true, isDm: true });
    expect(stripBotMention("<@U0123ABC> hello")).toBe("hello");
  });

  it("parses Slack slash-like commands and steer/queue prefixes", () => {
    expect(parseSlackCommand("!typo")).toEqual({ kind: "unknown" });
    expect(parseSlackCommand("!ls")).toEqual({ kind: "fleet" });
    expect(parseSlackCommand("!fleet")).toEqual({ kind: "fleet" });
    expect(parseSlackCommand("!approvals")).toEqual({ kind: "approvals" });
    expect(parseSlackCommand("!status")).toEqual({ kind: "status" });
    expect(parseSlackCommand("!stop")).toEqual({ kind: "stop", tree: false });
    expect(parseSlackCommand("!stop --tree")).toEqual({ kind: "stop", tree: true });
    expect(parseSlackCommand("!steer stop after step 1")).toEqual({
      kind: "message",
      text: "stop after step 1",
      steer: true,
    });
    expect(parseSlackCommand("steer: change plan")).toEqual({
      kind: "message",
      text: "change plan",
      steer: true,
    });
    expect(parseSlackCommand("!queue after this")).toEqual({
      kind: "message",
      text: "after this",
      steer: false,
    });
    expect(parseSlackCommand("queue: run tests next")).toEqual({
      kind: "message",
      text: "run tests next",
      steer: false,
    });
    expect(parseSlackCommand("Draft the reply")).toEqual({
      kind: "message",
      text: "Draft the reply",
      steer: true,
    });
  });

  it("parses approval button interactions and builds Block Kit cards", () => {
    const payload = JSON.stringify({
      type: "block_actions",
      user: { id: OWNER_SLACK_ID },
      response_url: "https://hooks.slack.com/actions/T1/123",
      channel: { id: "D123" },
      message: { ts: "1700.1" },
      actions: [{ action_id: "approval_allow", value: "deadbeef1234" }],
    });
    const parsed = parseSlackInteractionPayload(`payload=${encodeURIComponent(payload)}`);
    expect(parsed).toEqual({
      userId: OWNER_SLACK_ID,
      action: "allow",
      key: "deadbeef1234",
      responseUrl: "https://hooks.slack.com/actions/T1/123",
      channel: "D123",
      messageTs: "1700.1",
    });

    const blocks = buildApprovalBlocks({
      url: "https://example.org/a/agent-1",
      agentName: "inbox-helper",
      agentId: "agent-1",
      taskId: "12",
      view: askView("superhuman__send_draft", { draft_id: "d1" }),
      key: "deadbeef12345678",
    });
    expect(JSON.stringify(blocks[1])).toContain("<https://example.org/a/agent-1|Open it>");
    expect(blocks).toHaveLength(3);
    expect(blocks[2]?.["type"]).toBe("actions");

    const resolved = buildApprovalResolvedBlocks({
      agentName: "inbox-helper",
      view: askView("superhuman__send_draft", { draft_id: "d1" }),
      allow: true,
      actor: OWNER_SLACK_ID,
    });
    expect(resolved).toHaveLength(2);
    expect(resolved[1]?.["type"]).toBe("context");
  });

  it("chunks long Slack replies cleanly on newline boundaries", () => {
    const longText = `${"a".repeat(2500)}\n${"b".repeat(2500)}`;
    const chunks = chunkSlackText(longText, 3000);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe("a".repeat(2500));
    expect(chunks[1]).toBe("b".repeat(2500));
  });
});
