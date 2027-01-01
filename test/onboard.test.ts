import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  runDeploy,
  runDoctor,
  runInit,
  runModels,
  validateKeyProvider,
  validateLoginProvider,
  validateOwnerHandle,
} from "../cli/onboard.ts";
import type { ExecResult, OnboardDeps } from "../cli/onboard.ts";
import { pluginOptions } from "../offline/config.ts";
import { normalizeAccessTeamDomain as normalizeForDeployment } from "../scripts/access-domain.ts";
import { accessSettings, normalizeAccessTeamDomain } from "../src/access.ts";
import { cli } from "./clients-cli.ts";

const tempDirs: Array<string> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("owner and access domain validation", () => {
  it("enforces full src/auth.ts owner rules", () => {
    expect(validateOwnerHandle("alice")).toBe("alice");
    expect(validateOwnerHandle("bob.smith_2-dev")).toBe("bob.smith_2-dev");
    expect(validateOwnerHandle("a".repeat(32))).toBe("a".repeat(32));

    for (const invalid of [
      "owner",
      "admin",
      "control",
      "directory",
      "system",
      "default",
      "Alice",
      " alice",
      "alice ",
      "-alice",
      ".alice",
      "alice/bob",
      "a".repeat(33),
      "",
    ]) {
      expect(() => validateOwnerHandle(invalid), invalid).toThrow();
    }
  });

  it("gives the Worker the team domain that the deployment settings give it", () => {
    for (const raw of [
      "myteam.cloudflareaccess.com",
      "https://myteam.cloudflareaccess.com/",
      "  HTTP://myteam.cloudflareaccess.com///  ",
      "",
    ]) {
      expect(normalizeAccessTeamDomain(raw)).toBe(normalizeForDeployment(raw));
    }
  });

  it("normalizes accidental scheme and trailing slashes on ACCESS_TEAM_DOMAIN", () => {
    expect(normalizeAccessTeamDomain("https://myteam.cloudflareaccess.com/")).toBe(
      "myteam.cloudflareaccess.com",
    );
    expect(normalizeAccessTeamDomain("  HTTP://myteam.cloudflareaccess.com///  ")).toBe(
      "myteam.cloudflareaccess.com",
    );
    const settings = accessSettings({
      teamDomain: "https://myteam.cloudflareaccess.com/",
      audience: "aud-123",
      emails: "Ada@Example.com",
    });
    expect(settings).toEqual({
      teamDomain: "myteam.cloudflareaccess.com",
      audience: "aud-123",
      emails: new Set(["ada@example.com"]),
    });
  });
});

