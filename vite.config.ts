import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import cloudflareLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { build } from "rolldown";
import type { CodeSplittingGroup } from "rolldown";
import { defineConfig } from "vite-plus";
import type { Plugin } from "vite-plus";
import { pluginOptions, shortMinutes } from "./offline/config.ts";
import { testWorkers } from "./scripts/test-workers.ts";
import { runtimeAssets } from "./scripts/guest-packages.ts";
import { guestSkills } from "./scripts/guest-skills.ts";
import { sailboxPackages, squashfsTools } from "./scripts/debian-packages.ts";
import { controlNames } from "./scripts/control-names.ts";
import { installedPage } from "./scripts/page-worker.ts";
import { narrowUpsert } from "./patches/pi-durable-narrow-upsert.ts";
import { partialFlagIndexes } from "./patches/pi-durable-partial-flag-indexes.ts";
import { recentTalk } from "./patches/pi-durable-recent-talk.ts";

const piRoam = join(import.meta.dirname, "node_modules/@earendil-works/pi-roam");
const piRoamCode = {
  find: /^.*\/pi-roam-code\.js$/,
  replacement: join(import.meta.dirname, "src/pi-session/pi-roam-code.ts"),
};
// AWS's packages name their build for `fetch` in a `browser` field, which a Worker's bundle leaves out, and in part under
// `exports`, which it heeds. Half of each does not work.
const awsWithFetch = { find: /^\.\/runtimeConfig$/, replacement: "./runtimeConfig.browser" };
// The development server bundles dependencies apart from the Worker's code, where `resolve.alias` doesn't reach.
const inDependencies = {
  rolldownOptions: {
    plugins: [
      narrowUpsert,
      partialFlagIndexes,
      recentTalk,
      {
        name: "pi-roam-code",
        resolveId: (source: string) =>
          piRoamCode.find.test(source) ? piRoamCode.replacement : null,
      },
      {
        name: "aws-with-fetch",
        resolveId: (source: string, importer: string | undefined) =>
          awsWithFetch.find.test(source) && importer !== undefined
            ? join(dirname(importer), `${awsWithFetch.replacement}.js`)
            : null,
      },
    ],
  },
};

// A deployment's own list of what its agents can do, in place of `src/features/enabled.ts` (docs/features.md).
const ownFeatures = process.env["CLOUD_AGENTS_FEATURES"]
  ? [
      {
        find: /^\.\/features\/enabled$/,
        replacement: resolve(process.env["CLOUD_AGENTS_FEATURES"]),
      },
    ]
  : [];

// A deployment's own ways of the page, in place of `web/habits/enabled.ts` (docs/habits.md).
const ownHabits = process.env["CLOUD_AGENTS_HABITS"]
  ? [
      {
        find: /^\.\/habits\/enabled\.ts$/,
        replacement: resolve(process.env["CLOUD_AGENTS_HABITS"]),
      },
    ]
  : [];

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

