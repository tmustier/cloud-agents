import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { fc } from "./property";

it.runIf(process.platform === "linux")(
  "runs kb with unchanged arguments only after a whole mount, retrying a lost store or marker",
  async () => {
    const script = readFileSync("container/kb", "utf8")
      .replaceAll("/run/kb-", "kb-")
      .replaceAll("/opt/kb/", "./");
    const step = fc.record({
      lose: fc.constantFrom("neither", "marker", "store", "both"),
      download: fc.constantFrom("failed", "ready", "short"),
      args: fc.array(
        fc.oneof(fc.string(), fc.constantFrom("", "--help", "a b", "\n", "🦊", "$HOME")),
      ),
    });
    await fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 5 }), (steps) => {
        const cwd = mkdtempSync(join(tmpdir(), "kb-"));
        const revision = join(cwd, "store/REVISION");
        const mounted = join(cwd, "kb-mounted");
        const requests = join(cwd, "requests");
        try {
          mkdirSync(join(cwd, "store/scripts/kb"), { recursive: true });
          writeFileSync(
            join(cwd, "store/scripts/kb/kb"),
            "import json, sys\nprint(json.dumps(sys.argv[1:]))\n",
          );
          writeFileSync(
            join(cwd, "curl"),
            `#!/bin/sh
printf x >> requests
case "$DOWNLOAD" in
  ready) touch store/REVISION; echo 204;;
  short) echo 204;;
  *) echo 503;;
esac\n`,
            { mode: 0o755 },
          );
          writeFileSync(requests, "");
          writeFileSync(join(cwd, "kb-on-demand"), "");
          writeFileSync(join(cwd, ".failed"), "not ready");
          writeFileSync(mounted, "");
          writeFileSync(revision, "one");
          let downloads = "";
          for (const { lose, download, args } of steps) {
            if (lose === "marker" || lose === "both") {
              rmSync(mounted, { force: true });
            }
            if (lose === "store" || lose === "both") {
              rmSync(revision, { force: true });
            }
            const needed = !existsSync(revision) || !existsSync(mounted);
            const loaded =
              !needed || download === "ready" || (download === "short" && existsSync(revision));
            const result = spawnSync("sh", ["-c", script, "kb", ...args], {
              cwd,
              env: { PATH: `${cwd}:${process.env["PATH"]}`, DOWNLOAD: download },
              encoding: "utf8",
            });
            if (needed) {
              downloads += "x";
            }
            expect(readFileSync(requests, "utf8")).toBe(downloads);
            expect(result.status).toBe(loaded ? 0 : 1);
            if (loaded) {
              expect(JSON.parse(result.stdout)).toEqual(args);
              expect(existsSync(mounted)).toBe(true);
            } else {
              expect(result.stdout).toBe("");
            }
          }
        } finally {
          rmSync(cwd, { recursive: true, force: true });
        }
      }),
      { numRuns: 8 },
    );
  },
);

it.runIf(process.platform === "linux")(
  "closes just the tabs a named session opened, even if its daemon died while showing someone else's tab",
  async () => {
    const action = fc.constantFrom(
      "open",
      "tab new",
      "tab original",
      "tab another",
      "screenshot",
      "close",
      "kill",
    );
    await fc.assert(
      fc.property(fc.array(action, { minLength: 1, maxLength: 25, size: "max" }), (actions) => {
        const remaining = execFileSync("python3", ["-I", "test/sandbox-tab-fixture.py"], {
          input: JSON.stringify([...actions, "close"]),
          encoding: "utf8",
        });
        expect(JSON.parse(remaining)).toEqual(["another", "original"]);
      }),
      { numRuns: 8 },
    );
  },
);
