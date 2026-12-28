import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../src/parse";

for (const project of [".", "clients/pi-roam", "container", "container-jobs"]) {
  const read = (file: string) =>
    readFileSync(resolve(import.meta.dirname, "..", project, file), "utf8");

  it(`installs ${project} without lifecycle scripts, including npm clean-install`, () => {
    const scripts = read(".npmrc")
      .split("\n")
      .filter((line) => /^\s*ignore-scripts\s*=/.test(line));
    expect(scripts).toEqual(["ignore-scripts=true"]);
  });

  it(`locks every npm dependency in ${project} to an integrity-checked registry artifact`, () => {
    const packages = parseJsonObject(read("package-lock.json"))["packages"];
    if (!isJsonObject(packages)) {
      throw new Error("Expected a lockfile with packages");
    }
    const dependencies = Object.entries(packages).filter(([name]) => name !== "");
    expect(dependencies.length).toBeGreaterThan(0);
    for (const [name, pkg] of dependencies) {
      if (!isJsonObject(pkg)) {
        throw new Error(`Invalid lock entry for ${name}`);
      }
      expect(pkg["resolved"], name).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(pkg["integrity"], name).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    }
  });
}

for (const image of ["container", "container-jobs"]) {
  it(`pins the base images and verifies installed tools in ${image}`, () => {
    const dockerfile = readFileSync(
      resolve(import.meta.dirname, "..", image, "Dockerfile"),
      "utf8",
    );
    const bases = dockerfile.match(/^FROM .+$/gm) ?? [];
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) {
      expect(base).toMatch(/@sha256:[0-9a-f]{64}(?: AS \w+)?$/);
    }
    expect(dockerfile).toMatch(/npm ci .*--ignore-scripts/);
    expect(dockerfile).toMatch(/pip install .*--require-hashes/);
  });
}

it("pins the base image and verifies hashes in container-speech", () => {
  const dockerfile = readFileSync(
    resolve(import.meta.dirname, "..", "container-speech", "Dockerfile"),
    "utf8",
  );
  const bases = dockerfile.match(/^FROM .+$/gm) ?? [];
  expect(bases.length).toBeGreaterThan(0);
  for (const base of bases) {
    expect(base).toMatch(/@sha256:[0-9a-f]{64}(?: AS \w+)?$/);
  }
  expect(dockerfile).toMatch(/sha256sum -c/);
});