describe("cloud-agents doctor", () => {
  it("reports green preflight and prints zero secret bytes", async () => {
    const cwd = makeTempDir("doctor-ok-");
    const configDir = makeTempDir("doctor-cfg-");
    mkdirSync(join(cwd, "node_modules"));
    writeFileSync(join(cwd, ".node-version"), "26.15.1\n");
    writeFileSync(
      join(cwd, ".env"),
      "CLOUDFLARE_ACCOUNT_ID=acct123\nCLOUD_AGENTS_OWNER=alice\nKNOWLEDGE_BASE=off\n",
    );
    const apiToken = "f".repeat(64);
    const wranglerToken = "wrangler-oauth-secret-value-999999";
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({ url: "https://cloud-agents.demo.workers.dev", token: apiToken }),
      { mode: 0o600 },
    );
    chmodSync(join(configDir, "config.json"), 0o600);

    const out: Array<string> = [];
    const err: Array<string> = [];
    const report = await runDoctor(["--json"], {
      cwd,
      configDir,
      env: {},
      nodeVersion: "26.15.1",
      arch: "x64",
      platform: "linux",
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      exec: (file, args): ExecResult => {
        if (file === "docker" && args[0] === "info") {
          return {
            status: 0,
            stdout: JSON.stringify({ Architecture: "x86_64", Driver: "overlay2" }),
            stderr: "",
          };
        }
        if (file.endsWith("wrangler") && args[0] === "auth") {
          return { status: 0, stdout: JSON.stringify({ token: wranglerToken }), stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected" };
      },
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/accounts")) {
          return Response.json({ success: true, result: [{ id: "acct123", name: "Dedicated" }] });
        }
        if (url.endsWith("/workers/subdomain")) {
          return Response.json({ success: true, result: { subdomain: "demo" } });
        }
        if (url.endsWith("/r2/buckets")) {
          return Response.json({ success: true, result: { buckets: [] } });
        }
        if (url.endsWith("/containers/applications")) {
          return Response.json({ success: true, result: [] });
        }
        if (url.endsWith("/whoami")) {
          return Response.json({ owner: "alice", role: "admin" });
        }
        if (url.endsWith("/models")) {
          return Response.json({ models: [{ id: "anthropic/claude-opus-5-5" }] });
        }
        if (url.endsWith("/revision")) {
          return Response.json({ worker: "abc1234567" });
        }
        if (url.endsWith("/credentials")) {
          return Response.json([{ provider: "anthropic", type: "api_key" }]);
        }
        return new Response("not found", { status: 404 });
      },
    });

    expect(report.ok).toBe(true);
    expect(report.checks.cloudflare?.workersDevSubdomain).toBe("demo");
    expect(report.checks.cloudflare?.r2Enabled).toBe(true);
    expect(report.checks.cloudflare?.containersReady).toBe(true);
    expect(report.checks.deployment?.modelCount).toBe(1);
    const combined = [...out, ...err].join("\n");
    const parsedJson: unknown = JSON.parse(out.join("\n"));
    expect(parsedJson).toBeTypeOf("object");
    expect(combined).not.toContain(apiToken);
    expect(combined).not.toContain(wranglerToken);
  });

  it("surfaces Node, containerd snapshotter, amd64, Cloudflare readiness, and .env issues with dashboard URLs", async () => {
    const cwd = makeTempDir("doctor-issues-");
    const configDir = makeTempDir("doctor-issues-cfg-");
    writeFileSync(join(cwd, ".node-version"), "26.15.1\n");
    writeFileSync(
      join(cwd, ".env"),
      [
        "CLOUDFLARE_ACCOUNT_ID=acct999",
        "CLOUD_AGENTS_OWNER=default",
        "ACCESS_TEAM_DOMAIN=https://team.cloudflareaccess.com/",
      ].join("\n"),
    );

    const out: Array<string> = [];
    const report = await runDoctor([], {
      cwd,
      configDir,
      env: { CLOUDFLARE_API_TOKEN: "ambient-secret-token-xyz" },
      nodeVersion: "22.14.0",
      arch: "arm64",
      platform: "darwin",
      stdout: (line) => out.push(line),
      exec: (file, args): ExecResult => {
        if (file === "docker" && args[0] === "info") {
          return {
            status: 0,
            stdout: JSON.stringify({
              Architecture: "aarch64",
              Driver: "overlayfs",
              DriverStatus: [["driver-type", "io.containerd.snapshotter.v1"]],
            }),
            stderr: "",
          };
        }
        if (file === "docker" && args[0] === "buildx") {
          return { status: 0, stdout: "default * docker linux/arm64", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/accounts")) {
          return Response.json({ success: true, result: [{ id: "acct999", name: "Fresh" }] });
        }
        if (url.endsWith("/workers/subdomain")) {
          return Response.json({ success: false, errors: [{ code: 10_007 }] }, { status: 404 });
        }
        if (url.endsWith("/r2/buckets")) {
          return Response.json(
            { success: false, errors: [{ code: 10_042, message: "Please enable R2" }] },
            { status: 403 },
          );
        }
        if (url.endsWith("/containers/applications")) {
          return Response.json(
            { success: false, errors: [{ message: "Workers Paid plan required" }] },
            { status: 403 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    expect(report.ok).toBe(false);
    const codes = new Set(report.issues.map((issue) => issue.code));
    expect(codes).toContain("node_version");
    expect(codes).toContain("node_modules_missing");
    expect(codes).toContain("docker_containerd_snapshotter");
    expect(codes).toContain("docker_no_amd64");
    expect(codes).toContain("env_invalid_owner");
    expect(codes).toContain("env_access_team_domain_url");
    expect(codes).toContain("env_partial_access");
    expect(codes).toContain("workers_subdomain_missing");
    expect(codes).toContain("r2_not_enabled");
    expect(codes).toContain("workers_paid_required");

    const r2Issue = report.issues.find((i) => i.code === "r2_not_enabled");
    expect(r2Issue?.url).toBe("https://dash.cloudflare.com/acct999/r2/overview");
    const subIssue = report.issues.find((i) => i.code === "workers_subdomain_missing");
    expect(subIssue?.url).toBe("https://dash.cloudflare.com/acct999/workers-and-pages");
    const paidIssue = report.issues.find((i) => i.code === "workers_paid_required");
    expect(paidIssue?.url).toBe("https://dash.cloudflare.com/acct999/workers/plans");
    expect(out.join("\n")).not.toContain("ambient-secret-token-xyz");
  });
});

describe("cloud-agents init", () => {
  it("writes .env, 0600 .secrets.local, optional profile key backup, and 0600 config.json with zero secret bytes printed", async () => {
    const cwd = makeTempDir("init-cwd-");
    const configDir = makeTempDir("init-cfg-");
    const backupFile = join(makeTempDir("init-backup-"), "profile.key");
    writeFileSync(join(cwd, ".env"), "CLOUD_AGENTS_TIME_ZONE=Europe/London\n");

    const out: Array<string> = [];
    const err: Array<string> = [];
    let call = 0;
    const deps: OnboardDeps = {
      cwd,
      configDir,
      env: { CLOUDFLARE_API_TOKEN: "cf-secret-token-never-echo" },
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      randomBytes: (size) => {
        call++;
        return new Uint8Array(size).fill(call === 1 ? 0xab : 0xcd);
      },
      fetch: async (input) => {
        if (String(input).endsWith("/accounts/acct123/workers/subdomain")) {
          return Response.json({ success: true, result: { subdomain: "my-sub" } });
        }
        return new Response("not found", { status: 404 });
      },
    };

    const result = await runInit(
      ["--account", "acct123", "--owner", "alice", "--backup-profile-key", backupFile],
      deps,
    );

    const expectedApiToken = "ab".repeat(32);
    const expectedProfileKey = "cd".repeat(32);

    expect(result.workerUrl).toBe("https://cloud-agents.my-sub.workers.dev");
    expect(result.reusedSecrets).toBe(false);

    const envText = readFileSync(join(cwd, ".env"), "utf8");
    expect(envText).toContain("CLOUD_AGENTS_TIME_ZONE=Europe/London");
    expect(envText).toContain("CLOUDFLARE_ACCOUNT_ID=acct123");
    expect(envText).toContain("CLOUD_AGENTS_OWNER=alice");
    expect(envText).toContain("KNOWLEDGE_BASE=off");

    const secretsPath = join(cwd, ".secrets.local");
    expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(secretsPath, "utf8")).toBe(
      `API_TOKEN=${expectedApiToken}\nPROFILE_KEY=${expectedProfileKey}\n`,
    );

    expect(statSync(backupFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(backupFile, "utf8").trim()).toBe(expectedProfileKey);

    const cfgPath = join(configDir, "config.json");
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(cfgPath, "utf8"))).toEqual({
      url: "https://cloud-agents.my-sub.workers.dev",
      token: expectedApiToken,
    });

    const output = [...out, ...err].join("\n");
    expect(output).not.toContain(expectedApiToken);
    expect(output).not.toContain(expectedProfileKey);
    expect(output).not.toContain("abababab");
    expect(output).not.toContain("cdcdcdcd");
    expect(output).not.toContain("cf-secret-token-never-echo");

    // Re-running init without --force is idempotent and keeps existing secrets.
    const rerun = await runInit(["--account", "acct123", "--owner", "alice"], deps);
    expect(rerun.reusedSecrets).toBe(true);
    expect(readFileSync(secretsPath, "utf8")).toContain(expectedApiToken);
  });

  it("preserves deployed config.json token when re-running init after deploy deletes .secrets.local unless --force is passed", async () => {
    const cwd = makeTempDir("init-redeploy-cwd-");
    const configDir = makeTempDir("init-redeploy-cfg-");
    let seq = 0;
    const out: Array<string> = [];
    const deps: OnboardDeps = {
      cwd,
      configDir,
      env: {},
      stdout: (line) => out.push(line),
      randomBytes: (size) => {
        seq++;
        return new Uint8Array(size).fill(seq);
      },
    };

    await runInit(["--account", "acct123", "--owner", "alice", "--subdomain", "demo"], deps);
    const secretsPath = join(cwd, ".secrets.local");
    const configPath = join(configDir, "config.json");
    const originalConfig: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    expect(existsSync(secretsPath)).toBe(true);

    // Simulate successful deploy removing .secrets.local.
    rmSync(secretsPath);
    expect(existsSync(secretsPath)).toBe(false);

    // Re-running init without --force updates .env but does NOT rotate secrets or overwrite config.json.
    const second = await runInit(
      ["--account", "acct123", "--owner", "bob", "--subdomain", "demo"],
      deps,
    );
    expect(second.reusedSecrets).toBe(true);
    expect(existsSync(secretsPath)).toBe(false);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual(originalConfig);
    expect(readFileSync(join(cwd, ".env"), "utf8")).toContain("CLOUD_AGENTS_OWNER=bob");

    // Passing --force intentionally rotates API_TOKEN and PROFILE_KEY.
    const rotated = await runInit(
      ["--account", "acct123", "--owner", "bob", "--subdomain", "demo", "--force"],
      deps,
    );
    expect(rotated.reusedSecrets).toBe(false);
    expect(existsSync(secretsPath)).toBe(true);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).not.toEqual(originalConfig);
  });

  it("refuses deploy.sh and check-settings.mjs when CLOUD_AGENTS_OFFLINE=1", () => {
    const deployRes = spawnSync("bash", ["scripts/deploy.sh"], {
      encoding: "utf8",
      env: { ...process.env, CLOUD_AGENTS_OFFLINE: "1" },
    });
    expect(deployRes.status).toBe(1);
    expect(deployRes.stderr).toContain("CLOUD_AGENTS_OFFLINE=1");

    const checkRes = spawnSync(process.execPath, ["scripts/check-settings.mjs"], {
      encoding: "utf8",
      env: { ...process.env, CLOUD_AGENTS_OFFLINE: "1" },
    });
    expect(checkRes.status).toBe(1);
    expect(checkRes.stderr).toContain("CLOUD_AGENTS_OFFLINE=1");
  });

  it("lets the deploy of a test copy drop a setting it had", () => {
    const { status } = spawnSync(process.execPath, ["scripts/check-settings.mjs"], {
      env: {
        ...process.env,
        CLOUD_AGENTS_OFFLINE: "",
        CLOUD_AGENTS_WORKER: "cloud-agents-test-one",
        CLOUDFLARE_ACCOUNT_ID: "none",
      },
    });
    expect(status).toBe(0);
  });

  it("rejects reserved or invalid owner handles before writing any files", async () => {
    const cwd = makeTempDir("init-bad-");
    const configDir = makeTempDir("init-bad-cfg-");
    for (const bad of ["owner", "admin", "control", "directory", "system", "default", "Alice"]) {
      await expect(
        runInit(["--account", "acct123", "--owner", bad, "--subdomain", "demo"], {
          cwd,
          configDir,
        }),
      ).rejects.toThrow(/Invalid owner/);
    }
    expect(existsSync(join(cwd, ".env"))).toBe(false);
    expect(existsSync(join(cwd, ".secrets.local"))).toBe(false);
  });
});

describe("cloud-agents deploy and models", () => {
  it("keeps .secrets.local on failure and deletes it only on success after verifying /whoami and /revision", async () => {
    const cwd = makeTempDir("deploy-cwd-");
    const configDir = makeTempDir("deploy-cfg-");
    const apiToken = "e".repeat(64);
    writeFileSync(join(cwd, ".env"), "CLOUDFLARE_ACCOUNT_ID=acct123\nCLOUD_AGENTS_OWNER=alice\n");
    writeFileSync(
      join(cwd, ".secrets.local"),
      `API_TOKEN=${apiToken}\nPROFILE_KEY=${"1".repeat(64)}\n`,
      { mode: 0o600 },
    );
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({ url: "https://cloud-agents.demo.workers.dev", token: apiToken }),
      { mode: 0o600 },
    );

    const calls: Array<ReadonlyArray<string>> = [];
    const baseDeps: OnboardDeps = {
      cwd,
      configDir,
      env: { CLOUDFLARE_API_TOKEN: "cf-tok" },
      stdout: () => {},
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/workers/subdomain")) {
          return Response.json({ success: true, result: { subdomain: "demo" } });
        }
        if (url.endsWith("/r2/buckets")) {
          return Response.json({ success: true, result: { buckets: [] } });
        }
        if (url.endsWith("/containers/applications")) {
          return Response.json({ success: true, result: [] });
        }
        if (url.endsWith("/whoami")) {
          return Response.json({ owner: "alice", role: "admin" });
        }
        if (url.endsWith("/revision")) {
          return Response.json({ worker: "deadbeef12" });
        }
        return new Response("not found", { status: 404 });
      },
    };

    await expect(
      runDeploy([], {
        ...baseDeps,
        runDeploy: (args) => {
          calls.push(args);
          return 1;
        },
      }),
    ).rejects.toThrow(/Kept \.secrets\.local/);
    expect(existsSync(join(cwd, ".secrets.local"))).toBe(true);
    expect(calls[0]).toEqual(["--secrets-file", ".secrets.local"]);

    const ok = await runDeploy([], {
      ...baseDeps,
      runDeploy: (args) => {
        calls.push(args);
        return 0;
      },
    });
    expect(ok).toEqual({
      url: "https://cloud-agents.demo.workers.dev",
      owner: "alice",
      revision: "deadbeef12",
      deletedSecrets: true,
    });
    expect(existsSync(join(cwd, ".secrets.local"))).toBe(false);
  });

  it("lists configured models in text and JSON", async () => {
    const lines: Array<string> = [];
    const payload = {
      default: { model: "anthropic/claude-opus-5-5", thinking: "medium" },
      models: [{ id: "anthropic/claude-opus-5-5", provider: "Anthropic", name: "Claude Opus 5.5" }],
    };
    await runModels(
      [],
      async () => payload,
      (line) => lines.push(line),
    );
    expect(lines.join("\n")).toContain("anthropic/claude-opus-5-5");

    lines.length = 0;
    await runModels(
      ["--json"],
      async () => payload,
      (line) => lines.push(line),
    );
    expect(JSON.parse(lines.join("\n"))).toEqual(payload);

    lines.length = 0;
    await runModels(
      [],
      async () => ({ default: {}, models: [] }),
      (line) => lines.push(line),
    );
    expect(lines.join("\n")).toContain("No models configured");
  });
});

