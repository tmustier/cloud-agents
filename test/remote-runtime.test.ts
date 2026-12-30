import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { RUNTIME_ASSETS, RUNTIME_PACKAGES } from "../src/remote-runtime";

test("guest payload matches the container's Node archive and Pillow wheel pins", () => {
  const dockerfile = readFileSync("container/Dockerfile", "utf8");
  const requirements = readFileSync("container/requirements.txt", "utf8");
  const node = RUNTIME_PACKAGES.find(({ name }) => name === "node.tar.xz");
  const pillow = RUNTIME_PACKAGES.find(({ name }) => name === "pillow.whl");
  expect(node).toBeDefined();
  expect(pillow).toBeDefined();
  expect(dockerfile).toContain(node?.url);
  expect(dockerfile).toContain(node?.sha256);
  expect(requirements).toContain(pillow?.sha256);
});

test("the guest can stage every package from Worker assets", () => {
  for (const { name, size } of RUNTIME_PACKAGES) {
    const parts = RUNTIME_ASSETS.filter(({ archive }) => archive === name);
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(size);
    for (const part of parts) {
      expect(part.size).toBeLessThanOrEqual(25 * 1024 * 1024);
    }
  }
});
