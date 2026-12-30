// @vitest-environment jsdom
import { expect, it } from "vite-plus/test";
import { gmailDraft } from "../../src/ask-view.ts";
import { LetterHtml, pasted, tellLinks, wholeLink } from "../../web/letter-html.ts";
import { fc } from "../property.ts";

const word = fc.constantFrom(
  "",
  "Yes!",
  "  ",
  "e\u0301",
  "שלום",
  "🍽️",
  "&",
  "<menu>",
  "\t",
  "__proto__",
);
const line = fc.array(word).map((words) => words.join(""));

it("round-trips plain lines through the editor and leaves every other line alone on an edit", async () => {
  await fc.assert(
    fc.property(fc.array(line, { minLength: 1 }), fc.nat(), line, (lines, index, insert) => {
      const body = lines.join("\n");
      const letter = new LetterHtml({ body });
      const root = document.createElement("div");
      root.append(...letter.show());
      expect(letter.read(root)).toEqual({ body });
      const at = index % lines.length;
      const block = root.children.item(at);
      if (block === null) {
        throw new Error("Line missing");
      }
      block.replaceChildren(insert || document.createElement("br"));
      expect(letter.read(root)).toEqual({ body: lines.with(at, insert).join("\n") });
    }),
  );
});

const address = fc.constantFrom(
  "https://example.org/tea",
  "https://example.com/a?b=1&c=2",
  "mailto:ada@example.org",
  "tel:+442079460123",
);
const parsed = (html: string) => new DOMParser().parseFromString(html, "text/html");

it("keeps the original markup and links around an edit, not editor hints or pasted files", async () => {
  await fc.assert(
    fc.property(line, address, fc.boolean(), (replacement, href, whole) => {
      const text = `<p style="color: red" dir="auto"><strong>Change</strong> <a href="${href}">Me</a><i><a href="${href}">nu</a></i><img alt="Dish" src="cid:menu"></p>`;
      const html = whole
        ? `<html><head><style>p {font-size:16px}</style></head><body>${text}</body></html>`
        : text;
      const original = parsed(html);
      const letter = new LetterHtml({ html });
      const root = document.createElement("div");
      root.append(...letter.show());
      tellLinks(root);
      expect(root.querySelector("img,style")).toBeNull();
      expect(root.querySelectorAll("[data-leads]")).toHaveLength(1);
      for (const piece of root.querySelectorAll("a")) {
        expect(wholeLink(root, piece).toString()).toBe("Menu");
      }
      for (const copy of [root, original.body]) {
        const chosen = copy.querySelector("strong");
        if (!chosen) {
          throw new Error("Missing chosen words");
        }
        chosen.textContent = replacement;
      }
      expect(letter.read(root)).toEqual({
        html: whole ? original.documentElement.outerHTML : original.body.innerHTML,
      });
      const clip = parsed(pasted(html));
      expect(clip.querySelector("img,[data-of],[data-kept],style")).toBeNull();
      expect(clip.body.textContent).toBe("Change Menu");
    }),
  );
});

it("shows exactly the original link after unwrapping a Google draft, whichever quotes surround it", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("'", '"'),
      fc.constantFrom("O'Neil", "a&b", '"tea"', "🍵", "a<b"),
      (quote, query) => {
        const href = `https://example.org/menu?q=${query}`;
        const saved = encodeURIComponent(href).replaceAll("'", "%27");
        const wrapped = `https://www.google.com/url?q=${saved}&amp;source=gmail&amp;ust=1700000&amp;sa=E`;
        const htmlBody = `<a href=${quote}${wrapped}${quote}>Menu</a>`;
        const draft = gmailDraft(JSON.stringify({ id: "d", htmlBody }));
        const link = parsed(String(draft?.htmlBody)).querySelector("a");
        expect(link?.getAttribute("href")).toBe(href);
        expect(link?.getAttributeNames()).toEqual(["href"]);
      },
    ),
  );
});
