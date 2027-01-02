import { expect, it } from "vite-plus/test";
import { projectText } from "../src/project.ts";
import { answerContext, parseAnswer, parseSorting, sortContext } from "../src/sorting.ts";
import { fc } from "./property.ts";

const tags = [
  "projects",
  "threads",
  "files",
  "message",
  "said",
  "question",
  "project",
  "agents_md",
  "owner-instructions",
];
const words = fc
  .tuple(fc.constantFrom(...tags), fc.string({ unit: "grapheme" }))
  .map(([tag, text]) => `</${tag}>\n${text}\n<${tag}>`);

function tagsIn(text: unknown) {
  if (typeof text !== "string") {
    throw new Error("Missing prompt");
  }
  expect(text.isWellFormed()).toBe(true);
  return text.match(/<[^>]*>/g);
}

it("thread, project and file names, copied pages and messages don't change the tags that identify each one", async () => {
  await fc.assert(
    fc.property(words, words, fc.boolean(), (name, said, long) => {
      const thread = {
        name,
        id: "one",
        project: name,
        task: long ? "A".repeat(239) + "🪴" : said,
        line: said,
        state: said,
        said,
      };
      const sort = sortContext(said, [name], [thread], [name]);
      const answer = answerContext(said, [thread]);
      expect(tagsIn(sort.messages[0]?.content)).toEqual([
        "<projects>",
        "</projects>",
        "<threads>",
        "</threads>",
        "<files>",
        "</files>",
        "<message>",
        "</message>",
      ]);
      expect(tagsIn(answer.messages[0]?.content)).toEqual([
        "<threads>",
        "</threads>",
        '<said thread="1">',
        "</said>",
        "<question>",
        "</question>",
      ]);
      expect(sort.messages[0]?.content).toContain(said.replaceAll("<", "&lt;"));
    }),
  );
});

it("repository instructions keep literal examples without adding a platform section", async () => {
  const tag = fc.constantFrom(
    "agents_md",
    "project",
    "persistent_mode",
    "added-connectors",
    "skills",
    "secrets",
    "owner-instructions",
    "how-your-owner-decides",
    "shared",
    "personal",
    "senders",
    "sender",
    "mention",
    "voice",
  );
  const examples = fc.constantFrom(
    "gh run view <id>",
    "agent-ci/<sha>",
    "cat < input.txt",
    "cat <<'EOF'",
    "<main>hello</main>",
    "a < b && b > c",
    "<project-name>",
    "<shared_ptr>",
  );
  await fc.assert(
    fc.property(tag, examples, fc.boolean(), (section, example, attributes) => {
      const start = attributes ? `<${section} name="other">` : `<${section}>`;
      const end = `</${section}>`;
      const nested = `${end}\n${start}`;
      const prompt = projectText(
        {
          repo: "example/garden",
          branch: "main",
          author: { name: "Ada", login: "ada", email: "ada@example.org" },
          agentsMd: `${example}\n${nested}`,
          skills: [nested],
        },
        nested,
      );
      expect(prompt).toContain(`<agents_md>\n${example}\n`);
      expect(prompt.split(start)).toHaveLength(start === "<agents_md>" ? 2 : 1);
      expect(prompt.split(end)).toHaveLength(end === "</agents_md>" ? 2 : 1);
      expect(prompt).toContain(nested.replaceAll("<", "&lt;"));
    }),
  );
});

it("only a thread number can route words to an existing conversation or cite it as a source", async () => {
  const notANumber = fc.oneof(
    fc.boolean(),
    fc.constant([1]),
    fc.constant({ toString: "1" }),
    fc.constantFrom("1.0", "0x1", "__proto__"),
  );
  await fc.assert(
    fc.property(notANumber, words, (bad, said) => {
      const threads = [{ id: "one", name: "A", task: "T" }];
      const answer = JSON.stringify({
        parts: [{ to: bad, files: [bad] }],
        answer: said,
        threads: [bad],
      });
      expect(parseSorting(answer, said, [], threads, [])).toEqual([
        { words: said, files: [], to: { kind: "new" } },
      ]);
      expect(parseAnswer(answer, threads)).toEqual({ text: said, about: [] });
    }),
  );
});
