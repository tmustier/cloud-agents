import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

/** The message box, whose round ends keep their shape when it grows, and lines too thin for the page's own corners. */
const OWN_CORNERS = new Set(["28px", "2px", "3px 3px 0 0"]);

const isNamed = (value: string) =>
  value === "inherit" || value === "0" || value.startsWith("var(--");

/** What lies close inside a card, whose corner it follows at that distance. */
const isInside = (value: string) => /^calc\(var\(--round-card\) - \dpx\)$/.test(value);

it("takes its text sizes and corners from those named at the top of page.css", () => {
  const styles = ["page", "places", "workspace"]
    .map((name) => readFileSync(join(import.meta.dirname, "..", "web", `${name}.css`), "utf8"))
    .join("\n");
  const valuesOf = (property: string) =>
    [...styles.matchAll(new RegExp(String.raw`\s${property}: ([^;]+);`, "g"))].map(
      ([, value = ""]) => value,
    );
  expect(valuesOf("font-size").filter((value) => !isNamed(value))).toEqual([]);
  expect(
    valuesOf("border-radius").filter(
      (value) => !isInside(value) && !value.split(" ").every(isNamed) && !OWN_CORNERS.has(value),
    ),
  ).toEqual([]);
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