const pageChunks: Array<CodeSplittingGroup> = [
  { name: "page", test: /\/web\/.*\.css$/, tags: ["$initial"] },
  { name: "controls", test: "/node_modules/", tags: ["$initial"] },
  { name: "copy", test: "/elanor-react/dist/copy-button/" },
  { name: "editor", test: /\/elanor-react\/dist\/(?:composer|image-viewer|image-grid)\// },
  { name: "markdown", test: "/elanor-markdown/dist/core/" },
  { name: "waymote", test: "/vendor/waymote/" },
  { name: "sheets", test: /\/node_modules\/(?:fflate|ssf)\// },
  { name: "protocol", test: /\/(?:src|clients\/pi-roam\/shared)\//, tags: ["$initial"] },
  { name: "icons", test: /\/web\/(?:icons\.tsx|maker-logos\.ts)$/, tags: ["$initial"] },
  {
    name: "shared",
    // Vite's helper for dynamic imports would otherwise make lazy screens import the entry, which names every screen.
    test: /vite\/preload-helper|\/web\/(?!main\.tsx)/,
    tags: ["$initial"],
  },
];

const loadOrder = (tag: string) =>
  tag.startsWith("<script") ? 2 : tag.includes("/assets/controls-") ? 1 : 0;

const readers = join(import.meta.dirname, "node_modules");
const versionOf = (name: string): string =>
  /"version": "([^"]+)"/.exec(readFileSync(join(readers, name, "package.json"), "utf8"))?.[1] ??
  "0";
const READERS = {
  pdf: `assets/pdf-${versionOf("pdfjs-dist")}`,
  word: `assets/word-${versionOf("mammoth")}`,
  prettier: `assets/prettier-${versionOf("prettier")}`,
};

/**
 * The libraries that draw PDFs, Word files and crammed code, as they come, under their own versions: a page from before a release still
 * finds them, and devices need not keep them.
 */
const fileReaders: Plugin = {
  name: "file-readers",
  apply: "build",
  generateBundle() {
    if (this.environment.name !== "client") {
      return;
    }
    const emit = (folder: string, from: string, files: ReadonlyArray<string>) => {
      for (const file of files) {
        this.emitFile({
          type: "asset",
          fileName: `${folder}/${file}`,
          source: readFileSync(join(readers, from, file)),
        });
      }
    };
    emit(READERS.pdf, "pdfjs-dist/legacy/build", [
      "pdf.min.mjs",
      "pdf.worker.min.mjs",
      "pdf.renderer.min.mjs",
    ]);
    for (const folder of ["cmaps", "standard_fonts", "wasm"]) {
      const files = readdirSync(join(readers, "pdfjs-dist", folder));
      emit(
        READERS.pdf,
        `pdfjs-dist/${folder}`,
        files.filter((file) => /\.(?:bcmap|pfb|ttf)$|_nowasm_fallback\.js$/.test(file)),
      );
    }
    emit(READERS.word, "mammoth", ["mammoth.browser.min.js"]);
    emit(READERS.prettier, "prettier", ["standalone.mjs"]);
    emit(READERS.prettier, "prettier/plugins", ["babel.mjs", "estree.mjs", "postcss.mjs"]);
  },
};

/**
 * V8 keeps the text of every module it loads, at one byte a character while all of them are in Latin-1 and at two for
 * the whole file from its first character outside. The minifier escapes those in strings; this fails the build for one
 * it has to leave, in a tagged template or a comment it keeps.
 */
const oneByteServer: Plugin = {
  name: "one-byte-server",
  apply: "build",
  generateBundle(_, bundle) {
    if (this.environment.name === "client") {
      return;
    }
    for (const [file, chunk] of Object.entries(bundle)) {
      const at = chunk.type === "chunk" ? chunk.code.search(/[^\0-\u007f]/) : -1;
      if (chunk.type === "chunk" && at !== -1) {
        this.error(
          `${file} has a character outside ASCII, which doubles what the server holds of it: ${JSON.stringify(chunk.code.slice(Math.max(0, at - 60), at + 20))}`,
        );
      }
    }
  },
};

const TOUCH_ICON = /href="(\/web\/touch-icon\.\w+\.png)"/;
const MANIFEST = "manifest.webmanifest";
const inPage = (file: string) =>
  `data:image/png;base64,${readFileSync(join(import.meta.dirname, file), "base64")}`;
const manifest = () =>
  readFileSync(join(import.meta.dirname, "web/public", MANIFEST), "utf8").replaceAll(
    /"\/icon\.png[^"]*"/g,
    JSON.stringify(inPage("web/public/icon.png")),
  );

/**
 * Puts the home-screen icons in the page and its manifest themselves. iOS 27 asks for an icon at an address without the
 * page's cookies, so a sign-in in front of the page, such as Cloudflare Access, refuses it and iOS shows a letter.
 */
const homeScreenIcons: Plugin = {
  name: "home-screen-icons",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => html.replace(TOUCH_ICON, (_, file: string) => `href="${inPage(file)}"`),
  },
  generateBundle() {
    if (this.environment.name === "client") {
      this.emitFile({ type: "asset", fileName: MANIFEST, source: manifest() });
    }
  },
  configureServer(server) {
    server.middlewares.use(`/${MANIFEST}`, (_request, response) => {
      response.setHeader("Content-Type", "application/manifest+json");
      response.end(manifest());
    });
  },
};

/**
 * Files the service worker needs for a complete page, without the readers, the terminal and the colours of code. The
 * browser picks fallback fonts by glyph and device. The page waits for the Markdown renderer before it draws: an iPhone
 * asks the network again on every reload for a file that isn't kept.
 */
const notKept = /\.(?:map|woff2)$|\/(?!fast_render-)[^/]+\.wasm$/;
const namedFiles: Plugin = {
  name: "named-files",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (html, { bundle = {} }) => {
      const files = Object.keys(bundle).flatMap((file) =>
        /^assets\/[^/]+$/.test(file) && !notKept.test(file) ? [`/${file}`] : [],
      );
      // Vite hoists these above the opening cloud and emits dependency styles first. Keep the import
      // order from main.tsx, and the script last: WebKit can run it before a later stylesheet arrives.
      const assets = /<link rel="stylesheet"[^>]*>|<script type="module"[^>]*><\/script>/g;
      const app = (html.match(assets) ?? []).sort((a, b) => loadOrder(a) - loadOrder(b)).join("\n");
      return {
        html: html.replaceAll(assets, "").replace("</body>", () => `${app}</body>`),
        tags: [
          { tag: "meta", attrs: { name: "files", content: files.join(" ") }, injectTo: "head" },
        ],
      };
    },
  },
};

