import { expect, it } from "vite-plus/test";
import { parseUsage } from "../src/sandbox-usage.ts";

it("reads the memory programs held apart from the file cache, and the disk used", () => {
  expect(parseUsage("peak 900\nanon 300\nfile 5000\noom 1\ndisk 4480270336\n")).toEqual({
    peakAnon: 900,
    anon: 300,
    file: 5000,
    oomKills: 1,
    diskUsed: 4_480_270_336,
  });
});

it("takes the memory held now as the peak while the sampler has not written one", () => {
  expect(parseUsage("peak 0\nanon 300\n")).toMatchObject({
    peakAnon: 300,
    oomKills: 0,
    diskUsed: 0,
  });
});
