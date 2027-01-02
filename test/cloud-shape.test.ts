import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { EDGE, PUFFS_OF_CLOUD, SMALL_EDGE, fluffOf } from "../src/cloud-shape.ts";

test("the line around the cloud ends where the cloud does, however wide it is", () => {
  for (const edge of [EDGE, SMALL_EDGE]) {
    const lefts = [...fluffOf(edge).matchAll(/M([\d.]+) [\d.]+m-([\d.]+)/g)].map(
      ([, cx, inner]) => Number(cx) - Number(inner) - edge / 2,
    );
    expect(lefts).toEqual(PUFFS_OF_CLOUD.map(({ cx, r }) => cx - r));
  }
});

test("the picture that opens the app is the same cloud", () => {
  const html = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
  expect(html).toContain(`d="${fluffOf(EDGE)}"`);
  expect(html).toContain(`stroke-width="${EDGE}"`);
});
