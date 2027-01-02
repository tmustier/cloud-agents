import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

const read = (file: string) => readFileSync(join(import.meta.dirname, "..", file));
const mark = createHash("sha256").update(read("web/public/icon.png")).digest("hex").slice(0, 8);

it("gives the app's icon an address of its own for each picture, as browsers keep an icon by its address", () => {
  for (const file of ["index.html", "web/public/manifest.webmanifest"]) {
    const named = read(file)
      .toString()
      .match(/\/icon\.png[^"]*/g);
    expect(new Set(named)).toEqual(new Set([`/icon.png?v=${mark}`]));
  }
});

it("offers the tab's icon as a PNG, as Safari's share sheet on iOS 27 shows none for an SVG", () => {
  expect(read("index.html").toString()).not.toMatch(/<link[^>]*rel="icon"[^>]*svg/);
});

it("has a small icon for an iPhone's home screen, named after the picture it was made from", () => {
  const file = `/web/touch-icon.${mark}.png`;
  expect(read("index.html").toString()).toContain(
    `rel="apple-touch-icon" sizes="180x180" href="${file}"`,
  );
  const icon = read(file);
  expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([180, 180]);
});
