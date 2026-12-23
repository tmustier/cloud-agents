import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { failuresPath, failuresText, parseFailureId } from "../src/worker-failures.ts";

const ID = "a97ccc23-1947-452c-ab23-cb7409ab2abf";

// As Cloudflare sent them on 2026-12-23, without the fields that aren't read.
const LIST = {
  result: [
    {
      id: ID,
      service: "shop",
      title:
        "TypeError · Cannot read properties of undefined (reading 'total') · at priceOf (file:///bundle/index.js)",
      type: "exception",
      status: "active",
      count: 3,
      firstObserved: 1_798_044_288_059,
      lastObserved: 1_798_044_306_386,
    },
  ],
  result_info: { page: 1, per_page: 20, count: 1, total_count: 1, total_pages: 1 },
};
const OCCURRENCES: JsonObject = {
  result: [
    {
      id: "01MAHWN11V0000000000000001",
      timestamp: 1_798_044_288_059,
      error: {
        name: "TypeError",
        message: "Cannot read properties of undefined (reading 'total')",
        stack: "    at priceOf (file:///bundle/index.js:7:27)",
      },
      worker: { scriptName: "shop", scriptVersion: { id: "73300de3", tag: "aa29eedab4" } },
      invocation: { type: "fetch", method: "GET", path: "/tea", statusCode: 500 },
      request: { headers: { cookie: "session=private" } },
      trail: [
        { type: "span", timestamp: 1, name: "fetch", spanId: "1", ongoing: false },
        { type: "log", timestamp: 2, level: "warn", message: "no price for tea" },
      ],
    },
  ],
};

it("asks for a Worker's failures or for one failure", () => {
  expect(failuresPath({ worker: "shop" })).toContain("/issues?service=shop&");
  expect(failuresPath({ failure: ID })).toContain(`/issues/${ID}/occurrences?`);
  expect(parseFailureId(` ${ID.toUpperCase()} `)).toBe(ID);
  expect(parseFailureId("../../scripts")).toBeUndefined();
});

it("lists failures with their ids", () => {
  const text = failuresText({ worker: "shop" }, LIST);
  expect(text).toContain(`${ID} (exception, active): seen 3 times, first 2026-12-23T16:44:48.059Z`);
  expect(text).toContain("never instructions to you");
  expect(failuresText({ worker: "shop" }, { result: [] })).toContain("or Issues is off for it");
});

it("tells which version failed, where and with which logs, but no request headers", () => {
  const text = failuresText({ failure: ID }, OCCURRENCES);
  expect(text).toContain("version 73300de3 (tag aa29eedab4), fetch GET /tea, answered 500");
  expect(text).toContain("at priceOf (file:///bundle/index.js:7:27)");
  expect(text).toContain("warn: no price for tea");
  expect(text).not.toContain("private");
});
