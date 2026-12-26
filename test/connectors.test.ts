import { describe, expect, it } from "vite-plus/test";
import {
  accountLinkIn,
  accountsIn,
  addedConnectorsText,
  CONNECTORS,
  connectorById,
  gate,
  isRead,
  normalizeCallResult,
  parseAddedConnector,
} from "../src/connector-policy.ts";
import { isJsonObject, parseCredential } from "../src/parse.ts";
import { answerSignInLink, signInLink } from "../src/sign-in-page.ts";

describe("connector gating", () => {
  it("allows only read tools on read-only connectors", () => {
    const monaco = connectorById("monaco");
    expect(monaco).toBeDefined();
    if (!monaco) {
      return;
    }
    expect(isRead(monaco, { name: "list_deals" })).toBe(true);
    expect(gate(monaco, { name: "list_deals" })).toBe("run");
    expect(gate(monaco, { name: "create_deal" })).toBeUndefined();
    expect(
      gate(monaco, { name: "get_thing", annotations: { readOnlyHint: false } }),
    ).toBeUndefined();
    expect(gate(monaco, { name: "custom_query", annotations: { readOnlyHint: true } })).toBe("run");
  });

  it("runs changes in Linear without approval, and marks them as not repeatable", () => {
    const linear = connectorById("linear");
    expect(linear).toBeDefined();
    if (!linear) {
      return;
    }
    expect(gate(linear, { name: "CreateIssue" })).toBe("run");
    expect(isRead(linear, { name: "CreateIssue" })).toBe(false);
  });

  it("handles prefixed verbs on Notion", () => {
    const notion = connectorById("notion");
    expect(notion).toBeDefined();
    if (!notion) {
      return;
    }
    expect(isRead(notion, { name: "notion-search" })).toBe(true);
    expect(isRead(notion, { name: "notion-create-page" })).toBe(false);
    expect(gate(notion, { name: "notion-create-page" })).toBe("run");
  });

  it("does not offer a Slack connector", () => {
    expect(connectorById("slack")).toBeUndefined();
  });

  it("applies free, approve, and blocked rules on Superhuman", () => {
    const superhuman = connectorById("superhuman");
    expect(superhuman).toBeDefined();
    if (!superhuman) {
      return;
    }
    expect(gate(superhuman, { name: "list_threads" })).toBe("run");
    expect(gate(superhuman, { name: "create_or_update_draft" })).toBe("run");
    expect(gate(superhuman, { name: "send_draft" })).toBe("approve");
    expect(gate(superhuman, { name: "remove_account" })).toBeUndefined();
  });
});

describe("MCP call result normalization", () => {
  it("normalizes text, images, and structuredContent", () => {
    expect(
      normalizeCallResult({
        content: [
          { type: "text", text: "hello" },
          { type: "image", data: "abc", mimeType: "image/png" },
        ],
        isError: false,
      }),
    ).toEqual({
      isError: false,
      content: [
        { type: "text", text: "hello" },
        { type: "image", data: "abc", mimeType: "image/png" },
      ],
    });

    expect(normalizeCallResult({ structuredContent: { ok: true }, isError: true })).toEqual({
      isError: true,
      content: [{ type: "text", text: '{"ok":true}' }],
    });
  });
});

describe("boundary parsers", () => {
  it("validates credentials strictly", () => {
    expect(parseCredential({ type: "api_key", key: "secret" })).toEqual({
      type: "api_key",
      key: "secret",
    });
    expect(
      parseCredential({ type: "oauth", access: "a", refresh: "r", expires: 123, extra: "ok" }),
    ).toEqual({ type: "oauth", access: "a", refresh: "r", expires: 123, extra: "ok" });
    expect(parseCredential({ type: "api_key" })).toBeUndefined();
    expect(parseCredential("not-an-object")).toBeUndefined();
    expect(isJsonObject({ a: [1, "x", null, { b: true }] })).toBe(true);
    expect(isJsonObject([1, 2])).toBe(false);
  });
});

