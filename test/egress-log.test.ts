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
