import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { directory } from "../src/connector-directory.ts";
import {
  accountLinkIn,
  accountsIn,
  addedConnectorsText,
  agentCatalog,
  CONNECTORS,
  connectorById,
  connectionFailure,
  gate,
  isRead,
  normalizeCallResult,
  offeredTools,
  parseAddedConnector,
  readOwnApp,
  withAccess,
} from "../src/connector-policy.ts";
import { isJsonObject, parseCredential } from "../src/parse.ts";
import { webRequest } from "../src/web.ts";

describe("failed connections", () => {
  it("reports the next step without repeating a provider body, URL or key", () => {
    for (const [message, cause, recovery] of [
      ["HTTP 429", "too many", "retry"],
      ["Error POSTing to endpoint (HTTP 404)", "address", undefined],
      ["request timed out", "timed out", "retry"],
      ["HTTP 503", "unavailable", "retry"],
      ["invalid_grant", "Sign in again", "sign-in"],
      ["fetch failed", "reach", "retry"],
      ["invalid_client", "rejected the app", undefined],
      ["unknown", "Couldn’t connect", undefined],
    ] as const) {
      const problem = connectionFailure(`${message}: https://example.test/?token=PRIVATE`, "oauth");
      expect(problem.error).toContain(cause);
      expect(problem.recovery).toBe(recovery);
      expect(JSON.stringify(problem)).not.toMatch(/PRIVATE|example.test/);
    }
    expect(connectionFailure("401 Unauthorized", "bearer")).toEqual({
      error: expect.stringContaining("API key"),
    });
    expect(connectionFailure("HTTP 403", "oauth")).toEqual({
      error: expect.stringContaining("refused access"),
      recovery: "sign-in",
    });
    expect(connectionFailure(null, "oauth")).toEqual({ error: "Couldn’t connect" });
  });
});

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

  it.each([
    ["gmail", "send_message"],
    ["gmail", "forward"],
    ["gmail", "reply"],
    ["superhuman", "send_draft"],
    ["superhuman", "send_email"],
  ])(
    "asks before %s %s even when it is labelled as a read, and never with full access",
    (service, name) => {
      const connector = parseAddedConnector("work", { service, access: "open" });
      const tool = { name, annotations: { readOnlyHint: true } };
      expect(gate(connector, { name })).toBe("run");
      expect(isRead(connector, tool)).toBe(false);
      expect(gate(withAccess(connector, "read"), tool)).toBeUndefined();
      expect(gate(withAccess(connector, "write"), tool)).toBe("approve");
      const custom = parseAddedConnector("post", { url: connector.url, access: "write" });
      expect(gate(custom, tool)).toBe("approve");
    },
  );

  it("goes by the present access to an email connection when an older Control lists its tools", () => {
    const work = parseAddedConnector("post", { service: "gmail", access: "write" });
    const old = {
      connector: work.id,
      name: "reply",
      gate: "run" as const,
      read: true,
      description: "",
      inputSchemaJson: "{}",
    };
    expect(agentCatalog([old], [work])).toMatchObject([
      { gate: "approve", read: false, mail: "gmail" },
    ]);
    expect(agentCatalog([{ ...old, gate: "approve" }], [withAccess(work, "open")])).toEqual([
      { ...old, read: false, mail: "gmail" },
    ]);
    expect(agentCatalog([old], [withAccess(work, "read")])).toEqual([]);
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

describe("a service of the directory", () => {
  it("is one there is, under a name of its own", () => {
    const { services, closed } = directory();
    const names = services.map(({ name }) => name);
    expect(new Set(services.map(({ id }) => id)).size).toBe(services.length);
    expect(new Set([...names, ...closed.map(({ name }) => name)]).size).toBe(
      names.length + closed.length,
    );
    for (const { id } of services) {
      const added = connectorById(id) ?? parseAddedConnector(id, { service: id });
      expect(new URL(added.url).protocol).toBe("https:");
      const logo = `/connector-icons/${id}.png`;
      expect(existsSync(join(import.meta.dirname, "../web/public", logo))).toBe(true);
      expect(webRequest(new URL(logo, "https://agents.example"))).toEqual({ kind: "file" });
    }
    for (const { id } of CONNECTORS) {
      expect(services.map((one) => one.id)).toContain(id);
    }
  });

  it("asks before it changes anything, but lets Gmail write drafts", () => {
    const attio = parseAddedConnector("attio", { service: "attio" });
    expect(attio).toMatchObject({ auth: "oauth", access: "write", service: "attio" });
    expect(gate(attio, { name: "create_note" })).toBe("approve");
    const gmail = parseAddedConnector("gmail", { service: "gmail" });
    expect(gmail.auth).toBe("client");
    expect(gate(gmail, { name: "create_draft" })).toBe("run");
    expect(gate(gmail, { name: "send_message" })).toBe("approve");
  });

  it("can be had once for each account, which agents are told", () => {
    const work = parseAddedConnector("gmail-work", { service: "gmail", account: " Work " });
    expect(work).toMatchObject({ id: "gmail-work", account: "Work" });
    expect(addedConnectorsText([work])).toContain("Their account “Work”");
    const second = parseAddedConnector("linear-home", { service: "linear", account: "home" });
    expect(second).toMatchObject({ url: connectorById("linear")?.url, access: "open" });
    for (const body of [
      { service: "nowhere" },
      { service: "gmail", account: "a\nb" },
      { service: "gmail", access: "all" },
    ]) {
      expect(() => parseAddedConnector("other", body)).toThrow();
    }
  });

  it("keeps all but its access when that is changed, including built-in connectors", () => {
    const gmail = parseAddedConnector("gmail", { service: "gmail" });
    expect(withAccess(gmail, "read")).toEqual({ ...gmail, access: "read" });
    expect(() => withAccess(gmail, "all")).toThrow();

    const linear = parseLinear();
    const linearRead = withAccess(linear, "read");
    expect(linearRead).toEqual({ ...linear, access: "read" });
    expect(gate(linearRead, { name: "list_issues" })).toBe("run");
    expect(gate(linearRead, { name: "CreateIssue" })).toBeUndefined();
    expect(gate(withAccess(linear, "write"), { name: "CreateIssue" })).toBe("approve");

    const superhuman = connectorById("superhuman");
    expect(superhuman).toBeDefined();
    if (superhuman !== undefined) {
      const shRead = withAccess(superhuman, "read");
      expect(gate(shRead, { name: "list_threads" })).toBe("run");
      expect(gate(shRead, { name: "create_or_update_draft" })).toBeUndefined();
      expect(gate(shRead, { name: "send_draft" })).toBeUndefined();
      const shOpen = withAccess(superhuman, "open");
      expect(gate(shOpen, { name: "send_draft" })).toBe("run");
      expect(gate(shOpen, { name: "remove_account" })).toBeUndefined();
    }

    const monaco = connectorById("monaco");
    expect(monaco).toBeDefined();
    if (monaco !== undefined) {
      expect(gate(withAccess(monaco, "write"), { name: "list_deals" })).toBe("run");
      expect(gate(withAccess(monaco, "write"), { name: "create_deal" })).toBe("approve");
      expect(gate(withAccess(monaco, "open"), { name: "create_deal" })).toBe("run");
    }
  });
});

function parseLinear() {
  const linear = connectorById("linear");
  if (linear === undefined) {
    throw new Error("no Linear");
  }
  return linear;
}

const listedTool = (name: string, serverId = "post") => ({ name, serverId, inputSchema: {} });

describe("the tools of a connector", () => {
  const post = { id: "post", url: "https://post.example.com/mcp" };
  const kept = { url: post.url, tools: [listedTool("send_email")] };

  it("stay while it connects again or can't be reached", () => {
    for (const state of [undefined, "connecting", "discovering", "failed", "authenticating"]) {
      expect(offeredTools(post, state, [listedTool("other", "else")], kept)).toEqual(kept.tools);
    }
  });

  it("are those it lists once it does, and never another server's", () => {
    expect(offeredTools(post, "ready", [listedTool("send")], kept)).toEqual([listedTool("send")]);
    expect(offeredTools(post, "ready", [], kept)).toEqual([]);
    expect(offeredTools({ ...post, url: "https://new.example.com" }, "failed", [], kept)).toEqual(
      [],
    );
    expect(offeredTools(post, "failed", [], undefined)).toEqual([]);
  });
});

describe("an app of the owner's at a provider", () => {
  it("is an id and a secret, without the blanks of a paste", () => {
    expect(readOwnApp({ id: " a\n", secret: "b " })).toEqual({ id: "a", secret: "b" });
    for (const value of [undefined, "a", {}, { id: "a" }, { id: "a", secret: " " }]) {
      expect(readOwnApp(value)).toBeUndefined();
    }
  });
});
