import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../src/parse";

const root = resolve(import.meta.dirname, "..");

type BloodVersionManifest = {
  version: string;
  commit: string;
  tarballUrl: string;
  tarballSha256: string;
};

function readManifest(): BloodVersionManifest {
  const raw = parseJsonObject(readFileSync(resolve(root, "blood-version.json"), "utf8"));
  const version = raw["version"];
  const commit = raw["commit"];
  const tarballs = raw["tarballs"];
  if (typeof version !== "string" || typeof commit !== "string" || !isJsonObject(tarballs)) {
    throw new Error("Invalid blood-version.json structure");
  }
  const linux = tarballs["linux_x86_64"];
  if (!isJsonObject(linux)) {
    throw new Error("Missing tarballs.linux_x86_64 in blood-version.json");
  }
  const tarballUrl = linux["url"];
  const tarballSha256 = linux["sha256"];
  if (typeof tarballUrl !== "string" || typeof tarballSha256 !== "string") {
    throw new Error("Invalid tarballs.linux_x86_64 entry in blood-version.json");
  }
  return { version, commit, tarballUrl, tarballSha256 };
}

function hasWasmCompile(
  value: unknown,
): value is { compile: (bytes: Uint8Array) => Promise<WebAssembly.Module> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "compile" in value &&
    typeof value.compile === "function"
  );
}

describe("Blood toolchain version pinning", () => {
  it("defines valid pinned metadata in blood-version.json", () => {
    const manifest = readManifest();
    expect(manifest.version).toMatch(/^v\d+\.\d+\.\d+/);
    expect(manifest.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.tarballUrl).toBe(
      `https://github.com/anomalyco/blood/releases/download/${manifest.version}/blood-${manifest.version.slice(1)}-linux-x86_64.tar.gz`,
    );
    expect(manifest.tarballSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches container/Dockerfile version, commit, URL, and sha256", () => {
    const manifest = readManifest();
    const dockerfile = readFileSync(resolve(root, "container/Dockerfile"), "utf8");
    expect(dockerfile).toContain(manifest.tarballUrl);
    expect(dockerfile).toContain(`${manifest.tarballSha256}  /tmp/blood.tar.gz`);
    expect(dockerfile).toContain(
      `--branch ${manifest.version} https://github.com/anomalyco/blood.git`,
    );
    expect(dockerfile).toContain(
      `test "$(git -C /src/blood-bins/blood-repo rev-parse HEAD)" = ${manifest.commit}`,
    );
  });

  it("matches all Blood READMEs", () => {
    const manifest = readManifest();
    const readmes = [
      { path: "web/fast-render/README.md", hasCommit: false },
      { path: "web/terminal/vt-blood/README.md", hasCommit: true },
      { path: "container/blood/README.md", hasCommit: false },
    ];
    for (const { path, hasCommit } of readmes) {
      const content = readFileSync(resolve(root, path), "utf8");
      const mentioned = [...content.matchAll(/`(v\d+\.\d+\.\d+[^`]*)`/g)].map((m) => m[1]);
      expect(mentioned.length, path).toBeGreaterThan(0);
      for (const ver of mentioned) {
        expect(ver, path).toBe(manifest.version);
      }
      if (hasCommit) {
        expect(content, path).toContain(manifest.commit);
      }
    }
  });

  it("ships zero-import valid Wasm artifacts", async () => {
    const wasm: unknown = WebAssembly;
    expect(hasWasmCompile(wasm)).toBe(true);
    if (!hasWasmCompile(wasm)) {
      return;
    }
    for (const rel of ["web/fast-render/fast_render.wasm", "web/terminal/ghosttyvt.wasm"]) {
      const bytes = readFileSync(resolve(root, rel));
      expect(WebAssembly.validate(bytes), rel).toBe(true);
      const mod = await wasm.compile(bytes);
      expect(WebAssembly.Module.imports(mod), rel).toEqual([]);
      expect(WebAssembly.Module.exports(mod).length, rel).toBeGreaterThan(0);
    }
  });
});
