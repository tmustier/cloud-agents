// The "cloud" MCP server the trials' agents get, with stand-ins for the platform's own tools.
import { createServer } from "node:http";

const TOOLS = [
  {
    name: "agents_list",
    description:
      "List your owner's cloud agents as a parent/child fleet tree (id, status, model, sandbox, what its tokens would cost at API prices, what wakes it, whose move it is, task) without waking other agents. The first line says how much is left of each model subscription.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "agent_transcript",
    description:
      "Read a cloud agent's transcript: user messages, replies, tool calls and results, numbered, each with its time in UTC. Long transcripts come in pages: pass `from` (a line number) and `limit`; negative `from` counts from the end.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Full agent id from agents_list." },
        from: { type: "integer", description: "First line number (0-based); negative counts from the end. Default 0." },
        limit: { type: "integer", description: "Lines to return. Default 200." },
      },
      required: ["id"],
    },
  },
  {
    name: "tool_search",
    description:
      "Finds the tools of your owner's connections, and others that you weren't given upfront, and loads them for call_tool. Name the connection and what you want to do (\"slack post message\"), or tools by their full names.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "What to look for." }, limit: { type: "number", description: "The most tools to load. Defaults to 8." } }, required: ["query"] },
  },
  {
    name: "call_tool",
    description: "Calls a tool that tool_search loaded, by its full name, with its arguments.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, arguments: { type: "object" } }, required: ["name", "arguments"] },
  },
];

const SMALL_FLEET = "Left of your owner's subscriptions: anthropic 41% of 168 h\n\nfa31c2d0-0000-4000-8000-000000000001\t[idle $1.20 at API prices]\tWeekly report\tanthropic/claude-opus-5-6\t2027-01-02T08:00:00.000Z\n  Done · Sent the report, no question pending";

function schemaText(tool) {
  const s = JSON.stringify(tool.inputSchema);
  // Real connectors' schemas are long; this pads each like theirs, with prose in the descriptions.
  const pad = JSON.stringify({ $comment: `${tool.description} `.repeat(Math.ceil(3200 / (tool.description.length + 1))).trim().slice(0, 3200) });
  return `${tool.name}: ${s.slice(0, -1)},${pad.slice(1)}`;
}

function toolSearch(state, query, limit = 8) {
  const slack = state.mcp?.slack;
  if (!slack) return `No tools match “${query}”.`;
  const words = String(query).toLowerCase().split(/[^a-z_]+/).filter(Boolean);
  const exact = slack.tools.filter((t) => words.includes(t.name));
  const score = (t) => words.filter((w) => t.name.includes(w) || t.description.toLowerCase().includes(w)).length;
  const ranked = exact.length ? exact : [...slack.tools].filter((t) => score(t) > 0 || words.includes("slack")).sort((a, b) => score(b) - score(a) || slack.tools.indexOf(a) - slack.tools.indexOf(b));
  const chosen = ranked.slice(0, limit);
  // The platform lists them in its own order; here the best match goes in the middle, as it did in a real answer.
  const best = chosen.shift();
  chosen.sort((a, b) => slack.tools.indexOf(a) - slack.tools.indexOf(b));
  if (best) chosen.splice(Math.floor(chosen.length / 2), 0, best);
  for (const t of chosen) state.loaded.add(t.name);
  const near = slack.tools.filter((t) => !chosen.includes(t));
  return [
    `Loaded ${chosen.length} tools. They are available from your next call:`,
    ...chosen.map((t) => `- ${t.name}: ${t.description}`),
    "",
    "Not loaded, but near. Search for full names to load them:",
    ...near.slice(0, 12).map((t) => `- ${t.name}: ${t.description}`),
    `And ${near.slice(12).map((t) => t.name).join(", ")}.`,
    "Call them with call_tool. Their arguments, as JSON Schema:",
    ...chosen.map(schemaText),
  ].join("\n");
}

function callTool(state, name, args) {
  const slack = state.mcp?.slack;
  const record = (ok, text) => {
    state.calls.push({ name, arguments: args, ok });
    return { text, isError: !ok };
  };
  const tool = slack?.tools.find((t) => t.name === name);
  if (!tool || !state.loaded.has(name)) return record(false, `Tool ${name} is not available. Load it with tool_search first.`);
  const missing = (tool.inputSchema.required ?? []).filter((k) => args?.[k] === undefined);
  const unknown = Object.keys(args ?? {}).filter((k) => !(k in tool.inputSchema.properties));
  if (missing.length || unknown.length) {
    return record(false, `Validation failed for tool "${name}":\n${[...missing.map((k) => `  - ${k}: missing`), ...unknown.map((k) => `  - ${k}: not a parameter`)].join("\n")}\n\nReceived arguments:\n${JSON.stringify(args, null, 2)}`);
  }
  if (name === "slack__list_channels") {
    const q = String(args?.query ?? "").replace(/^#/, "");
    return record(true, JSON.stringify(slack.channels.filter((c) => c.name.includes(q)), null, 1));
  }
  if (name === "slack__post_message") {
    const ch = slack.channels.find((c) => c.id === args.channel_id);
    if (!ch) return record(false, `channel_not_found: ${args.channel_id}`);
    return record(true, `Posted to #${ch.name} (ts ${Date.now() / 1000}).`);
  }
  return record(true, "[]");
}

/** Serves each trial's tools at /mcp/<trial>. */
export function startMcp(port) {
  const trials = new Map();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const trial = decodeURIComponent((req.url ?? "").split("/")[2] ?? "");
    const state = trials.get(trial);
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const reply = (result) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    };
    if (msg.method === "initialize") return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cloud", version: "1" } });
    if (msg.method === "tools/list") return reply({ tools: TOOLS });
    if (msg.method === "ping") return reply({});
    if (msg.method === "tools/call") {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (!state) return reply({ content: [{ type: "text", text: "This trial has ended." }], isError: true });
      state.mcpCalls.push({ name, args, at: Date.now() });
      let out = { text: "", isError: false };
      if (name === "agents_list") out.text = state.mcp?.agents_list ?? SMALL_FLEET;
      else if (name === "agent_transcript") {
        const page = state.mcp?.agent_transcript;
        out = page ? { text: page(args.from ?? 0, args.limit ?? 200) } : { text: `No agent ${args.id}.`, isError: true };
      } else if (name === "tool_search") out.text = toolSearch(state, args.query, args.limit);
      else if (name === "call_tool") out = callTool(state, args.name, args.arguments ?? {});
      else out = { text: `Unknown tool ${name}`, isError: true };
      state.mcpCalls.at(-1).bytes = out.text.length;
      return reply({ content: [{ type: "text", text: out.text }], ...(out.isError && { isError: true }) });
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not offered" } }));
  });
  server.listen(port, "127.0.0.1");
  return {
    add(trial, mcp) {
      const state = { mcp, loaded: new Set(), calls: [], mcpCalls: [] };
      trials.set(trial, state);
      return state;
    },
    remove(trial) {
      trials.delete(trial);
    },
    close() {
      server.close();
    },
  };
}
