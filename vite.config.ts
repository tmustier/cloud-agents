import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import cloudflareLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { build } from "rolldown";
import { defineConfig } from "vite-plus";
import type { Plugin } from "vite-plus";
import { pluginOptions, shortMinutes } from "./offline/config.ts";

function choiceInputs() {
  const hash = createHash("sha256");
  for (const path of [
    ...readdirSync("src/choices")
      .filter((path) => path.endsWith(".ts"))
      .sort()
      .map((file) => `src/choices/${file}`),
    "src/agent-rules.ts",
    "src/models.ts",
    "src/wrangler.ts",
    "src/connector-policy.ts",
    "src/connector-question.ts",
    "node_modules/@earendil-works/pi-ai/package.json",
    "node_modules/@earendil-works/pi-durable/package.json",
  ]) {
    hash.update(path).update(readFileSync(path));
  }
  return hash.digest("hex");
}

const piRoam = join(import.meta.dirname, "node_modules/@earendil-works/pi-roam");
const piRoamCode = {
  find: /^.*\/pi-roam-code\.js$/,
  replacement: join(import.meta.dirname, "src/pi-session/pi-roam-code.ts"),
};
// The development server bundles dependencies apart from the Worker's code, where `resolve.alias` doesn't reach.
const inDependencies = {
  rolldownOptions: {
    plugins: [
      {
        name: "pi-roam-code",
        resolveId: (source: string) =>
          piRoamCode.find.test(source) ? piRoamCode.replacement : null,
      },
    ],
  },
};

const reader = {
  name: "runner-read",
  async load(id: string) {
    if (!id.endsWith("/runner-read.mjs?bundle")) {
      return null;
    }
    const input = id.slice(0, -"?bundle".length);
    const { output } = await build({
      input,
      platform: "node",
      write: false,
      output: { format: "esm", minify: true },
    });
    const [chunk] = output;
    if (
      output.length !== 1 ||
      chunk?.type !== "chunk" ||
      chunk.imports.some((id) => !id.startsWith("node:"))
    ) {
      throw new Error("Expected a self-contained runner reader");
    }
    return `export default ${JSON.stringify(chunk.code)}`;
  },
};

/** Names every built file in the page, for the service worker that keeps them all on the device. */
const namedFiles: Plugin = {
  name: "named-files",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (_html, { bundle = {} }) => {
      const files = Object.keys(bundle).flatMap((file) =>
        file.startsWith("assets/") && !file.endsWith(".map") ? [`/${file}`] : [],
      );
      return [
        { tag: "meta", attrs: { name: "files", content: files.join(" ") }, injectTo: "head" },
      ];
    },
  },
};

export default defineConfig((run) => ({
  publicDir: "web/public",
  define: {
    CHOICE_INPUTS: JSON.stringify(choiceInputs()),
    WORKER_REVISION: JSON.stringify(process.env["WORKER_REVISION"] ?? "local"),
  },
  resolve: {
    alias: [
      { find: /^pi-roam-plugins\//, replacement: `${piRoam}/plugins/` },
      {
        find: "pi-durable-image",
        replacement: join(
          import.meta.dirname,
          "node_modules/@earendil-works/pi-durable/dist/tools/image.js",
        ),
      },
      piRoamCode,
    ],
  },
  ssr: { optimizeDeps: inDependencies },
  plugins: [
    reader,
    namedFiles,
    ...(process.env["VITEST"] ? [] : [shortMinutes(), cloudflare(pluginOptions(run))]),
  ],
  fmt: {
    ignorePatterns: [".cloudflare/**", ".wrangler/**", "clients/**", "container/**", "docs/**"],
  },
  lint: {
    extends: [cloudflareLint],
    env: cloudflareLint.env,
    ignorePatterns: [
      ...cloudflareLint.ignorePatterns,
      ".cloudflare/**",
      ".wrangler/**",
      "clients/**",
      "container/**",
      "docs/**",
    ],
    overrides: [
      {
        files: ["cloudflare.config.ts"],
        rules: {
          // cf 1.0 requires a namespace import with `{ type: "cf-worker" }` for the Worker entrypoint.
          "import/no-namespace": "off",
        },
      },
      {
        files: ["cli/**/*.ts", "scripts/**/*.mjs", "offline/start.ts", "offline/pi.ts"],
        rules: {
          "eslint/no-console": "off",
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  test: process.env["SUITE"]
    ? {
        tags: [{ name: "smoke" }, { name: "redeploy" }],
        include: [`test/${process.env["SUITE"]}.e2e.test.ts`],
      }
    : { include: ["test/**/*.test.ts"], exclude: ["test/**/*.e2e.test.ts"] },
}));
