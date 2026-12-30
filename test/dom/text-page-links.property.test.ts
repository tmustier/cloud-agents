import { Markdown } from "@earendil-works/elanor-markdown/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { AgentsContext, chatComponents } from "../../web/agent-mentions.tsx";
import { fc } from "../property.ts";

vi.mock("../../web/hooks.ts", () => ({ go: vi.fn() }));
vi.stubGlobal("location", new URL("https://agents.example"));

const row = (id: string) => ({
  id,
  name: "Review checks",
  task: "Review the checks",
  model: "example/model",
  status: "idle",
  createdAt: 0,
  updatedAt: 0,
  pendingApprovals: 0,
  usageCost: 0,
});

function draw(source: string, ids: Array<string>, writing = false) {
  const agents = ids.map(row);
  return renderToStaticMarkup(
    createElement(
      AgentsContext,
      { value: agents },
      createElement(Markdown, {
        breaks: true,
        writing,
        text: source,
        components: chatComponents,
      }),
    ),
  );
}

const hrefs = (html: string) =>
  Array.from(html.matchAll(/<a\b[^>]*?href="([^"]+)"/g), ([, href]) => href);
const uuid = fc.uuid({ version: 4 });

it("links a whole id even when unlisted and a short id only if it is unique", async () => {
  await fc.assert(
    fc.property(
      uuid,
      uuid,
      fc.boolean(),
      fc.constantFrom(
        "Agent % sent this.",
        "Sent by agent %",
        "## Agent %",
        "- Agent %",
        "**%**",
        "*%*",
        "<mark>%</mark>",
        "> Agent % worked.",
        "`%`",
        "| Agent |\n| --- |\n| % |\n\nMore",
      ),
      (id, other, writing, template) => {
        const short = id.slice(0, 8);
        const twin = short + other.slice(8);
        const full = template.replace("%", id);
        const brief = template.replace("%", short);
        const found = draw(brief, [id], writing);
        expect(hrefs(found)).toEqual([`/a/${id}`]);
        expect(found).toContain("Review checks");
        expect(hrefs(draw(full, [], writing))).toEqual([`/a/${id}`]);
        expect(hrefs(draw(brief, [], writing))).toEqual([]);
        if (id !== twin) {
          expect(hrefs(draw(brief, [twin, id], writing))).toEqual([]);
        }
      },
    ),
  );
});

it("leaves existing links, literal code, paths and longer words as Markdown drew them", async () => {
  await fc.assert(
    fc.property(
      uuid,
      fc.boolean(),
      fc.constantFrom(
        "```\n%\n```",
        "~~~text\nAgent %: success.\n~~~",
        "````text\n```\n%\n```\n````",
        "    agent % done",
        "``agent %``",
        "`agent %`",
        "[Read the % report](https://example.com/results)",
        "[**Agent % today**](https://example.com/)",
        "[Agent `%` today](https://example.com/)",
        "https://example.com/a/%",
        "/workspace/%",
        "name%",
        "ע%",
        "%字",
        "%@example.com",
        "%/run.log",
        "%.json",
      ),
      (id, full, template) => {
        const source = template.replace("%", full ? id : id.slice(0, 8));
        const drawn = draw(source, [id]);
        const original = renderToStaticMarkup(
          createElement(Markdown, { text: source, breaks: true }),
        );
        expect(drawn).toBe(original);
      },
    ),
  );
});

it("keeps other sites and message links intact, and never links to files on the agent's machine", async () => {
  await fc.assert(
    fc.property(
      uuid,
      fc.nat(),
      fc.constantFrom("/workspace/", "/tmp/", "/home/", "file:///root/"),
      (id, entry, folder) => {
        const other = `https://other.example/a/${id}`;
        const message = `https://agents.example/a/${id}#m${entry}`;
        const source = `[thread](/a/${id}) [elsewhere](${other}) [reply](${message}) [notes](${folder}report.md)`;
        const drawn = draw(source, [id]);
        expect(hrefs(drawn)).toEqual([`/a/${id}`, other, message]);
        expect(drawn).toContain("notes");
      },
    ),
  );
});
