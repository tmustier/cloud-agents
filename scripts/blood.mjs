import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MANIFEST_PATH = join(ROOT, "blood-version.json");
const DOCKERFILE_PATH = join(ROOT, "container/Dockerfile");
const FAST_RENDER_DIR = join(ROOT, "web/fast-render");
const FAST_RENDER_WASM = join(FAST_RENDER_DIR, "fast_render.wasm");
const VT_BLOOD_DIR = join(ROOT, "web/terminal/vt-blood");
const GHOSTTY_WASM = join(ROOT, "web/terminal/ghosttyvt.wasm");
const CONTAINER_BLOOD_DIR = join(ROOT, "container/blood");
const CACHE_ROOT = join(ROOT, ".wrangler/blood");
const CONTAINER_OUT_DIR = join(CACHE_ROOT, "out");
const BLOOD_REPO_URL = "https://github.com/anomalyco/blood.git";
const GITHUB_API = "https://api.github.com/repos/anomalyco/blood";

const READMES = [
  { path: join(ROOT, "web/fast-render/README.md"), hasCommit: false },
  { path: join(ROOT, "web/terminal/vt-blood/README.md"), hasCommit: true },
  { path: join(ROOT, "container/blood/README.md"), hasCommit: false },
];

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

function loadManifest() {
  const parsed = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const version = parsed?.version;
  const commit = parsed?.commit;
  const linux = parsed?.tarballs?.linux_x86_64;
  if (typeof version !== "string" || !/^v\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`Invalid version in blood-version.json: ${String(version)}`);
  }
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`Invalid commit in blood-version.json: ${String(commit)}`);
  }
  if (typeof linux?.url !== "string" || !linux.url.startsWith("https://")) {
    throw new Error(`Invalid tarballs.linux_x86_64.url in blood-version.json`);
  }
  if (typeof linux?.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(linux.sha256)) {
    throw new Error(`Invalid tarballs.linux_x86_64.sha256 in blood-version.json`);
  }
  return {
    version,
    commit,
    tarballs: {
      linux_x86_64: {
        url: linux.url,
        sha256: linux.sha256,
      },
    },
  };
}

function run(cmd, args, options = {}) {
  execFileSync(cmd, args, {
    stdio: "inherit",
    ...options,
  });
}

function runCapture(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
}

function githubHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "cloud-agents-blood-script",
  };
  const token = process.env["GITHUB_TOKEN"] || process.env["GH_TOKEN"];
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: githubHeaders() });
  if (!res.ok) {
    throw new Error(`GET ${url} failed: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { headers: githubHeaders() });
  if (!res.ok) {
    throw new Error(`Download failed for ${url}: ${res.status} ${res.statusText}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, bytes);
  return sha256Buffer(bytes);
}

async function ensureToolchain(manifest, options = {}) {
  const ignoreEnv = options.ignoreEnv === true;
  const envBin = ignoreEnv ? undefined : process.env["BLOOD_BIN"]?.trim();
  const envRepo = ignoreEnv ? undefined : process.env["BLOOD_REPO"]?.trim();

  let bloodBin;
  if (envBin) {
    const resolved = resolve(envBin);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new Error(`BLOOD_BIN does not point to a file: ${resolved}`);
    }
    bloodBin = resolved;
  } else {
    const versionDir = join(CACHE_ROOT, manifest.version);
    const toolchainDir = join(versionDir, "toolchain");
    const markerPath = join(toolchainDir, ".sha256");
    const candidate = join(toolchainDir, "blood");
    const valid =
      existsSync(candidate) &&
      existsSync(markerPath) &&
      readFileSync(markerPath, "utf8").trim() === manifest.tarballs.linux_x86_64.sha256;

    if (!valid) {
      rmSync(toolchainDir, { recursive: true, force: true });
      mkdirSync(toolchainDir, { recursive: true });
      const archivePath = join(versionDir, "blood.tar.gz");
      console.log(`Downloading Blood ${manifest.version} toolchain...`);
      const actualSha = await downloadFile(manifest.tarballs.linux_x86_64.url, archivePath);
      if (actualSha !== manifest.tarballs.linux_x86_64.sha256) {
        rmSync(archivePath, { force: true });
        throw new Error(
          `Blood tarball SHA-256 mismatch: expected ${manifest.tarballs.linux_x86_64.sha256}, got ${actualSha}`,
        );
      }
      run("tar", ["-xzf", archivePath, "-C", toolchainDir]);
      rmSync(archivePath, { force: true });
      if (!existsSync(candidate)) {
        throw new Error(`Extracted archive did not contain ${candidate}`);
      }
      writeFileSync(markerPath, `${actualSha}\n`);
    }
    bloodBin = candidate;
  }

  let bloodRepo;
  if (envRepo) {
    const resolved = resolve(envRepo);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`BLOOD_REPO does not point to a directory: ${resolved}`);
    }
    if (existsSync(join(resolved, ".git"))) {
      const head = runCapture("git", ["-C", resolved, "rev-parse", "HEAD"]);
      if (head !== manifest.commit) {
        throw new Error(
          `BLOOD_REPO HEAD mismatch: expected ${manifest.commit}, got ${head} (${resolved})`,
        );
      }
    }
    bloodRepo = resolved;
  } else {
    const repoDir = join(CACHE_ROOT, manifest.version, "blood-repo");
    let valid = false;
    if (existsSync(join(repoDir, ".git"))) {
      try {
        valid = runCapture("git", ["-C", repoDir, "rev-parse", "HEAD"]) === manifest.commit;
      } catch {
        valid = false;
      }
    }
    if (!valid) {
      rmSync(repoDir, { recursive: true, force: true });
      mkdirSync(dirname(repoDir), { recursive: true });
      console.log(`Cloning anomalyco/blood ${manifest.version}...`);
      run("git", ["clone", "--depth", "1", "--branch", manifest.version, BLOOD_REPO_URL, repoDir]);
      const head = runCapture("git", ["-C", repoDir, "rev-parse", "HEAD"]);
      if (head !== manifest.commit) {
        throw new Error(
          `Cloned anomalyco/blood ${manifest.version} commit mismatch: expected ${manifest.commit}, got ${head}`,
        );
      }
    }
    bloodRepo = repoDir;
  }

  return { bloodBin, bloodRepo };
}