function runGit(cwd: string, ...args: Array<string>): void {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  expect(r.status, r.stderr).toBe(0);
}

function setupDeployFixture(): string {
  const dir = makeTempDir("deploy-sh-");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  copyFileSync("scripts/deploy.sh", join(dir, "scripts/deploy.sh"));
  chmodSync(join(dir, "scripts/deploy.sh"), 0o755);

  const writeScript = (relPath: string, content: string) => {
    writeFileSync(join(dir, relPath), content, { mode: 0o755 });
  };
  writeScript(
    "scripts/prepare-container.mjs",
    String.raw`process.stdout.write("prep-container\n");`,
  );
  writeScript("scripts/prepare-skills.mjs", String.raw`process.stdout.write("prep-skills\n");`);
  writeScript(
    "scripts/images.mjs",
    [
      'import fs from "node:fs";',
      String.raw`fs.appendFileSync("trace.log", "images\n");`,
      'console.log("export SANDBOX_IMAGE=registry.cloudflare.com/acct/cloud-agents-sandbox@sha256:aaa");',
    ].join("\n"),
  );
  writeScript("scripts/check-settings.mjs", "");
  writeScript(
    "node_modules/.bin/cf",
    '#!/bin/sh\necho "CF_TOKEN=$CLOUDFLARE_API_TOKEN ACCESS=$ACCESS_TEAM_DOMAIN ORIGIN=$WORKER_ORIGIN ARGS=$*" >> trace.log\n',
  );
  writeScript(
    "node_modules/.bin/wrangler",
    [
      "#!/bin/sh",
      "count=0",
      "if [ -f wrangler-count ]; then count=$(cat wrangler-count); fi",
      "count=$((count + 1))",
      'echo "$count" > wrangler-count',
      String.raw`echo "{\"token\":\"wrangler-tok-$count\"}"`,
    ].join("\n"),
  );
  writeScript(
    "node_modules/.bin/curl",
    [
      "#!/usr/bin/env node",
      "const args = process.argv.slice(2);",
      'const url = args.find((a) => a.startsWith("https://")) ?? "";',
      'const wantsCode = args.includes("-w");',
      'const outNull = args.includes("/dev/null");',
      'if (url.endsWith("/workers/scripts/cloud-agents/settings")) {',
      '  const code = process.env.MOCK_EXISTING_STATUS || "404";',
      '  process.stdout.write(outNull ? code : `{"result":{}}\\n${code}`);',
      "  process.exit(0);",
      "}",
      'if (url.endsWith("/workers/subdomain")) {',
      '  const code = process.env.MOCK_SUBDOMAIN_STATUS || "200";',
      '  const body = code === "200" ? \'{"result":{"subdomain":"freshsub"}}\' : \'{"success":false}\';',
      "  process.stdout.write(wantsCode ? `${body}\\n${code}` : body);",
      "  process.exit(0);",
      "}",
      'if (url.endsWith("/r2/buckets")) {',
      '  const code = process.env.MOCK_R2_STATUS || "200";',
      '  const body = code === "200" ? \'{"result":{"buckets":[]}}\' : \'{"success":false,"errors":[{"code":10042,"message":"Please enable R2"}]}\';',
      "  process.stdout.write(wantsCode ? `${body}\\n${code}` : body);",
      "  process.exit(0);",
      "}",
      "process.exit(1);",
    ].join("\n"),
  );
  return dir;
}