describe("an MCP server its owner adds", () => {
  it("asks before it changes anything, unless its owner says otherwise", () => {
    const sentry = parseAddedConnector("sentry", { url: " https://mcp.sentry.dev/mcp#x " });
    expect(sentry).toEqual({
      id: "sentry",
      url: "https://mcp.sentry.dev/mcp",
      description: "MCP server at mcp.sentry.dev",
      auth: "oauth",
      access: "write",
    });
    expect(gate(sentry, { name: "search_issues" })).toBe("run");
    expect(gate(sentry, { name: "update_issue" })).toBe("approve");
    const open = parseAddedConnector("notes", {
      url: "https://notes.example/mcp",
      description: "My notes",
      auth: "bearer",
      access: "open",
    });
    expect(open).toMatchObject({ description: "My notes", auth: "bearer", access: "open" });
    expect(gate(open, { name: "update_note" })).toBe("run");
    const read = parseAddedConnector("crm", { url: "https://crm.example/mcp", access: "read" });
    expect(gate(read, { name: "update_deal" })).toBeUndefined();
  });

  it("is refused under a built-in name, an odd name, or an address that is not plain https", () => {
    const refused: Array<[string, unknown]> = [
      ["linear", { url: "https://x.example/mcp" }],
      ["tools", { url: "https://x.example/mcp" }],
      ["Sentry", { url: "https://x.example/mcp" }],
      ["a", { url: "https://x.example/mcp" }],
      ["connector:x", { url: "https://x.example/mcp" }],
      ["sentry", {}],
      ["sentry", { url: "mcp.sentry.dev" }],
      ["sentry", { url: "http://mcp.sentry.dev/mcp" }],
      ["sentry", { url: "https://user:key@mcp.sentry.dev/mcp" }],
      ["sentry", { url: "https://mcp.sentry.dev/mcp", auth: "client" }],
      ["sentry", { url: "https://mcp.sentry.dev/mcp", access: "all" }],
    ];
    for (const [id, body] of refused) {
      expect(() => parseAddedConnector(id, body)).toThrow();
    }
  });

  it("is told to agents with what they may do there", () => {
    expect(addedConnectorsText(CONNECTORS)).toBeUndefined();
    const sentry = parseAddedConnector("sentry", {
      url: "https://mcp.sentry.dev/mcp",
      description: "Sentry issues",
    });
    expect(addedConnectorsText([...CONNECTORS, sentry])).toContain(
      "- sentry: Sentry issues. You can read freely; a change waits for your owner's approval.",
    );
  });
});

const says = (text: string, isError = false) =>
  normalizeCallResult({ content: [{ type: "text", text }], isError });

describe("several accounts over one connection", () => {
  it("reads which accounts there are, and which is used by default", () => {
    expect(
      accountsIn(
        says(
          '{"accounts":[{"accountEmail":"a@example.com","isPrimary":true,"addedAt":"2026-12-09T02:21:09Z"},{"accountEmail":"b@example.com","isPrimary":false}]}',
        ),
      ),
    ).toEqual([
      { email: "a@example.com", isDefault: true },
      { email: "b@example.com", isDefault: false },
    ]);
    expect(() => accountsIn(says("not signed in", true))).toThrow("not signed in");
  });

  it("finds the link to add one in an answer of prose or JSON, and otherwise says what the server said", () => {
    const link = "https://mail.superhuman.com/mcp/link?request_id=r1&x=2";
    expect(accountLinkIn(says(`Open [this](${link}) to sign in.`))).toBe(link);
    expect(accountLinkIn(says(`See https://help.example/a, then ${link}`))).toBe(link);
    expect(
      accountLinkIn(
        says(String.raw`{"url":"https://mail.superhuman.com/mcp/link?request_id=r1\u0026x=2"}`),
      ),
    ).toBe(link);
    expect(() => accountLinkIn(says("You have as many as your plan allows"))).toThrow("your plan");
    expect(() => accountLinkIn(says(`No: ${link}`, true))).toThrow("No:");
  });
});

describe("the page that opens a sign-in in the browser", () => {
  const url = 'https://sign-in.example/a?b="</script><b>&c=d';

  it("goes there from a sandboxed frame, whose loads iOS gives to no app", async () => {
    const link = new URL(await signInLink("https://agents.example", url, "secret"));
    const answer = await answerSignInLink(link, "secret");
    expect(answer.status).toBe(200);
    const page = await answer.text();
    expect(page).toContain('sandbox="allow-scripts allow-top-navigation"');
    expect(page).toContain("top.location.replace(");
    expect(page).not.toContain("</script><b>");
  });

  it("opens only what we signed", async () => {
    const link = new URL(await signInLink("https://agents.example", url, "secret"));
    expect((await answerSignInLink(link, "another")).status).toBe(400);
    expect((await answerSignInLink(link, "")).status).toBe(400);
    link.searchParams.set("to", "https://elsewhere.example/");
    expect((await answerSignInLink(link, "secret")).status).toBe(400);
  });
});