function bloodEnv(extra = {}) {
  return {
    ...process.env,
    BLOOD_TOOLCHAIN: "local",
    ...extra,
  };
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseWorkspaceDeps(packageBlood) {
  const deps = [];
  for (const match of packageBlood.matchAll(/Dep\s*\{([^}]*)\}/g)) {
    const body = match[1] ?? "";
    if (/\bsource\s*:/.test(body)) {
      continue;
    }
    const nameMatch = /\bname\s*:\s*"([^"]+)"/.exec(body);
    if (nameMatch?.[1]) {
      deps.push(nameMatch[1]);
    }
  }
  return deps;
}

function prepareVtWorkspace(tmpDir, bloodRepo) {
  const vtDest = join(tmpDir, "vt-blood");
  cpSync(VT_BLOOD_DIR, vtDest, { recursive: true });

  const pkgPath = join(vtDest, "package.blood");
  const pkgContent = readFileSync(pkgPath, "utf8");
  const rewritten = pkgContent.replace(
    /Dep\s*\{\s*name:\s*"vt"\s*,\s*source:\s*\.Blood\s*\}/,
    'Dep { name: "vt" }',
  );
  if (rewritten === pkgContent) {
    throw new Error(`Expected Dep { name: "vt", source: .Blood } in ${pkgPath}`);
  }
  writeFileSync(pkgPath, rewritten);

  const members = ["vt-blood"];
  const visited = new Set();
  const queue = ["vt"];
  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || visited.has(pkgName)) {
      continue;
    }
    visited.add(pkgName);
    const relDir = join("pkg", ...pkgName.split("."));
    const srcDir = join(bloodRepo, relDir);
    if (!existsSync(join(srcDir, "package.blood"))) {
      throw new Error(`Missing Blood package ${pkgName} at ${srcDir}`);
    }
    const dstDir = join(tmpDir, relDir);
    mkdirSync(dirname(dstDir), { recursive: true });
    cpSync(srcDir, dstDir, { recursive: true });
    members.push(relDir.replaceAll("\\", "/"));

    const depPkg = readFileSync(join(srcDir, "package.blood"), "utf8");
    for (const dep of parseWorkspaceDeps(depPkg)) {
      if (!visited.has(dep)) {
        queue.push(dep);
      }
    }
  }

  writeFileSync(
    join(tmpDir, "workspace.blood"),
    `Workspace {\n    members: [${members.map((m) => JSON.stringify(m)).join(", ")}]\n}\n`,
  );
  return vtDest;
}

