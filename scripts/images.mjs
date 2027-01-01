// Prints, as shell exports, the image each container runs. An image is named after everything that goes into it, so
// a release whose images did not change reuses them: no build, and agents keep the machines they have. Test Workers
// share them.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
} from "node:fs";
import { join } from "node:path";
import { buildOnCloudflare, say } from "./build-images.ts";

const account = process.env["CLOUDFLARE_ACCOUNT_ID"];
if (!account || !/^[a-f0-9]{32}$/i.test(account)) {
  throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character hex string (set it in .env).");
}
const IMAGES = [
  { variable: "SANDBOX_IMAGE", name: "cloud-agents-sandbox", context: "container" },
  { variable: "JOBS_IMAGE", name: "cloud-agents-jobs", context: "container-jobs" },
  { variable: "SPEECH_IMAGE", name: "cloud-agents-speech", context: "container-speech" },
];

function fingerprint(context) {
  const hash = createHash("sha256");
  const add = (path) => {
    const stat = lstatSync(join(context, path));
    if (stat.isDirectory()) {
      for (const name of readdirSync(join(context, path)).toSorted()) {
        add(join(path, name));
      }
      return;
    }
    const isRunnable = (stat.mode & 0o111) !== 0;
    hash.update(`${path}\0${isRunnable ? "x" : "-"}\0`);
    hash.update(
      stat.isSymbolicLink() ? readlinkSync(join(context, path)) : readFileSync(join(context, path)),
    );
    hash.update("\0");
  };
  add("");
  return hash.digest("hex").slice(0, 16);
}

function wrangler(args, stdio) {
  return execFileSync("./node_modules/.bin/wrangler", ["containers", ...args], {
    encoding: "utf8",
    stdio,
  });
}

const REGISTRY = "registry.cloudflare.com";
// agent-default (not a user rule): 2026-12-26
const PUSH_ATTEMPTS = 4;

/** The login ends after a quarter of an hour, which a build can take. */
function signIn() {
  return JSON.parse(
    wrangler(
      ["registries", "credentials", REGISTRY, "--pull", "--json"],
      ["ignore", "pipe", "inherit"],
    ),
  );
}

/** The digest the registry holds for a tag, or undefined when it has none. Cloudflare runs only digest-pinned images. */
async function digestOf(login, name, tag) {
  const response = await fetch(`https://${REGISTRY}/v2/${account}/${name}/manifests/${tag}`, {
    method: "HEAD",
    headers: {
      authorization: `Basic ${btoa(`${login.username}:${login.password}`)}`,
      accept:
        "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    },
  });
  if (response.status === 404) {
    return undefined;
  }
  const digest = response.headers.get("docker-content-digest");
  if (!response.ok || digest === null) {
    throw new Error(`Could not look up ${name}:${tag}: ${response.status}`);
  }
  return digest;
}

function buildAndPush(context, image) {
  if (!process.env["WORKERS_CI"]) {
    wrangler(["build", context, "--tag", image, "--push"], ["ignore", 2, "inherit"]);
    return;
  }
  // Workers Builds uses Docker's containerd store. Its separate `docker push` gives the
  // registry 30s to acknowledge a PUT; BuildKit's direct exporter can wait longer.
  const credentials = JSON.parse(
    wrangler(
      ["registries", "credentials", REGISTRY, "--pull", "--push", "--json"],
      ["ignore", "pipe", "inherit"],
    ),
  );
  const config = mkdtempSync(join(tmpdir(), "docker-"));
  try {
    const auth = btoa(`${credentials.username}:${credentials.password}`);
    writeFileSync(
      join(config, "config.json"),
      JSON.stringify({ auths: { [REGISTRY]: { auth } } }),
      { mode: 0o600 },
    );
    execFileSync(
      "docker",
      [
        "--config",
        config,
        "buildx",
        "build",
        "--network=host",
        "--platform=linux/amd64",
        "--provenance=false",
        "--tag",
        `${REGISTRY}/${account}/${image}`,
        "--push",
        context,
      ],
      { stdio: ["ignore", 2, "inherit"] },
    );
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
}

/** Whether Docker here can build. In a cloud sandbox it can't: it doesn't use the proxy, the only way to the internet. */
function canBuild() {
  if (process.env["WORKERS_CI"]) {
    return true;
  }
  if (process.env["GH_TOKEN"] === "added-by-egress") {
    return false;
  }
  try {
    execFileSync("docker", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function build({ name, tag, context }) {
  for (let attempt = 1; ; attempt++) {
    console.error(`Building ${name}:${tag}${attempt > 1 ? `, attempt ${attempt}` : ""}`);
    try {
      buildAndPush(context, `${name}:${tag}`);
      return;
    } catch (error) {
      // The registry sometimes times out on a layer's upload, and Docker gives up on the whole push. Built layers are
      // cached, and pushed ones skipped, so trying again costs little.
      if (attempt >= PUSH_ATTEMPTS) {
        throw error;
      }
    }
  }
}

const images = IMAGES.map((image) => ({ ...image, tag: fingerprint(image.context) }));
const digests = new Map();

/** The images that the registry doesn't have. */
async function missing() {
  const login = signIn();
  for (const { name, tag } of images.filter((image) => !digests.has(image.name))) {
    const digest = await digestOf(login, name, tag);
    if (digest !== undefined) {
      digests.set(name, digest);
    }
  }
  return images.filter(({ name }) => !digests.has(name));
}

const named = (list) => list.map(({ name, tag }) => `${name}:${tag}`);
const unpublished = await missing();
for (const { name, tag } of images.filter((image) => !unpublished.includes(image))) {
  console.error(`${name}:${tag} is already built`);
}
if (unpublished.length > 0 && canBuild()) {
  for (const image of unpublished) {
    build(image);
  }
  const [lost] = await missing();
  if (lost !== undefined) {
    throw new Error(`${lost.name}:${lost.tag} was built but is not in the registry`);
  }
} else if (unpublished.length > 0) {
  const names = named(unpublished).join(", ");
  say(`${names} isn't published yet`);
  try {
    await buildOnCloudflare(async () => named(await missing()), process.argv.includes("--publish"));
  } catch (error) {
    say(`not published: ${names}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
for (const { variable, name } of images) {
  const ref = `${REGISTRY}/${account}/${name}@${digests.get(name)}`;
  console.log(`export ${variable}='${ref.replaceAll("'", String.raw`'\''`)}'`);
}
