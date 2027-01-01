import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

const WEB = join(import.meta.dirname, "..", "web");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");
const sheets = readdirSync(WEB, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".css"))
  .map((path) => ({ path, text: read(path).replaceAll(/\/\*[\s\S]*?\*\//g, "") }));

type Rule = { where: string; selector: string; values: ReadonlyMap<string, string> };

/** Each rule with what it says itself, and not what is nested in it. */
function rulesOf({ path, text }: (typeof sheets)[number]): Array<Rule> {
  const rules: Array<Rule> = [];
  const open: Array<{ selector: string; values: Map<string, string> }> = [];
  let words = "";
  const declare = () => {
    const [, name, value] = /^\s*([\w-]+):\s*([\s\S]+)$/.exec(words) ?? [];
    if (name !== undefined && value !== undefined) {
      open.at(-1)?.values.set(name, value.trim().replaceAll(/\s+/g, " "));
    }
    words = "";
  };
  for (const letter of text) {
    if (letter === "{") {
      open.push({ selector: words.trim().replaceAll(/\s+/g, " "), values: new Map() });
      words = "";
    } else if (letter === ";") {
      declare();
    } else if (letter === "}") {
      declare();
      const rule = open.pop();
      if (rule !== undefined) {
        rules.push({ where: `${path}: ${rule.selector}`, ...rule });
      }
    } else {
      words += letter;
    }
  }
  return rules;
}

const rules = sheets.flatMap(rulesOf);
const found = (property: RegExp) =>
  rules.flatMap(({ where, selector, values }) =>
    [...values].flatMap(([name, value]) =>
      property.test(name) ? [{ where, selector, value }] : [],
    ),
  );
const isNamed = (value: string) =>
  value === "inherit" || value === "0" || value.startsWith("var(--");

it("takes its text sizes from those named at the top of page.css", () => {
  const sizes = found(/^font-size$/).filter(({ where }) =>
    /^(?:page|places|workspace)\./.test(where),
  );
  expect(sizes.length).toBeGreaterThan(100);
  expect(sizes.filter(({ value }) => !isNamed(value))).toEqual([]);
});

/** The message box, whose round ends keep their shape when it grows, and lines and bars too thin for a named corner. */
const OWN_CORNERS = new Map([
  [".field", "28px"],
  [".swatch", "2px"],
  [".ghost", "2px"],
  [".grab", "2px"],
  [".days .column", "3px 3px 0 0"],
  ["> .ghost", "3px 3px 0 0"],
]);
/** Named, or a card's less the gap to it, for what lies close inside one. */
const CORNER =
  /^(?:inherit|0|var\(--round-(?:small|field|card|full)\)|calc\(var\(--round-card\) - \dpx\))$/;
const isCorner = (value: string) =>
  (value.match(/(?:[\w-]+\((?:[^()]|\([^()]*\))*\)|\S+)/g) ?? []).every((one) => CORNER.test(one));

it("takes its corners from those named at the top of page.css", () => {
  const values = found(/radius$/).filter(({ where }) => !where.includes(": :root"));
  expect(values.length).toBeGreaterThan(150);
  expect(
    values.filter(({ selector, value }) => !isCorner(value) && OWN_CORNERS.get(selector) !== value),
  ).toEqual([]);
});

/** Runs from edge to edge; and a row, which has a row's corner. */
const FLOATS_WITHOUT = new Set([".topics-list", ".list ul > li[data-lifted]"]);

it("gives what floats over the page the corner of a card, or round ends", () => {
  const floating = rules.filter(({ values }) =>
    values.get("box-shadow")?.includes("--semantic-shadow-popup"),
  );
  expect(floating.length).toBeGreaterThan(5);
  expect(
    floating
      .filter(
        ({ selector, values }) =>
          !FLOATS_WITHOUT.has(selector) &&
          !/var\(--round-(?:card|full)\)/.test(values.get("border-radius") ?? ""),
      )
      .map(({ where }) => where),
  ).toEqual([]);
});

it("gives the pages that the Worker draws the same corners", () => {
  const page = readFileSync(join(WEB, "..", "src", "sign-in-page.ts"), "utf8");
  const named = new Set(
    [...read("page.css").matchAll(/--round-\w+: (\d+px);/g)].map(([, value]) => value),
  );
  expect(named.size).toBe(4);
  expect(
    [...page.matchAll(/border-radius: ([^;]+);/g)].filter(([, value]) => !named.has(value)),
  ).toEqual([]);
});

it("rounds popups of the component library by the names its version gives them", () => {
  const library = readFileSync(
    join(WEB, "..", "node_modules/@earendil-works/elanor-react/dist/elanor.min.css"),
    "utf8",
  );
  for (const part of ["popover", "modal", "menu", "dropdown", "suggestions", "search-dialog"]) {
    expect(library).toContain(`.${part}-module_popup__`);
  }
  for (const part of ["root", "item"]) {
    expect(library).toContain(`.segmented-control-module_${part}__`);
  }
});

it("keeps min-block-size and column-gap off subgrid links in the agent list for WebKit", () => {
  const styles = ["page", "places", "workspace", "list-motion"]
    .map((name) => readFileSync(join(import.meta.dirname, "..", "web", `${name}.css`), "utf8"))
    .join("\n")
    .replaceAll(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [...styles.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
  const hits = blocks.flatMap(([, selector = "", body = ""]) => {
    const targetsListLink = selector
      .split(",")
      .some((part) => /\.(?:list\s+a|row\s*>\s*a)(?:\b|$)/.test(part.trim()));
    if (!targetsListLink) {
      return [];
    }
    const found: Array<string> = [];
    const minBlock = /\bmin-block-size:\s*([^;]+);/.exec(body)?.[1]?.trim();
    if (minBlock !== undefined && minBlock !== "auto") {
      found.push(`${selector.trim()}: min-block-size: ${minBlock}`);
    }
    for (const [, prop = "", value = ""] of body.matchAll(
      /(?:^|[;\s])(column-gap|gap):\s*([^;]+);/g,
    )) {
      const trimmed = value.trim();
      if (trimmed !== "0" && trimmed !== "0px" && trimmed !== "normal" && trimmed !== "inherit") {
        found.push(`${selector.trim()}: ${prop}: ${trimmed}`);
      }
    }
    return found;
  });
  expect(hits).toEqual([]);
});
