import { expect, it } from "vite-plus/test";
import { logEgress } from "../src/egress-log.ts";
import type { EgressLogEntry } from "../src/egress-policy.ts";

const entry: EgressLogEntry = {
  owner: "ada",
  agentId: "a1",
  ts: 1,
  method: "GET",
  scheme: "https",
  host: "registry.npmjs.org",
  path: "/react",
  status: 200,
  allowed: true,
  durationMs: 1,
};

it("leaves out package downloads that went through, and logs failed or denied ones and other hosts", async () => {
  const logged: Array<string> = [];
  const control = {
    recordEgress: async (one: EgressLogEntry) => {
      logged.push(`${one.host} ${one.status}`);
    },
  };
  for (const one of [
    entry,
    { ...entry, host: "files.pythonhosted.org", status: 304 },
    { ...entry, host: "Registry.NPMjs.org" },
    { ...entry, status: 404 },
    { ...entry, host: "pypi.org", status: 403, allowed: false },
    { ...entry, host: "github.com" },
    { ...entry, host: "evil.registry.npmjs.org.example.com" },
  ]) {
    await logEgress(control, one);
  }
  expect(logged).toEqual([
    "registry.npmjs.org 404",
    "pypi.org 403",
    "github.com 200",
    "evil.registry.npmjs.org.example.com 200",
  ]);
});

it("leaves out test copies, Chrome's own calls and static files that went through, and keeps the rest", async () => {
  const logged: Array<string> = [];
  const control = {
    recordEgress: async (one: EgressLogEntry) => {
      logged.push(`${one.method} ${one.host}${one.path} ${one.status}`);
    },
  };
  const copy = "cloud-agents-test-e2e-my8z.example.workers.dev";
  for (const one of [
    { ...entry, host: copy, path: "/agents" },
    { ...entry, host: copy, path: "/ws", status: 101 },
    { ...entry, host: copy, path: "/agents", method: "POST", status: 201 },
    { ...entry, host: "content-autofill.googleapis.com", path: "/v1/pages", method: "POST" },
    { ...entry, host: "tile.openstreetmap.org", path: "/14/15000/9000.png" },
    { ...entry, host: "example.com", path: "/static/app.JS" },
    { ...entry, host: "example.com", path: "/fonts/a.woff2?v=3" },
    {
      ...entry,
      host: "en.wikipedia.org",
      path: "/w/load.php",
      contentType: "text/javascript; charset=utf-8",
    },
    { ...entry, host: "rr5---sn-aigl6ned.gvt1.com", path: "/edgedl/chrome/dict/en-us-10-2.bdic" },
    { ...entry, host: copy, path: "/agents", status: 500 },
    {
      ...entry,
      host: "content-autofill.googleapis.com",
      path: "/v1/pages",
      status: 403,
      allowed: false,
    },
    { ...entry, host: "tile.openstreetmap.org", path: "/14/1/1.png", status: 404 },
    { ...entry, host: "example.com", path: "/upload.png", method: "PUT" },
    { ...entry, host: "example.com", path: "/" },
    { ...entry, host: "example.com", path: "/article.html" },
    { ...entry, host: "en.wikipedia.org", path: "/wiki/Bondi_Beach", contentType: "text/html" },
    { ...entry, host: "my-worker.example.workers.dev", path: "/" },
  ]) {
    await logEgress(control, one);
  }
  expect(logged).toEqual([
    `GET ${copy}/agents 500`,
    "GET content-autofill.googleapis.com/v1/pages 403",
    "GET tile.openstreetmap.org/14/1/1.png 404",
    "PUT example.com/upload.png 200",
    "GET example.com/ 200",
    "GET example.com/article.html 200",
    "GET en.wikipedia.org/wiki/Bondi_Beach 200",
    "GET my-worker.example.workers.dev/ 200",
  ]);
});
