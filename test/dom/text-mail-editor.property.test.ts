// @vitest-environment jsdom
// jsdom keeps documents alive until its queued tasks get a turn between generated edits.
import { setImmediate } from "node:timers/promises";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { askView, gmailDraft } from "../../src/ask-view.ts";
import { editableMail, editedCall, mailChanges } from "../../src/mail-edit.ts";
import { editOf, letterOf, LetterPreview } from "../../web/letter-editor.tsx";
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
    fc.asyncProperty(
      fc.array(line, { minLength: 1 }),
      fc.nat(),
      line,
      async (lines, index, insert) => {
        await setImmediate();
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
      },
    ),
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
    fc.asyncProperty(line, address, fc.boolean(), async (replacement, href, whole) => {
      await setImmediate();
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
    fc.asyncProperty(
      fc.constantFrom("'", '"'),
      fc.constantFrom("O'Neil", "a&b", '"tea"', "🍵", "a<b"),
      async (quote, query) => {
        await setImmediate();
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

it("shows the edited subject, people, file and body that the Gmail call will use", async () => {
  const box = document.createElement("div");
  const root = createRoot(box);
  try {
    await fc.assert(
      fc.asyncProperty(
        line,
        line,
        fc.subarray(["bee@example.com", "jay@example.net"]),
        fc.boolean(),
        async (body, subject, cc, blind) => {
          await setImmediate();
          const args = {
            to: ['"Lake, Ada" <ada@example.com>'],
            cc,
            bcc: blind ? ["guest@example.com"] : [],
            subject: "Old",
            body,
            attachments: [{ filename: "lunch.txt" }],
          };
          const draft = { mail: "gmail", from: "host@example.net" };
          const shown = editableMail(args, draft);
          if (!shown) {
            throw new Error("Missing letter");
          }
          const letter = { ...letterOf(shown), subject: `Re: ${subject.trim()}!` };
          const fields = askView("work__send_message", args, draft).fields;
          const value = (label: string) => fields.find(({ name }) => name === label)?.value;
          flushSync(() =>
            root.render(
              createElement(LetterPreview, {
                letter,
                from: value("From"),
                attached: value("Attached"),
                onOpen: () => {},
              }),
            ),
          );
          const edit = mailChanges(args, draft, editOf(letter));
          expect(edit).toEqual({ subject: letter.subject });
          const call = editedCall("work__send_message", args, draft, edit ?? {});
          expect(call.args).toEqual({ ...args, subject: letter.subject });
          expect(box.querySelector("strong")?.textContent).toBe(call.args.subject);
          expect(box.querySelector(".letter")?.textContent).toBe(call.args.body);
          const people = box.querySelector(".letter-people")?.textContent;
          for (const name of [draft.from, ...args.to, ...cc, ...args.bcc]) {
            expect(people).toContain(name);
          }
          expect(box.querySelector(".letter-files")?.textContent).toContain("lunch.txt");
        },
      ),
    );
  } finally {
    root.unmount();
  }
});
