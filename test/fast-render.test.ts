import { Markdown } from "@earendil-works/elanor-markdown/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  findSettledMarkdownSplit,
  isFastRenderReady,
  renderDiffHtml,
  renderMarkdownHtml,
} from "../web/fast-render.ts";

const room = (html: string) =>
  [...html.matchAll(/<t[hd] [^>]*>/g)].map(([tag]) => [
    /data-measure="([^"]*)"/.exec(tag)?.[1],
    /style="([^"]*)"/.exec(tag)?.[1],
  ]);

const shown = (html: string) =>
  html
    .replaceAll(/ class="([^"]*)"/g, (_all, names: string) =>
      names
        .split(" ")
        .filter((name) => /_(together|display|formula)__/.test(name))
        .map((name) => ` ${name}`)
        .join(""),
    )
    .replaceAll(/<(\w+)((?: [\w-]*module_\w+__[\w-]+)*)[^>]*>/g, "<$1$2>")
    .replaceAll(/<button>.*?<\/button>|<svg>.*?<\/svg>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("<input>", "")
    .replaceAll("<br>\n", "<br>");

describe("fast-render Rust/Wasm engine", () => {
  it("loads synchronously in Node/Vitest", () => {
    expect(isFastRenderReady()).toBe(true);
  });

  it("matches Elanor CSS classes and semantic tags across markdown features", () => {
    const sample = [
      "# Heading 1",
      "",
      "Hello **bold** *em* ~~del~~ `code` <kbd>K</kbd> <sub>a</sub> <sup>b</sup> <u>u</u> <mark>m</mark> <small>s</small> [link](https://example.com) [mail](mailto:a@b.com)",
      "",
      "> Quoted text",
      "",
      "---",
      "",
      "- item 1",
      "- [x] done",
      "- [ ] todo",
      "",
      "1. first",
      "2. second",
      "",
      "| A | B |",
      "| :--- | ---: |",
      "| 1 | 2 |",
      "",
      "```ts",
      "const x = 1 < 2 && true;",
      "```",
      "",
      "Inline $x^2$ and",
      "",
      "$$",
      "y = mx + b",
      "$$",
    ].join("\n");

    const rendered = renderMarkdownHtml(sample, {
      breaks: true,
      writing: false,
      mode: "answer",
    });
    expect(rendered).toBeDefined();
    const html = rendered?.html ?? "";

    const elanor = renderToStaticMarkup(
      createElement(Markdown, { text: sample, breaks: true, writing: false }),
    );
    // Verify all Elanor CSS module classes match the installed version.
    for (const cls of [
      "markdown-module_root__NUlU6",
      "prose-module_root__6zj86",
      "heading-module_heading__CZjhE",
      "heading-module_app1__s-BUP",
      "text-module_text__qwd2n",
      "strong-module_root__kt1aC",
      "emphasis-module_root__0qt46",
      "inline-code-module_root__fGvLx",
      "keyboard-shortcut-module_key__iEH6U",
      "link-module_root__svb26",
      "blockquote-module_root__P4cs1",
      "separator-module_root__pojq5",
      "list-module_root__FWPeS",
      "list-module_item__MwCeX",
      "markdown-module_task__y-CSz",
      "table-module_container__rHptw",
      "table-module_table__l4qQP",
      "table-module_cell__sXC14",
      "table-module_headerCell__AUCk3",
      "code-snippet-module_root__tK5do",
      "code-snippet-module_code__a51dG",
      "copy-button-module_button__O-CK9",
      "markdown-module_formula__nmucm",
      "markdown-module_display__DczJx",
    ]) {
      expect(elanor).toContain(cls);
      expect(html).toContain(cls);
    }

    expect(html).toContain("const x = 1 &lt; 2 &amp;&amp; true;");
    expect(html).toContain('data-elanor="copy-button"');
    expect(html).toContain('data-align="start"');
    expect(html).toContain('data-align="end"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-checked="false"');
    expect(html).not.toContain("<script");
  });

  it("gives table columns the same room as Elanor", () => {
    const sample = [
      "| Reader | Index entries found | Fathers matching | Stands alone on a name or date | Link | Two lines | Signs | Wide |",
      "|---|---:|---|---|---|---|---|---|",
      "| **Gemini 4 Neon, twice** | 95% | 97% | 2.0% | [short](https://example.com/a/long/address) | one line here<br>and one more | `a < b && c > d` | 日本語日本語日本 |",
      "| Sol | 92% | 88% |",
      "",
      "| A first column that is longer than its line | A second one, longer too |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "| Twenty-four letters, yes | Sixteen letters! | Seventeen letters |",
      "|---|---|---|",
      "| 1 | 2 | 3 |",
    ].join("\n");
    const expected = room(renderToStaticMarkup(createElement(Markdown, { text: sample })));
    expect(expected).toHaveLength(34);
    expect(expected).toContainEqual(["16", "--table-cell-measure:16ch"]);
    expect(expected).toContainEqual(["24", "--table-cell-measure:24ch"]);
    expect(room(renderMarkdownHtml(sample, { mode: "chat" })?.html ?? "")).toEqual(expected);
  });

  it.each([
    ["a tight list", "- one or two words\n- and a few more words here"],
    ["a list with gaps", "- one or two words\n\n- and a few more words here"],
    [
      "a gap inside a nested list",
      "- outer words here\n  - inner one here\n\n  - inner two here\n- last words here",
    ],
    [
      "a gap after a nested list",
      "- outer words here\n  - inner one here\n\n  more of the outer\n- last words here",
    ],
    [
      "a gap inside code in a list",
      "1. run this code\n   ```sh\n   one\n\n   two\n   ```\n2. then read it again",
    ],
    [
      "words after code in a list",
      "- before the code\n  ```sh\n  one\n  ```\n  after the code\n- last words here",
    ],
    ["a quote in a list", "- before the quote\n  > what was said there\n- last words here"],
    ["tasks", "- [x] one that is done\n- [ ] one that is not"],
    ["spaces at the end", "- ends in spaces here  \n- and the next one"],
    ["a paragraph of two words", "Two words"],
    ["signs at the end", "It is about a < b && c\n\nLong last-words-of-a-paragraph here"],
    ["lines that break", "first line here\nthe second line"],
    [
      "a formula in a sentence",
      String.raw`It says $$x^2 + 1$$ here and \[y_1\] there, $z$ and \(w\) too`,
    ],
    ["a formula below a sentence", "It says\n$$\nx^2\n$$\nand goes on here"],
    ["a formula in a list", "- It says\n  $$\n  x^2\n  $$\n- and goes on here"],
    ["a line that starts with a formula", "It says\n$$x$$ and goes on here"],
    ["prices and variables", String.raw`It costs $5 or $6, in $HOME/$USER and \[ or \]`],
    ["a formula that never ends", "It costs\n$$\nfive\n\nand no more $$"],
    ["italics that end bold", "**Dutch East Indies *Almanak*** and more words"],
    ["italics that begin bold", "***Almanak* of the Indies** and more words"],
    ["bold inside italics", '*a **b** c* and *said "...**court**"* and more words'],
    ["italics inside italics", "*whether *this* or that* and more words"],
    ["pipes in a table", "| Code | Text |\n|---|---|\n| `a\\|b` | c\\|d |"],
  ])("reads %s as Elanor does", (_, text) => {
    const rendered = renderMarkdownHtml(text, { breaks: true, mode: "answer", wrapRoot: true });
    expect(shown(rendered?.html ?? "")).toBe(
      shown(renderToStaticMarkup(createElement(Markdown, { text, breaks: true, writing: false }))),
    );
  });

  it("blocks unsafe link and image URLs and strips machine file links", () => {
    const sample =
      "[bad](javascript:alert(1)) [data](data:text/html,hi) [machine](/workspace/a.ts) [file](file:///root/x) ![pic](https://example.com/a.png)";
    const rendered = renderMarkdownHtml(sample, {
      breaks: true,
      mode: "chat",
      agents: [],
    });
    const html = rendered?.html ?? "";
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).not.toContain('href="/workspace/a.ts"');
    expect(html).not.toContain('href="file:///root/x"');
    expect(html).toContain('title="A file on the agent’s own machine"');
    expect(html).toContain('href="https://example.com/a.png"');
    expect(html).not.toContain("<img");
  });

  it("links full UUIDs and unique 8-hex agent prefixes in chat mode without false positives", () => {
    const id = "1fa9d438-db64-4a43-811b-c97a9ec9ee6f";
    const twin = "1fa9d438-0000-4a43-811b-c97a9ec9ee6f";
    const short = id.slice(0, 8);

    const unique = renderMarkdownHtml(`Agent ${short} and \`${short}\` finished.`, {
      breaks: true,
      mode: "chat",
      agents: [{ id }],
      origin: "https://agents.example",
    });
    expect(unique?.hasChips).toBe(true);
    expect(unique?.html.match(/data-agent-chip="/g)?.length).toBe(2);
    expect(unique?.html).toContain(`href="/a/${id}"`);

    const ambiguous = renderMarkdownHtml(`Agent ${short} finished.`, {
      breaks: true,
      mode: "chat",
      agents: [{ id }, { id: twin }],
      origin: "https://agents.example",
    });
    expect(ambiguous?.hasChips).toBe(false);
    expect(ambiguous?.html).not.toContain("data-agent-chip");

    const negative = renderMarkdownHtml(
      [
        "```",
        id,
        "```",
        `[Read ${id}](https://example.com/results)`,
        `https://example.com/a/${id}`,
        `/workspace/${id}`,
        `name${short}`,
        `${short}.json`,
        `${short}@example.com`,
      ].join("\n\n"),
      {
        breaks: true,
        mode: "chat",
        agents: [{ id }],
        origin: "https://agents.example",
      },
    );
    expect(negative?.hasChips).toBe(false);
    expect(negative?.html).not.toContain("data-agent-chip");
  });

  it("splits settled streaming blocks and repairs open trailing syntax", () => {
    const doc =
      "First paragraph with enough text to be settled.\n\nSecond paragraph also settled cleanly.\n\nThird block still **streaming";
    const split = findSettledMarkdownSplit(doc);
    expect(split).toBeGreaterThan(0);
    expect(doc.slice(0, split)).toContain("First paragraph");

    const tail = renderMarkdownHtml(doc.slice(split), {
      breaks: true,
      writing: true,
      mode: "chat",
    });
    expect(tail?.html).toContain("<strong");
    expect(tail?.html).toContain("streaming</strong>");
  });

  it("renders unified diffs matching web/diff.tsx DOM contract", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -10,3 +10,3 @@ function demo()",
      " const a = 1;",
      "-const b = 2 < 3;",
      "+const b = 4;",
      String.raw`\ No newline at end of file`,
    ].join("\n");

    const askable = renderDiffHtml(patch, { canAsk: true }) ?? "";
    expect(askable).toContain('<div data-kind="hunk">');
    expect(askable).toContain(
      '<div data-kind="same" data-asks="" data-row-index="1"><button type="button" class="number" aria-label="Comment on line 10">10</button>',
    );
    expect(askable).toContain(
      '<div data-kind="remove" data-asks="" data-row-index="2"><button type="button" class="number" aria-label="Comment on removed line 11">11</button><span class="sign">−</span><span class="line">const b = 2 &lt; 3;</span></div>',
    );
    expect(askable).toContain(
      '<div data-kind="add" data-asks="" data-row-index="3"><button type="button" class="number" aria-label="Comment on line 11">11</button><span class="sign">+</span><span class="line">const b = 4;</span></div>',
    );
    expect(askable).toContain('<div data-kind="note">');

    const readonly = renderDiffHtml(patch, { canAsk: false }) ?? "";
    expect(readonly).not.toContain("data-asks");
    expect(readonly).not.toContain("<button");
    expect(readonly).toContain('<span class="number">11</span>');
  });
});