function prepareContainerWorkspace(tmpDir, bloodRepo) {
  cpSync(CONTAINER_BLOOD_DIR, tmpDir, {
    recursive: true,
    filter: (src) => !src.includes("/blood-repo"),
  });
  const wsContent = readFileSync(join(CONTAINER_BLOOD_DIR, "workspace.blood"), "utf8");
  for (const match of wsContent.matchAll(/"(blood-repo\/[^"]+)"/g)) {
    const member = match[1];
    if (!member) {
      continue;
    }
    const relInsideRepo = member.slice("blood-repo/".length);
    const srcDir = join(bloodRepo, relInsideRepo);
    if (!existsSync(srcDir)) {
      throw new Error(`Missing ${relInsideRepo} in ${bloodRepo}`);
    }
    const dstDir = join(tmpDir, member);
    mkdirSync(dirname(dstDir), { recursive: true });
    cpSync(srcDir, dstDir, { recursive: true });
  }
  return tmpDir;
}

function buildFastRender(bloodBin, outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  run(
    bloodBin,
    [
      "build",
      "fast_render",
      "--emit",
      "cdylib",
      "--target",
      "wasm32-unknown-unknown",
      "--opt",
      "z",
      "--lto",
      "full",
      "-o",
      outPath,
    ],
    { cwd: FAST_RENDER_DIR, env: bloodEnv() },
  );
}

function buildGhosttyVt(bloodBin, bloodRepo, outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  withTempDir("blood-vt-", (tmpDir) => {
    const vtDir = prepareVtWorkspace(tmpDir, bloodRepo);
    run(
      bloodBin,
      [
        "build",
        "vt_wasm",
        "--target",
        "wasm32-unknown-unknown",
        "--emit",
        "cdylib",
        "--opt",
        "z",
        "--lto",
        "full",
        "--wasm-stack-size",
        "262144",
        "-o",
        outPath,
      ],
      { cwd: vtDir, env: bloodEnv() },
    );
  });
}

function buildContainerBinaries(bloodBin, bloodRepo, outDir) {
  mkdirSync(outDir, { recursive: true });
  withTempDir("blood-container-", (tmpDir) => {
    prepareContainerWorkspace(tmpDir, bloodRepo);
    const env = bloodEnv({ BLOOD_CPU: "generic" });
    run(
      bloodBin,
      ["build", "browser_proxy.main", "--opt", "2", "-o", join(outDir, "browser-proxy")],
      { cwd: tmpDir, env },
    );
    run(
      bloodBin,
      ["build", "cloud_agent_guest.main", "--opt", "2", "-o", join(outDir, "cloud-agent-guest")],
      { cwd: tmpDir, env },
    );
    run(
      bloodBin,
      [
        "build",
        "guest_proxy.main",
        "--target",
        "x86_64-unknown-linux-musl",
        "--opt",
        "2",
        "-o",
        join(outDir, "guest-proxy"),
      ],
      { cwd: tmpDir, env },
    );
  });
}

function findTestFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "blood-repo") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findTestFiles(full));
    } else if (entry.name.endsWith("_tests.blood")) {
      results.push(full);
    }
  }
  return results;
}

function findPackageNameForFile(filePath, stopDir) {
  let cur = dirname(filePath);
  while (cur.startsWith(stopDir)) {
    const pkgFile = join(cur, "package.blood");
    if (existsSync(pkgFile)) {
      const m = /\bname\s*:\s*"([^"]+)"/.exec(readFileSync(pkgFile, "utf8"));
      if (m?.[1]) {
        return m[1];
      }
    }
    if (cur === stopDir) {
      break;
    }
    cur = dirname(cur);
  }
  return undefined;
}