// Cloudflare's plugin has a `.wasm` import give a compiled module; Node, where the unit tests run, would instantiate it.
const quickjsInNode: Plugin = {
  name: "quickjs-in-node",
  enforce: "pre",
  resolveId: (source) => (source === "quickjs-wasi/quickjs.wasm" ? "\0quickjs" : null),
  load: (id) =>
    id === "\0quickjs"
      ? `import { readFileSync } from "node:fs";
export default new WebAssembly.Module(readFileSync(${JSON.stringify(join(import.meta.dirname, "node_modules/quickjs-wasi/quickjs.wasm"))}));`
      : null,
};

// The first browsers with `light-dark()`, which the page's sky needs unrewritten: rewritten, a colour is settled at the
// root and no part of the page can be dusk by day.
const LIGHT_DARK_BROWSERS = ["chrome123", "edge123", "firefox120", "safari17.5", "ios17.5"];

export default defineConfig((run) => ({
  publicDir: "web/public",
  environments: {
    client: {
      build: {
        cssTarget: LIGHT_DARK_BROWSERS,
        rolldownOptions: { output: { codeSplitting: { groups: pageChunks } } },
      },
    },
    ssr: {
      build: {
        rolldownOptions: {
          optimization: { inlineConst: false },
          output: {
            minify: {
              compress: true,
              // `agents` keeps a Durable Object's class name with its jobs, and stack traces name functions.
              mangle: { keepNames: true },
              codegen: { removeWhitespace: true, asciiOnly: true },
            },
          },
        },
      },
    },
  },
  define: {
    WORKER_REVISION: JSON.stringify(process.env["WORKER_REVISION"] ?? "local"),
    PDF_READER: JSON.stringify(`/${READERS.pdf}/`),
    PRETTIER: JSON.stringify(`/${READERS.prettier}/`),
    WORD_READER: JSON.stringify(`/${READERS.word}/mammoth.browser.min.js`),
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
      awsWithFetch,
      ...ownFeatures,
      ...ownHabits,
    ],
  },
  ssr: { optimizeDeps: inDependencies },
  plugins: [
    narrowUpsert,
    partialFlagIndexes,
    recentTalk,
    reader,
    {
      name: "guest-skills",
      apply: (_config, { command, mode }) =>
        command === "build" && mode !== "offline" && !process.env["VITEST"],
      configEnvironment(name) {
        if (name === "client") {
          return;
        }
        return {
          define: {
            GUEST_SKILLS: JSON.stringify(guestSkills(join(import.meta.dirname, "container"), true)),
          },
        };
      },
    },
    {
      name: "linux-daemon",
      apply: (_config, { command, mode }) =>
        command === "build" && mode !== "offline" && !process.env["VITEST"],
      async generateBundle() {
        if (this.environment.name === "client") {
          const executable = join(
            import.meta.dirname,
            "node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env",
          );
          this.emitFile({
            type: "asset",
            fileName: "machine/pi-env.gz",
            source: gzipSync(readFileSync(executable)),
          });
          this.emitFile({
            type: "asset",
            fileName: "machine/sailbox-squashfuse.gz",
            source: await sailboxPackages(),
          });
          this.emitFile({
            type: "asset",
            fileName: "machine/squashfs-tools.gz",
            source: await squashfsTools(),
          });
          for (const asset of await runtimeAssets()) {
            this.emitFile({ type: "asset", ...asset });
          }
        }
      },
    },
    controlNames,
    oneByteServer,
    fileReaders,
    homeScreenIcons,
    namedFiles,
    installedPage,
    ...(process.env["VITEST"] ? [quickjsInNode] : [shortMinutes(), cloudflare(pluginOptions(run))]),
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
        // agent-default (not a user rule): 2026-12-29 — Vitest runs 5 concurrent tests at a time by default. A live test
        // mostly waits for its own agent or sandbox, so all of them start at once.
        maxConcurrency: 100,
      }
    : {
        // On GitHub Vitest would otherwise add a reporter that says each failure once more; scripts/ci.ts does it for all suites.
        reporters: ["default"],
        include: [
          process.env["PROPERTY_SECONDS"] ? "test/**/*.property.test.ts" : "test/**/*.test.ts",
        ],
        maxWorkers: testWorkers("unit"),
        exclude: ["test/**/*.e2e.test.ts"],
        // agent-default (not a user rule): 2026-12-29 — some start real programs, which took over Vitest's 5 s on a
        // machine that ran another suite too. It only takes time from a test that hangs.
        testTimeout: Math.max(60_000, Number(process.env["PROPERTY_SECONDS"] ?? 0) * 10_000),
        // So that the patch of pi-durable in patches/ applies to it here too.
        server: { deps: { inline: [/@earendil-works\/pi-durable/] } },
      },
}));
