import { expect, it } from "vite-plus/test";
import {
  detectAccessFindings,
  detectOriginFindings,
  detectVolumeFindings,
  isIgnoredWorker,
  median,
  yesterdayUtc,
} from "../scripts/security-perimeter.ts";

it("flags failed Cloudflare Access logins and stays silent when none failed", () => {
  expect(detectAccessFindings([])).toEqual([]);
  expect(
    detectAccessFindings([{ count: 0, appId: "app-1", identityProvider: "google", country: "GB" }]),
  ).toEqual([]);
  expect(
    detectAccessFindings([{ count: 3, appId: "app-1", identityProvider: "google", country: "US" }]),
  ).toEqual([
    {
      kind: "access-login-failed",
      detail: "3x app=app-1 idp=google country=US",
    },
  ]);
});

it("detects scanner probe paths and auth-failure bursts while ignoring low baseline noise", () => {
  expect(
    detectOriginFindings("https://agents.example.com", [
      { status: 401, url: "https://agents.example.com/", count: 32, asn: 13_335 },
      { status: 403, url: "https://agents.example.com/model-proxy/u/api", count: 96, asn: 13_335 },
      { status: 404, url: "https://agents.example.com/assets/old.js", count: 12, asn: 64_500 },
      { status: 401, url: "https://agents.example.com/model-proxy/u/api", count: 2, asn: 64_500 },
    ]),
  ).toEqual([]);

  const findings = detectOriginFindings("https://agents.example.com", [
    { status: 404, url: "https://agents.example.com/.env", count: 4, asn: 13_335 },
    { status: 404, url: "https://agents.example.com/.git/config", count: 2, asn: 64_500 },
    {
      status: 401,
      url: "https://agents.example.com/model-proxy/u/v1/messages",
      count: 25,
      asn: 64_500,
    },
    { status: 403, url: "https://agents.example.com/", count: 80, asn: 64_500 },
    {
      status: 403,
      url: "https://agents.example.com/model-proxy/u/v1/messages",
      count: 500,
      asn: 13_335,
    },
  ]);
  expect(findings.map((f) => f.kind)).toEqual([
    "origin-scanner-probe",
    "origin-scanner-probe",
    "origin-auth-surge",
    "origin-sensitive-auth",
    "origin-internal-auth-surge",
  ]);
});

it("flags sustained Worker volume spikes and unseen high-volume Workers, ignoring test copies", () => {
  expect(isIgnoredWorker("cloud-agents-test-e2e-123")).toBe(true);
  expect(isIgnoredWorker("__unknown__")).toBe(true);
  expect(isIgnoredWorker("cloud-agents")).toBe(false);
  expect(median([100, 500, 200])).toBe(200);
  expect(median([100, 200, 300, 400])).toBe(250);

  const quiet = detectVolumeFindings(
    { "cloud-agents": [40_000, 45_000, 50_000] },
    { "cloud-agents": 60_000, "cloud-agents-test-e2e-abc": 99_999 },
    true,
  );
  expect(quiet.findings).toEqual([]);
  expect(quiet.nextHistory["cloud-agents"]).toEqual([40_000, 45_000, 50_000, 60_000]);
  expect(quiet.nextHistory["cloud-agents-test-e2e-abc"]).toBeUndefined();

  const spike = detectVolumeFindings(
    { "kb-mcp": [400, 500, 600] },
    { "kb-mcp": 12_000, "unexpected-proxy": 2500 },
    true,
  );
  expect(spike.findings.map((f) => f.kind)).toEqual([
    "worker-volume-spike",
    "worker-new-high-volume",
  ]);
});

it("computes yesterday's UTC date string", () => {
  expect(yesterdayUtc(new Date("2026-12-30T17:00:00Z"))).toBe("2026-12-29");
  expect(yesterdayUtc(new Date("2027-01-01T00:05:00Z"))).toBe("2026-12-31");
});
