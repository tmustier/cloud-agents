import { describe, expect, it } from "vite-plus/test";
import {
  addedConnectorsText,
  CONNECTORS,
  connectorById,
  gate,
  isRead,
  normalizeCallResult,
  parseAddedConnector,
} from "../src/connector-policy.ts";
import { isJsonObject, parseCredential } from "../src/parse.ts";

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
