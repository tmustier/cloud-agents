import { expect, it } from "vite-plus/test";
import {
  bulletins,
  changes,
  exploited,
  formatDependabotAlerts,
  isRateLimitedResponse,
  parseHttpResponse,
  shouldAlertRateLimit,
} from "../scripts/security-notices.ts";

it("baselines feed history, but reports existing repository alerts and later fixes", () => {
  expect(changes(undefined, ["old"], true)).toEqual([]);
  expect(changes(undefined, ["unpatched"], false)).toEqual(["unpatched"]);
  expect(changes(["unpatched"], ["fixed"], false)).toEqual(["fixed"]);
  expect(changes(["a", "b"], ["b", "a"], false)).toEqual([]);
  expect(changes(["old"], ["new", "old"], true)).toEqual(["new"]);
});

it("matches active exploitation in either arrival order by exact CVE, not severity", () => {
  const alert =
    "42\tcontainer/requirements.txt\tpackage\tGHSA-id\tCVE-2026-12345\tmedium\tunpatched";
  expect(exploited([alert], ["CVE-2026-1234"])).toEqual([]);
  expect(exploited([], ["CVE-2026-12345"])).toEqual([]);
  expect(exploited([alert], ["CVE-2026-12345"])).toEqual([alert]);
});

it("reads advisory links from RSS and RDF items rather than channel metadata", () => {
  expect(
    bulletins(
      '<link>https://vendor.test</link><item rdf:about="one"><link>https://vendor.test/1</link></item><item><link>https://vendor.test/2</link></item>',
    ),
  ).toEqual(["https://vendor.test/1", "https://vendor.test/2"]);
  expect(() => bulletins("<item></item>")).toThrow();
});

it("parses conditional HTTP headers and formats Dependabot alert rows", () => {
  const notModified = parseHttpResponse(
    'HTTP/1.1 304 Not Modified\r\nEtag: W/"abc"\r\nX-RateLimit-Remaining: 0\r\n\r\n',
  );
  expect(notModified.status).toBe(304);
  expect(notModified.headers["etag"]).toBe('W/"abc"');
  expect(isRateLimitedResponse(notModified, "")).toBe(false);

  const limited = parseHttpResponse(
    'HTTP/1.1 403 Forbidden\r\nX-RateLimit-Remaining: 0\r\n\r\n{"message":"API rate limit exceeded"}',
  );
  expect(isRateLimitedResponse(limited, "")).toBe(true);

  const ok = parseHttpResponse(
    'HTTP/1.1 200 OK\r\nEtag: "xyz"\r\n\r\n[{"number":67,"dependency":{"manifest_path":"container/requirements.txt","package":{"name":"pillow"}},"security_advisory":{"ghsa_id":"GHSA-1","cve_id":null,"updated_at":"2026-12-22T00:00:00Z"},"security_vulnerability":{"severity":"medium","first_patched_version":null}}]',
  );
  expect(formatDependabotAlerts(ok.body)).toEqual([
    "67\tcontainer/requirements.txt\tpillow\tGHSA-1\tnone\tmedium\tunpatched\t2026-12-22T00:00:00Z",
  ]);
});

it("suppresses brief rate-limit noise until it lasts past the grace window", () => {
  const start = 1_700_000_000_000;
  expect(shouldAlertRateLimit(undefined, start)).toBe(false);
  expect(shouldAlertRateLimit(start, start + 60 * 60 * 1000)).toBe(false);
  expect(shouldAlertRateLimit(start, start + 2 * 60 * 60 * 1000)).toBe(true);
});
