import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { ONE_PANE, THREE_PANES, TWO_PANES } from "../web/panes.ts";

const web = join(import.meta.dirname, "..", "web");
const files = readdirSync(web, { recursive: true, encoding: "utf8" });
const read = (file: string) => readFileSync(join(web, file), "utf8");

/**
 * An iPhone on its side is as wide as a small tablet and got its two columns, 402 px high, because each rule asked for
 * the width alone.
 */
it("lays the page out by the width and height of web/panes.ts wherever a style or a script asks for the edge of a layout", () => {
  const layouts = new Set([ONE_PANE, TWO_PANES, THREE_PANES]);
  const strays = files
    .filter((file) => file.endsWith(".css"))
    .flatMap((file) =>
      Array.from(read(file).matchAll(/@media ([^{]+?)\s*\{/g), ([, query = ""]) =>
        query.replaceAll(/\s+/g, " "),
      ).flatMap((query) =>
        /\b(?:859|860|1199|1200)(?:\.\d+)?px/.test(query) && !layouts.has(query)
          ? [`${file}: ${query}`]
          : [],
      ),
    );
  expect(strays).toEqual([]);
  const scripts = files
    .filter((file) => /\.tsx?$/.test(file) && file !== "panes.ts")
    .filter((file) =>
      /innerWidth\s*[<>]|matchMedia\(\s*["'`]\((?:min-|max-)?width/.test(read(file)),
    );
  expect(scripts).toEqual([]);
});
