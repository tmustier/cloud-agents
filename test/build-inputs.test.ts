import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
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

it("fails the speech image build on a bad download even when the last model is valid", () => {
  const dockerfile = readFileSync(
    resolve(import.meta.dirname, "../container-speech/Dockerfile"),
    "utf8",
  );
  const command = dockerfile
    .replaceAll("\\\n", "")
    .split("\n")
    .find((line) => line.startsWith("RUN ") && line.includes("/tmp/models.txt"));
  if (!command) {
    throw new Error("Missing model installation step");
  }
  const dir = mkdtempSync(resolve(tmpdir(), "speech-"));
  try {
    const model = resolve(dir, "model");
    writeFileSync(model, "model");
    const url = pathToFileURL(model).href;
    const sha = createHash("sha256").update("model").digest("hex");
    const run = (first: string) => {
      writeFileSync(resolve(dir, "models.txt"), `${first}\n${sha} last ${url}\n`);
      return spawnSync(
        "/bin/sh",
        [
          "-c",
          command
            .slice(4)
            .replaceAll("/opt/pi-speech/models", '"$root/models"')
            .replaceAll("/tmp/models.txt", '"$root/models.txt"'),
        ],
        { cwd: dir, env: { ...process.env, root: dir }, encoding: "utf8" },
      );
    };
    const valid = run(`${sha} first ${url}`);
    expect(valid.status, valid.stderr).toBe(0);
    expect(run(`${"0".repeat(64)} first ${url}`).status).toBeGreaterThan(0);
    expect(run(`${sha} first ${url}.missing`).status).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
