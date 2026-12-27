import { expect, it } from "vite-plus/test";
import { bulletins, changes, exploited } from "../scripts/security-notices.ts";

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
