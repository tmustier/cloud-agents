import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vite-plus/test";
import { guestSkills } from "../scripts/guest-skills.ts";
import { ensureGuestRuntime } from "../src/remote-skills.ts";
import browser from "../src/browser-parts.json";
import type { MachineProcess, ProcessOptions } from "../src/sandbox-machine.ts";
import { fake } from "./node-worker.ts";

it("repairs stale and missing guest files on a new connection without fetching Chrome or resending a current runtime", async () => {
  const root = mkdtempSync(join(tmpdir(), "remote-skills-"));
  const path = (name: string) => join(root, name);
  const read = (name: string) => readFileSync(path(name), "utf8");
  try {
    mkdirSync(path("source/skills/test"), { recursive: true });
    mkdirSync(path("source/desktop"));
    writeFileSync(path("source/desktop/chrome-policy.json"), '{"BrowserSignin":0}');
    const bundle = (text: string) => {
      writeFileSync(path("source/skills/test/SKILL.md"), text);
      const archive = guestSkills(path("source"), true);
      return {
        digest: archive.sha256,
        archive: vi.fn(() => new Response(Buffer.from(archive.base64, "base64"))),
      };
    };
    const first = bundle("First");
    const second = bundle("Updated");
    const run = async (argv: Array<string>, { stdin }: ProcessOptions) => {
      const [command, flags, script, ...rest] = argv;
      if (!command || !flags || !script || stdin === "pipe") {
        throw new Error("Unexpected runtime command");
      }
      if (stdin) {
        expect(rest.pop()).toBe("/");
        rest.push(root);
      }
      const result = spawnSync(
        command,
        [flags, script.replaceAll(/(?<!\w)\/(opt|usr|etc)\b/g, `${root}/$1`), ...rest],
        { input: stdin ? Buffer.from(await new Response(stdin).arrayBuffer()) : undefined },
      );
      return fake<MachineProcess>({
        output: async () => ({ exitCode: result.status, stderr: result.stderr }),
      });
    };
    const stamp = "opt/skills/.runtime-version";
    const skill = "opt/skills/test/SKILL.md";
    await ensureGuestRuntime(run, first);
    expect(read(skill)).toBe("First");
    expect(read(stamp).trim()).toBe(first.digest);
    expect(read("usr/bin/chromium")).toContain("ensure-guest-browser");
    expect(read("usr/local/bin/agent-browser")).toContain("AGENT_BROWSER_PROXY");
    expect(read("usr/local/libexec/guest-browser-parts").trim().split("\n")).toEqual([
      browser.sha256,
      ...browser.parts.map((part) => part.sha256),
    ]);
    expect(read("etc/opt/chrome/policies/managed/cloud-agents.json")).toBe('{"BrowserSignin":0}');
    await ensureGuestRuntime(run, first);
    expect(first.archive).toHaveBeenCalledTimes(1);
    await expect(ensureGuestRuntime(run, { ...second, archive: first.archive })).rejects.toThrow(
      "checksum",
    );
    expect(read(stamp).trim()).toBe(first.digest);
    expect(read(skill)).toBe("First");
    await ensureGuestRuntime(run, second);
    expect(read(stamp).trim()).toBe(second.digest);
    expect(read(skill)).toBe("Updated");
    for (const missing of [
      skill,
      "usr/bin/google-chrome",
      "usr/local/bin/agent-browser",
      "usr/local/libexec/guest-browser-parts",
      stamp,
    ]) {
      rmSync(path(missing));
      await ensureGuestRuntime(run, second);
      expect(existsSync(path(missing))).toBe(true);
    }
    expect(second.archive).toHaveBeenCalledTimes(6);
    expect(existsSync(path("opt/remote-browser"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
