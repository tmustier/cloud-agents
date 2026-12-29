import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { takeCopy } from "./e2e-copy.ts";

describe("the test copy of a live run", () => {
  const roots: Array<string> = [];
  const checkout = () => {
    const root = mkdtempSync(join(tmpdir(), "e2e-copy-"));
    roots.push(root);
    return root;
  };
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps a new copy and takes it again in the next run", () => {
    const root = checkout();
    const first = takeCopy(root, false);
    expect(first).toMatchObject({
      kept: true,
      worker: expect.stringMatching(/^cloud-agents-test-e2e-/),
    });
    expect(readFileSync(first.secretsFile, "utf8")).toMatch(/^API_TOKEN=\w+\nPROFILE_KEY=\w+\n$/);
    first.release();
    const next = takeCopy(root, false);
    expect(next).toMatchObject({ worker: first.worker, apiToken: first.apiToken, kept: true });
    next.release();
  });

  it("takes another copy while a run here holds the first", () => {
    const root = checkout();
    const first = takeCopy(root, false);
    const second = takeCopy(root, false);
    expect(second.worker).not.toBe(first.worker);
    first.release();
    second.release();
  });

  it("takes a copy over from a run that ended without letting go", () => {
    const root = checkout();
    const first = takeCopy(root, false);
    const name = first.worker.replace("cloud-agents-test-", "");
    // No process has this number.
    writeFileSync(join(root, ".wrangler", "e2e-locks", name), "999999999");
    expect(takeCopy(root, false).worker).toBe(first.worker);
  });

  it("deploys a copy for one run alone when asked for a fresh one", () => {
    const root = checkout();
    const fresh = takeCopy(root, true);
    expect(fresh).toMatchObject({ kept: false, worker: expect.not.stringContaining("e2e-") });
    expect(existsSync(fresh.secretsFile)).toBe(true);
    fresh.release();
    expect(existsSync(fresh.secretsFile)).toBe(false);
  });
});