function assertVersionSync(manifest) {
  const errors = [];
  const dockerfile = readFileSync(DOCKERFILE_PATH, "utf8");
  const { url, sha256 } = manifest.tarballs.linux_x86_64;

  if (!dockerfile.includes(url)) {
    errors.push(`container/Dockerfile is missing tarball URL ${url}`);
  }
  if (!dockerfile.includes(sha256)) {
    errors.push(`container/Dockerfile is missing tarball sha256 ${sha256}`);
  }
  if (!dockerfile.includes(`--branch ${manifest.version} ${BLOOD_REPO_URL}`)) {
    errors.push(`container/Dockerfile is missing --branch ${manifest.version} ${BLOOD_REPO_URL}`);
  }
  if (!dockerfile.includes(`= ${manifest.commit}`)) {
    errors.push(`container/Dockerfile is missing Blood repo commit ${manifest.commit}`);
  }

  for (const readme of READMES) {
    const text = readFileSync(readme.path, "utf8");
    const rel = readme.path.slice(ROOT.length + 1);
    if (!text.includes(`\`${manifest.version}\``)) {
      errors.push(`${rel} does not mention Blood version \`${manifest.version}\``);
    }
    if (readme.hasCommit && !text.includes(manifest.commit)) {
      errors.push(`${rel} does not mention Blood commit ${manifest.commit}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Blood version metadata mismatch:\n- ${errors.join("\n- ")}`);
  }
}

function verifyWasmArtifact(label, builtPath, checkedInPath) {
  const builtBytes = readFileSync(builtPath);
  const mod = new WebAssembly.Module(builtBytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    throw new Error(
      `${label}: expected 0 host imports, got ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`,
    );
  }
  const builtSha = sha256Buffer(builtBytes);
  const checkedInSha = sha256File(checkedInPath);
  if (builtSha !== checkedInSha) {
    throw new Error(
      `${label} differs from checked-in Wasm:\n  checked-in: ${checkedInSha}\n  rebuilt:    ${builtSha}\nRun \`npm run blood:build\` to update.`,
    );
  }
  console.log(`ok: ${label} reproducible (${builtBytes.length} bytes, sha256=${builtSha})`);
}

async function cmdBuild(options = {}) {
  const manifest = loadManifest();
  const { bloodBin, bloodRepo } = await ensureToolchain(manifest, options);

  withTempDir("blood-build-", (tmpDir) => {
    const fastOut = join(tmpDir, "fast_render.wasm");
    const vtOut = join(tmpDir, "ghosttyvt.wasm");
    buildFastRender(bloodBin, fastOut);
    writeFileSync(FAST_RENDER_WASM, readFileSync(fastOut));
    console.log(
      `built web/fast-render/fast_render.wasm (${statSync(FAST_RENDER_WASM).size} bytes, sha256=${sha256File(FAST_RENDER_WASM)})`,
    );

    buildGhosttyVt(bloodBin, bloodRepo, vtOut);
    writeFileSync(GHOSTTY_WASM, readFileSync(vtOut));
    console.log(
      `built web/terminal/ghosttyvt.wasm (${statSync(GHOSTTY_WASM).size} bytes, sha256=${sha256File(GHOSTTY_WASM)})`,
    );
  });

  buildContainerBinaries(bloodBin, bloodRepo, CONTAINER_OUT_DIR);
  for (const name of ["browser-proxy", "cloud-agent-guest", "guest-proxy"]) {
    const p = join(CONTAINER_OUT_DIR, name);
    console.log(
      `built .wrangler/blood/out/${name} (${statSync(p).size} bytes, sha256=${sha256File(p)})`,
    );
  }
}

async function cmdCheck(options = {}) {
  const manifest = loadManifest();
  assertVersionSync(manifest);
  console.log(`ok: version sync (${manifest.version} @ ${manifest.commit})`);

  const { bloodBin, bloodRepo } = await ensureToolchain(manifest, options);

  run(bloodBin, ["check"], { cwd: FAST_RENDER_DIR, env: bloodEnv() });
  run(bloodBin, ["test"], { cwd: FAST_RENDER_DIR, env: bloodEnv() });

  withTempDir("blood-check-", (tmpDir) => {
    const fastOut = join(tmpDir, "fast_render.wasm");
    buildFastRender(bloodBin, fastOut);
    verifyWasmArtifact("web/fast-render/fast_render.wasm", fastOut, FAST_RENDER_WASM);

    const vtWork = join(tmpDir, "vt-work");
    mkdirSync(vtWork, { recursive: true });
    const vtDir = prepareVtWorkspace(vtWork, bloodRepo);
    run(bloodBin, ["check"], { cwd: vtDir, env: bloodEnv() });
    const vtOut = join(tmpDir, "ghosttyvt.wasm");
    run(
      bloodBin,
      [
        "build",
        "vt_wasm",
        "--target",
        "wasm32-unknown-unknown",
        "--emit",
        "cdylib",
        "--opt",
        "z",
        "--lto",
        "full",
        "--wasm-stack-size",
        "262144",
        "-o",
        vtOut,
      ],
      { cwd: vtDir, env: bloodEnv() },
    );
    verifyWasmArtifact("web/terminal/ghosttyvt.wasm", vtOut, GHOSTTY_WASM);

    const cbWork = join(tmpDir, "container-work");
    mkdirSync(cbWork, { recursive: true });
    prepareContainerWorkspace(cbWork, bloodRepo);
    const cbEnv = bloodEnv({ BLOOD_CPU: "generic" });
    run(bloodBin, ["check"], { cwd: cbWork, env: cbEnv });

    const testFiles = findTestFiles(CONTAINER_BLOOD_DIR);
    if (testFiles.length > 0) {
      const pkgs = [
        ...new Set(
          testFiles.map((f) => findPackageNameForFile(f, CONTAINER_BLOOD_DIR)).filter(Boolean),
        ),
      ];
      if (pkgs.length > 0) {
        run(bloodBin, ["test", ...pkgs], { cwd: cbWork, env: cbEnv });
      }
    }

    const cbOut = join(tmpDir, "container-out");
    mkdirSync(cbOut, { recursive: true });
    run(
      bloodBin,
      ["build", "browser_proxy.main", "--opt", "2", "-o", join(cbOut, "browser-proxy")],
      { cwd: cbWork, env: cbEnv },
    );
    run(
      bloodBin,
      ["build", "cloud_agent_guest.main", "--opt", "2", "-o", join(cbOut, "cloud-agent-guest")],
      { cwd: cbWork, env: cbEnv },
    );
    run(
      bloodBin,
      [
        "build",
        "guest_proxy.main",
        "--target",
        "x86_64-unknown-linux-musl",
        "--opt",
        "2",
        "-o",
        join(cbOut, "guest-proxy"),
      ],
      { cwd: cbWork, env: cbEnv },
    );
  });

  console.log("ok: all Blood checks passed");
}

async function resolveTagCommit(tag) {
  const ref = await fetchJson(`${GITHUB_API}/git/ref/tags/${encodeURIComponent(tag)}`);
  const obj = ref?.object;
  if (obj?.type === "commit" && typeof obj.sha === "string") {
    return obj.sha;
  }
  if (obj?.type === "tag" && typeof obj.url === "string") {
    const tagObj = await fetchJson(obj.url);
    if (tagObj?.object?.type === "commit" && typeof tagObj.object.sha === "string") {
      return tagObj.object.sha;
    }
  }
  const commit = await fetchJson(`${GITHUB_API}/commits/${encodeURIComponent(tag)}`);
  if (typeof commit?.sha === "string") {
    return commit.sha;
  }
  throw new Error(`Could not resolve commit SHA for tag ${tag}`);
}

async function cmdUpgrade(tag) {
  if (!tag || !/^v\d+\.\d+\.\d+/.test(tag)) {
    throw new Error(`Usage: node scripts/blood.mjs upgrade <tag> (e.g. v0.0.31)`);
  }
  const prev = loadManifest();
  console.log(`Fetching anomalyco/blood release ${tag}...`);
  const release = await fetchJson(`${GITHUB_API}/releases/tags/${encodeURIComponent(tag)}`);
  const commit = await resolveTagCommit(tag);
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = assets.find(
    (a) =>
      typeof a?.name === "string" &&
      a.name.endsWith("-linux-x86_64.tar.gz") &&
      a.name.startsWith("blood-"),
  );
  const url =
    typeof asset?.browser_download_url === "string"
      ? asset.browser_download_url
      : `https://github.com/anomalyco/blood/releases/download/${tag}/blood-${tag.slice(1)}-linux-x86_64.tar.gz`;

  const archivePath = join(CACHE_ROOT, tag, "blood.tar.gz");
  console.log(`Downloading ${url}...`);
  const sha256 = await downloadFile(url, archivePath);
  rmSync(archivePath, { force: true });

  const next = {
    version: tag,
    commit,
    tarballs: {
      linux_x86_64: { url, sha256 },
    },
  };
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(next, null, 2)}\n`);

  const dockerfile = readFileSync(DOCKERFILE_PATH, "utf8");
  const updatedDockerfile = dockerfile
    .replaceAll(prev.tarballs.linux_x86_64.url, url)
    .replaceAll(prev.tarballs.linux_x86_64.sha256, sha256)
    .replaceAll(`--branch ${prev.version} ${BLOOD_REPO_URL}`, `--branch ${tag} ${BLOOD_REPO_URL}`)
    .replaceAll(prev.commit, commit);
  writeFileSync(DOCKERFILE_PATH, updatedDockerfile);

  for (const readme of READMES) {
    const text = readFileSync(readme.path, "utf8");
    let updated = text.replaceAll(`\`${prev.version}\``, `\`${tag}\``);
    if (readme.hasCommit) {
      updated = updated.replaceAll(prev.commit, commit);
    }
    writeFileSync(readme.path, updated);
  }

  console.log(`Updated Blood metadata to ${tag} (${commit}), rebuilding and verifying...`);
  await cmdBuild({ ignoreEnv: true });
  await cmdCheck({ ignoreEnv: true });
  run("npx", [
    "vp",
    "test",
    "run",
    "test/fast-render.test.ts",
    "test/terminal-vt.test.ts",
    "test/blood-ops.test.ts",
  ]);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "build":
    await cmdBuild();
    break;
  case "check":
    await cmdCheck();
    break;
  case "upgrade":
    await cmdUpgrade(rest[0]);
    break;
  default:
    console.error("Usage: node scripts/blood.mjs <build|check|upgrade <tag>>");
    process.exit(1);
}