const VALID_HEX_ACCOUNT = "0123456789abcdef0123456789abcdef";

/** Deploys with a cf that fails that many times before it succeeds. */
function deployFailing(failures: number, says: string) {
  const dir = setupDeployFixture();
  writeFileSync(
    join(dir, ".env"),
    `CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=alice\n`,
  );
  writeFileSync(join(dir, "says"), `${says}\n`);
  writeFileSync(
    join(dir, "node_modules/.bin/cf"),
    [
      "#!/bin/sh",
      'echo "$*" >> runs',
      "echo built",
      `if [ "$(wc -l < runs)" -le ${failures} ]; then cat says >&2; exit 7; fi`,
    ].join("\n"),
    { mode: 0o755 },
  );
  const { status, stdout, stderr } = spawnSync("bash", ["scripts/deploy.sh", "--flag", "a b"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "node_modules/.bin")}:${process.env["PATH"]}`,
      DEPLOY_RETRY_SECONDS: "0",
    },
  });
  const runs = readFileSync(join(dir, "runs"), "utf8").trim().split("\n");
  expect(new Set(runs).size).toBe(1);
  expect(runs[0]).toContain("--flag a b");
  expect(stdout.match(/built/g)).toHaveLength(runs.length);
  return { status, runs: runs.length, stderr };
}

describe("scripts/deploy.sh hardening", () => {
  it("refreshes Wrangler token after container builds, normalizes ACCESS_TEAM_DOMAIN, and allows non-git first deploys", () => {
    const dir = setupDeployFixture();
    writeFileSync(
      join(dir, ".env"),
      [
        `CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}`,
        "CLOUD_AGENTS_OWNER=alice",
        "ACCESS_TEAM_DOMAIN=https://myteam.cloudflareaccess.com/",
      ].join("\n"),
    );
    writeFileSync(join(dir, ".secrets.local"), `API_TOKEN=${"a".repeat(64)}\n`);

    const res = spawnSync("bash", ["scripts/deploy.sh", "--secrets-file", ".secrets.local"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: `${join(dir, "node_modules/.bin")}:${process.env["PATH"]}`,
      },
    });
    expect(res.status, res.stderr).toBe(0);
    const trace = readFileSync(join(dir, "trace.log"), "utf8");
    expect(trace).toContain("images");
    expect(trace).toContain("CF_TOKEN=wrangler-tok-2");
    expect(trace).toContain("ACCESS=myteam.cloudflareaccess.com");
    expect(trace).toContain("ORIGIN=https://cloud-agents.freshsub.workers.dev");
  });

  it("deploys again when Cloudflare left the containers out or refused an upload sent twice, and only then", () => {
    const notApplied = [
      "┌ Error",
      "│ The Worker version was deployed, but its Durable Object-managed Container",
      "│ application settings were not fully applied. Re-run the same `cf deploy`",
      "└",
    ].join("\n");
    expect(deployFailing(0, "")).toMatchObject({ status: 0, runs: 1 });
    expect(deployFailing(1, notApplied)).toMatchObject({ status: 0, runs: 2 });
    const never = deployFailing(9, notApplied);
    expect(never).toMatchObject({ status: 7, runs: 3 });
    expect(never.stderr).toContain(notApplied);
    const sentTwice = [
      "┌ APIError",
      "│ [100312] Completion token has already been consumed [code: 100312]",
      "│ 400 Bad Request",
      "└",
    ].join("\n");
    expect(deployFailing(1, sentTwice)).toMatchObject({ status: 0, runs: 2 });
    expect(deployFailing(9, sentTwice)).toMatchObject({ status: 7, runs: 3 });
    expect(deployFailing(9, "Authentication error")).toMatchObject({ status: 7, runs: 1 });
  });

  it("allows first-time deploys from diverged git branches when Worker does not exist yet (404), and enforces ancestry once deployed (200)", () => {
    const remote = makeTempDir("deploy-origin-");
    const dir = setupDeployFixture();
    runGit(remote, "init", "--bare", "-b", "main");
    runGit(dir, "init", "-b", "main");
    runGit(dir, "remote", "add", "origin", remote);
    writeFileSync(join(dir, "README.md"), "v1\n");
    runGit(dir, "add", "README.md");
    runGit(dir, "commit", "-m", "v1");
    runGit(dir, "push", "-u", "origin", "main");
    writeFileSync(join(dir, "README.md"), "v2\n");
    runGit(dir, "add", "README.md");
    runGit(dir, "commit", "-m", "v2");
    runGit(dir, "push", "origin", "main");
    runGit(dir, "checkout", "-b", "my-fork", "HEAD~1");

    writeFileSync(
      join(dir, ".env"),
      `CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=alice\n`,
    );
    const run = (existingStatus: string) =>
      spawnSync("bash", ["scripts/deploy.sh"], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: `${join(dir, "node_modules/.bin")}:${process.env["PATH"]}`,
          MOCK_EXISTING_STATUS: existingStatus,
        },
      });

    const firstDeploy = run("404");
    expect(firstDeploy.status, firstDeploy.stderr).toBe(0);

    const outdatedUpdate = run("200");
    expect(outdatedUpdate.status).not.toBe(0);
    expect(outdatedUpdate.stderr).toContain("missing 1 commit(s) from origin/main");
  });

  it("rejects reserved/invalid owners, missing subdomain, disabled R2, and short secrets-file API_TOKEN before container builds", () => {
    const dir = setupDeployFixture();
    const run = (
      envFile: string,
      extraEnv: Record<string, string> = {},
      args: Array<string> = [],
    ) => {
      writeFileSync(join(dir, ".env"), envFile);
      return spawnSync("bash", ["scripts/deploy.sh", ...args], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: `${join(dir, "node_modules/.bin")}:${process.env["PATH"]}`,
          ...extraEnv,
        },
      });
    };

    const badAcct = run("CLOUDFLARE_ACCOUNT_ID=acct123\nCLOUD_AGENTS_OWNER=alice\n");
    expect(badAcct.status).not.toBe(0);
    expect(badAcct.stderr).toContain("32-character hex string");
    expect(existsSync(join(dir, "trace.log"))).toBe(false);

    for (const badOwner of ["default", "control", "directory", "system", "Alice"]) {
      const r = run(`CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=${badOwner}\n`);
      expect(r.status).not.toBe(0);
      expect(existsSync(join(dir, "trace.log"))).toBe(false);
    }

    const noSub = run(`CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=alice\n`, {
      MOCK_SUBDOMAIN_STATUS: "404",
    });
    expect(noSub.status).not.toBe(0);
    expect(noSub.stderr).toContain("workers.dev subdomain");
    expect(existsSync(join(dir, "trace.log"))).toBe(false);

    const noR2 = run(`CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=alice\n`, {
      MOCK_R2_STATUS: "403",
    });
    expect(noR2.status).not.toBe(0);
    expect(noR2.stderr).toContain("R2 Object Storage is not enabled");
    expect(existsSync(join(dir, "trace.log"))).toBe(false);

    writeFileSync(join(dir, ".secrets.local"), "API_TOKEN=too-short\n");
    const shortSecret = run(
      `CLOUDFLARE_ACCOUNT_ID=${VALID_HEX_ACCOUNT}\nCLOUD_AGENTS_OWNER=alice\n`,
      {},
      ["--secrets-file", ".secrets.local"],
    );
    expect(shortSecret.status).not.toBe(0);
    expect(shortSecret.stderr).toContain("at least 32 characters");
    expect(existsSync(join(dir, "trace.log"))).toBe(false);
  });
});

describe("CLI secret-safe flags and provider validation", () => {
  it("supports config --token-file and --token-stdin without echoing tokens", async () => {
    const dir = makeTempDir("cli-token-file-");
    const tokenFile = join(dir, "tok.txt");
    const fileSecret = "file-secret-token-value-123456";
    writeFileSync(tokenFile, `${fileSecret}\n`, { mode: 0o600 });

    const runFile = await cli(["config", "https://saved.example/", "--token-file", tokenFile]);
    expect(runFile.code).toBe(0);
    expect([...runFile.out, ...runFile.err].join("\n")).not.toContain(fileSecret);

    const stdinSecret = "stdin-secret-token-value-654321";
    vi.stubGlobal(
      "process",
      Object.create(process, {
        stdin: { value: Readable.from([`${stdinSecret}\n`]) },
      }),
    );
    const runStdin = await cli(["config", "https://saved.example/", "--token-stdin"]);
    expect(runStdin.code).toBe(0);
    expect([...runStdin.out, ...runStdin.err].join("\n")).not.toContain(stdinSecret);
  });

  it("supports slack-config --bot-token-cmd and --signing-secret-cmd without printing secrets", async () => {
    const bot = "xoxb-secret-bot-999";
    const signing = "deadbeef-signing-999";
    const run = await cli([
      "slack-config",
      "--bot-token-cmd",
      `printf '%s' '${bot}'`,
      "--signing-secret-cmd",
      `printf '%s' '${signing}'`,
    ]);
    expect(run.code).toBe(0);
    expect(run.requests).toEqual([
      { method: "PUT", path: "/credentials/slack-bot", body: { type: "api_key", key: bot } },
      {
        method: "PUT",
        path: "/credentials/slack-signing-secret",
        body: { type: "api_key", key: signing },
      },
    ]);
    expect([...run.out, ...run.err].join("\n")).not.toContain(bot);
    expect([...run.out, ...run.err].join("\n")).not.toContain(signing);
  });

  it("saves runner credentials by default without echoing token, and prints only with --print-token", async () => {
    const token = "rnr_secret_runner_token_42";
    const savedRun = await cli(["runners", "add", "mac", "--cwd", "/work"], () =>
      Response.json({ runner: { id: "mac", name: "mac" }, token }),
    );
    expect(savedRun.code).toBe(0);
    expect(savedRun.out.join("\n")).toContain("saved credentials");
    expect(savedRun.out.join("\n")).not.toContain(token);

    const printRun = await cli(["runners", "add", "mac", "--print-token"], () =>
      Response.json({ runner: { id: "mac", name: "mac" }, token }),
    );
    expect(printRun.code).toBe(0);
    expect(printRun.out.join("\n")).toContain(`token=${token}`);
  });

  it("validates provider IDs for creds key and login", () => {
    expect(validateKeyProvider("anthropic")).toBe("anthropic");
    expect(validateKeyProvider("e2b")).toBe("e2b");
    expect(validateKeyProvider("cloudflare-analytics")).toBe("cloudflare-analytics");
    expect(validateKeyProvider("my-custom-job-key", { custom: true })).toBe("my-custom-job-key");
    expect(() => validateKeyProvider("claude")).toThrow(/anthropic/);
    expect(() => validateKeyProvider("openai-codex")).toThrow(/login openai-codex/);
    expect(() => validateKeyProvider("../bad")).toThrow(/Invalid provider/);

    expect(validateLoginProvider("anthropic")).toBe("anthropic");
    expect(validateLoginProvider("openai-codex")).toBe("openai-codex");
    expect(validateLoginProvider("antigravity")).toBe("antigravity");
    expect(() => validateLoginProvider("claude")).toThrow(/anthropic/);
    expect(() => validateLoginProvider("unknown-provider")).toThrow(/Supported login providers/);
  });
});

describe("offline mode .env isolation", () => {
  it("ignores a real or broken .env when CLOUD_AGENTS_OFFLINE=1", () => {
    const dir = makeTempDir("offline-iso-");
    mkdirSync(join(dir, "src"), { recursive: true });
    for (const name of ["scripts", "node_modules", "package.json"]) {
      spawnSync("ln", ["-s", join(process.cwd(), name), join(dir, name)]);
    }
    copyFileSync("cloudflare.config.ts", join(dir, "cloudflare.config.ts"));
    copyFileSync("src/access.ts", join(dir, "src/access.ts"));
    copyFileSync("src/auth.ts", join(dir, "src/auth.ts"));
    copyFileSync("src/parse.ts", join(dir, "src/parse.ts"));
    copyFileSync("src/test-storage.json", join(dir, "src/test-storage.json"));
    writeFileSync(join(dir, "src/index.ts"), "export default {};\n");
    writeFileSync(
      join(dir, ".env"),
      [
        "CLOUDFLARE_ACCOUNT_ID=real-account-id",
        "CLOUD_AGENTS_OWNER=realowner",
        "CLOUD_AGENTS_DOMAIN=prod.example.com",
        "PORTAL_DOMAIN=bad-invalid-portal",
        "ACCESS_TEAM_DOMAIN=prod.cloudflareaccess.com",
        "ACCESS_AUD=real-aud",
        "ACCESS_EMAILS=real@example.com",
        "VISITS_D1_ID=11111111-1111-1111-1111-111111111111",
      ].join("\n"),
    );

    const script = [
      'const mod = await import("./cloudflare.config.ts");',
      "const config = mod.default;",
      "console.log(JSON.stringify({",
      "  accountId: config.accountId ?? null,",
      "  domains: config.worker?.domains ?? [],",
      "  triggers: config.worker?.triggers ?? [],",
      "  owner: config.worker?.env?.OWNER,",
      "  portal: config.worker?.env?.PORTAL_DOMAIN,",
      "  accessTeam: config.worker?.env?.ACCESS_TEAM_DOMAIN,",
      "  accessAud: config.worker?.env?.ACCESS_AUD,",
      "  accessEmails: config.worker?.env?.ACCESS_EMAILS,",
      '  hasVisits: "VISITS" in (config.worker?.env ?? {}),',
      "}));",
    ].join("\n");

    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, CLOUD_AGENTS_OFFLINE: "1" },
    });
    expect(res.status, res.stderr).toBe(0);
    const parsed: unknown = JSON.parse(res.stdout);
    expect(parsed).toEqual({
      accountId: null,
      domains: [],
      triggers: [],
      owner: { type: "text", value: "offline" },
      portal: { type: "text", value: "" },
      accessTeam: { type: "text", value: "" },
      accessAud: { type: "text", value: "" },
      accessEmails: { type: "text", value: "" },
      hasVisits: false,
    });
  });

  it("strips deployment bindings and domains in offline/config.ts even when already present", () => {
    const opts = pluginOptions({ command: "serve", mode: "offline" });
    expect(typeof opts.config).toBe("function");
    if (typeof opts.config !== "function") {
      return;
    }
    const stripped = opts.config({
      accountId: "real-acct",
      worker: {
        name: "cloud-agents",
        compatibilityDate: "2026-12-01",
        domains: ["prod.example.com"],
        triggers: [{ type: "fetch", pattern: "*.portals.example/*" }],
        placement: { region: "aws:eu-west-2" },
        env: {
          OWNER: { type: "text", value: "realowner" },
          DOMAIN: { type: "text", value: "prod.example.com" },
          PORTAL_DOMAIN: { type: "text", value: "portals.example" },
          ACCESS_TEAM_DOMAIN: { type: "text", value: "team.cloudflareaccess.com" },
          ACCESS_AUD: { type: "text", value: "aud" },
          ACCESS_EMAILS: { type: "text", value: "a@example.com" },
          VISITS: { type: "d1", name: "kb", id: "id" },
        },
        exports: {},
      },
    });
    expect(stripped.accountId).toBeUndefined();
    expect(stripped.containers).toEqual([]);
    expect(stripped.worker?.domains).toEqual([]);
    expect(stripped.worker?.triggers).toEqual([]);
    expect(stripped.worker?.placement).toBeUndefined();
    expect(stripped.worker?.env?.["VISITS"]).toBeUndefined();
    expect(stripped.worker?.env?.["ACCESS_TEAM_DOMAIN"]).toEqual({
      type: "text",
      value: "",
    });
    expect(stripped.worker?.env?.["PORTAL_DOMAIN"]).toEqual({
      type: "text",
      value: "",
    });
  });
});
