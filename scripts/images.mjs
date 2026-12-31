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
const login = JSON.parse(
  wrangler(
    ["registries", "credentials", REGISTRY, "--pull", "--json"],
    ["ignore", "pipe", "inherit"],
  ),
);

/** The digest the registry holds for a tag, or undefined when it has none. Cloudflare runs only digest-pinned images. */
async function digestOf(name, tag) {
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

for (const { variable, name, context } of IMAGES) {
  const tag = fingerprint(context);
  let digest = await digestOf(name, tag);
  if (digest === undefined) {
    try {
      execFileSync("docker", ["version"], { stdio: "ignore" });
    } catch {
      throw new Error(
        `${name}:${tag} is not built yet and there is no Docker here to build it. Publish it with the build-images branch (README: Building an image before testing) or run scripts/test-copy.sh <name> on a machine with Docker and a Cloudflare login. Then retry here.`,
      );
    }
    for (let attempt = 1; ; attempt++) {
      console.error(`Building ${name}:${tag}${attempt > 1 ? `, attempt ${attempt}` : ""}`);
      try {
        buildAndPush(context, `${name}:${tag}`);
        break;
      } catch (error) {
        // The registry sometimes times out on a layer's upload, and Docker gives up on the whole push. Built layers are
        // cached, and pushed ones skipped, so trying again costs little.
        if (attempt >= PUSH_ATTEMPTS) {
          throw error;
        }
      }
    }
    digest = await digestOf(name, tag);
    if (digest === undefined) {
      throw new Error(`${name}:${tag} was built but is not in the registry`);
    }
  } else {
    console.error(`${name}:${tag} is already built`);
  }
  const ref = `${REGISTRY}/${account}/${name}@${digest}`;
  console.log(`export ${variable}='${ref.replaceAll("'", String.raw`'\''`)}'`);
}
