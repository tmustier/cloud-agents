import { expect, it } from "vite-plus/test";
import { scriptIn } from "../web/page-script.ts";

const built = (name: string) =>
  `<head><script type="module" crossorigin src="/assets/${name}.js"></script></head>`;

it("tells one build of the page from another by its script, and knows none while developing", () => {
  expect(scriptIn(built("index-ya28Snqv"))).toBe("/assets/index-ya28Snqv.js");
  expect(scriptIn(built("index-a"))).not.toBe(scriptIn(built("index-b")));
  expect(scriptIn('<script type="module" src="/web/main.tsx"></script>')).toBeUndefined();
});
