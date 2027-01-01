import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vite-plus/test";

it("deletes a named copy in either order and rejects ambiguous arguments before deploy", () => {
  const cwd = mkdtempSync(join(tmpdir(), "test-copy-"));
  try {
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(join(cwd, "node_modules/.bin"), { recursive: true });
    for (const script of ["test-copy.sh", "test-cloudflare.sh"]) {
      copyFileSync(`scripts/${script}`, join(cwd, "scripts", script));
    }
    writeFileSync(join(cwd, "node_modules/.bin/cf"), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    const run = (...args: Array<string>) =>
      spawnSync("bash", ["scripts/test-copy.sh", ...args], {
        cwd,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"],
          CLOUDFLARE_ACCOUNT_ID: "account",
          CLOUDFLARE_API_TOKEN: "token",
        },
      });
    for (const args of [
      ["demo", "--delete"],
      ["--delete", "demo"],
    ]) {
      const result = run(...args);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe(
        "workers delete cloud-agents-test-demo --delete-containers --force",
      );
    }
    for (const args of [["--delete"], ["demo", "--delet"], ["-demo"], ["demo", "other"]]) {
      expect(run(...args).status).toBe(2);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("runs the preview and suite with the managed account, and stops before deploy for a missing or mismatched grant", () => {
  const cwd = mkdtempSync(join(tmpdir(), "managed-"));
  const account = "a".repeat(32);
  const bin = join(cwd, "node_modules/.bin");
  const executable = (file: string, body: string) =>
    writeFileSync(join(cwd, file), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
  try {
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(join(cwd, "src"));
    copyFileSync("src/egress-policy.ts", join(cwd, "src/egress-policy.ts"));
    for (const file of [
      "test-copy.sh",
      "test-e2e.sh",
      "test-cloudflare.sh",
      "test-account.mjs",
      "live-settings.mjs",
    ]) {
      copyFileSync(`scripts/${file}`, join(cwd, "scripts", file));
    }
    writeFileSync(
      join(cwd, "mock.mjs"),
      `
      globalThis.fetch = async (url, options) => {
        if (options.headers.authorization !== "Bearer set-by-cloud-agents") throw Error("Wrong login");
        if (process.env.DENIED) return new Response("upstream-secret", {status:403});
        const result = {
          "/accounts": [{id: "${account}"}],
          "/accounts/${account}/workers/scripts/cloud-agents/settings": {bindings: [{type:"plain_text",name:"OWNER",text:"ada"}]},
          "/accounts/${account}/workers/domains?service=cloud-agents": [],
        }[url.replace("https://api.cloudflare.com/client/v4", "")];
        if (!result) throw Error("Unexpected URL");
        return Response.json({success:true, result});
      };
    `,
    );
    executable("node_modules/.bin/wrangler", "echo 'Not logged in' >&2; exit 1");
    executable("node_modules/.bin/curl", `echo '{"result":{"subdomain":"preview"}}'`);
    const check = `test "$CLOUDFLARE_API_TOKEN" = set-by-cloud-agents && test "$CLOUDFLARE_ACCOUNT_ID" = ${account} || exit 1`;
    executable("scripts/images.sh", `${check}\necho "images looked up"`);
    executable("scripts/deploy.sh", `${check}\necho "deployed $CLOUD_AGENTS_WORKER"`);
    executable("node_modules/.bin/vp", `${check}\necho "suite owner $CLOUD_AGENTS_OWNER"`);
    const run = (script: string, extra: Record<string, string> = {}) =>
      spawnSync("bash", [`scripts/${script}`, "demo"], {
        cwd,
        encoding: "utf8",
        env: {
          GH_TOKEN: "added-by-egress",
          PATH: `${bin}:${process.env["PATH"]}`,
          NODE_OPTIONS: "--import=./mock.mjs",
          ...extra,
        },
      });
    const local = run("test-copy.sh", { GH_TOKEN: "" });
    expect(local.status).not.toBe(0);
    expect(local.stderr).toContain("Outside a cloud sandbox");
    expect(local.stdout).toBe("");
    const preview = run("test-copy.sh");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("deployed cloud-agents-test-demo");
    expect(preview.stdout).toContain("https://cloud-agents-test-demo.preview.workers.dev");
    expect(preview.stdout).toContain("test_copy_login");
    const suite = run("test-e2e.sh");
    expect(suite.status, suite.stderr).toBe(0);
    expect(suite.stdout).toBe("images looked up\nsuite owner ada\n");
    executable("scripts/images.sh", "exit 1");
    const withoutImages = run("test-e2e.sh");
    expect(withoutImages.status).toBe(1);
    expect(withoutImages.stdout).toBe("");
    executable("scripts/images.sh", "true");
    writeFileSync(join(cwd, ".env"), `CLOUDFLARE_ACCOUNT_ID=${account}\nCLOUD_AGENTS_OWNER=ada\n`);
    for (const script of ["test-copy.sh", "test-e2e.sh"]) {
      const configured = run(script);
      expect(configured.status, configured.stderr).toBe(0);
      const denied = run(script, { DENIED: "1" });
      expect(denied.status).not.toBe(0);
      expect(denied.stderr).toContain(
        "Sandbox deploy login: Listing Cloudflare accounts failed (HTTP 403)",
      );
      expect(denied.stderr).not.toMatch(/upstream-secret|SyntaxError|Not logged in/);
      expect(denied.stdout).toBe("");
    }
    writeFileSync(join(cwd, ".env"), `CLOUDFLARE_ACCOUNT_ID=${"b".repeat(32)}\n`);
    const mismatch = run("test-copy.sh");
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toContain("configured Cloudflare account is not available");
    expect(mismatch.stdout).toBe("");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
