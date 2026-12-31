import { describe, expect, it } from "vite-plus/test";
import { matchTools, namedAlready, tokensOf, withinBudget } from "../src/tool-matches.ts";

const tool = (name: string, description: string, size = 200) => ({
  name,
  description,
  parameters: { type: "object", description: "x".repeat(size) },
});

/** As the connections of 31 December 2026 described them. */
const tools = [
  tool("gmail__search_threads", "[gmail] Searches and lists email threads in Gmail."),
  tool("gmail__get_thread", "[gmail] Retrieves an email thread for viewing in the Gmail Web UI."),
  tool("gmail__create_draft", "[gmail] Creates a new draft email."),
  tool("gmail__update_label", "[gmail] Modifies an existing label's name in the Gmail Web UI."),
  tool("gmail-alt__search_threads", "[gmail-alt] Searches and lists email threads in Gmail."),
  tool("gmail-alt__create_draft", "[gmail-alt] Creates a new draft email."),
  tool("linear__CreateAutomation", "[linear] Create and publish an automation.", 100_000),
  tool("linear__ListAutomations", "[linear] List automations and triage automations."),
  tool("linear__CreateIssue", "[linear] Create an issue."),
  tool("linear__EditIssue", "[linear] Edit an issue."),
  tool("linear__SearchEntities", "[linear] Search for various types of entities."),
  tool("notion__notion-create-file-upload", "[notion] Create a URL for uploading one local file."),
  tool("granola__search_meetings", "[granola] Find meetings and their notes."),
  tool(
    "claude_artifact",
    "Use hosted Claude artifacts through your owner's sign-in, without a Mac runner. Actions: 'list', 'read', 'publish', 'delete'.",
  ),
  tool("claude_artifact_data", "Read and write a Claude artifact's shared database."),
];
const names = (query: string, ...connections: Array<string>) =>
  matchTools(query, tools, new Set(connections)).best.map(({ name }) => name);

describe("what a search for tools loads", () => {
  it.each([
    "Cloudflare Workers deploy wrangler",
    "paired runner list",
    "web search",
    "cron timer wake reminder schedule_list",
    "schedule list delete create update",
    "type_secret",
  ])("is nothing for %s", (query) => {
    expect(names(query)).toEqual([]);
  });

  it("is what the query is about", () => {
    expect(names("claude artifact database")[0]).toBe("claude_artifact_data");
    expect(names("claude artifact")).toEqual(["claude_artifact", "claude_artifact_data"]);
    expect(names("claude artifact data comments")).toContain("claude_artifact");
    expect(names("email draft")).toEqual(["gmail__create_draft", "gmail-alt__create_draft"]);
    expect(names("find meeting notes")).toEqual(["granola__search_meetings"]);
  });

  it("is of the connection that the query names", () => {
    expect(names("gmail search threads", "gmail")[0]).toBe("gmail__search_threads");
    expect(names("gmail search threads", "gmail").join()).not.toContain("alt");
    expect(names("linear issues", "linear")).toEqual(["linear__CreateIssue", "linear__EditIssue"]);
    expect(matchTools("linear automations list", tools, new Set(["linear"]))).toMatchObject({
      best: [{ name: "linear__ListAutomations" }, { name: "linear__CreateAutomation" }],
      mentions: [],
    });
    expect(names("gmail-alt", "gmail-alt")).toHaveLength(2);
  });

  it("is exactly the tools named in full", () => {
    expect(names("gmail__get_thread, gmail-alt__create_draft", "gmail", "gmail-alt")).toEqual([
      "gmail__get_thread",
      "gmail-alt__create_draft",
    ]);
  });

  it("isn't what the agent has already", () => {
    const had = [{ name: "ask_owner" }, { name: "send_file" }];
    expect(namedAlready("send_file ask_owner gmail search_threads", had)).toEqual({
      named: had,
      rest: "gmail search_threads",
    });
    expect(names(namedAlready("ask_owner", had).rest)).toEqual([]);
  });

  it("leaves out a huge tool that isn't the best match", () => {
    const [list, create] = [tools[7], tools[6]].filter((one) => one !== undefined);
    if (list === undefined || create === undefined) {
      throw new Error("No tools");
    }
    expect(tokensOf(create)).toBeGreaterThan(20_000);
    expect(withinBudget({ best: [list, create] }, 8)).toEqual([list]);
    expect(withinBudget({ best: [create, list] }, 8)).toEqual([create]);
    expect(withinBudget({ best: [list, list, list] }, 2)).toHaveLength(2);
  });
});
