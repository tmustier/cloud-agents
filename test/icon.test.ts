import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

const read = (file: string) => readFileSync(join(import.meta.dirname, "..", file));

it("gives the home-screen icon an address of its own for each picture, as phones keep an icon by its address", () => {
  const mark = createHash("sha256").update(read("web/public/icon.png")).digest("hex").slice(0, 8);
  const address = `/icon.png?v=${mark}`;
  expect(read("index.html").toString()).toContain(`rel="apple-touch-icon" href="${address}"`);
  const named = read("web/public/manifest.webmanifest")
    .toString()
    .match(/\/icon\.png[^"]*/g);
  expect(new Set(named)).toEqual(new Set([address]));
});
