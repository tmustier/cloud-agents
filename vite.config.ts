import { join } from "node:path";
import cloudflareLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

const piRoam = join(import.meta.dirname, "node_modules/@earendil-works/pi-roam");

export default defineConfig({
  publicDir: "web/public",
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
      {
        find: /^.*\/pi-roam-code\.js$/,
        replacement: join(import.meta.dirname, "src/pi-session/pi-roam-code.ts"),
      },
    ],
  },
  plugins: process.env["VITEST"] ? [] : [cloudflare()],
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
        files: ["cli/**/*.ts", "scripts/**/*.mjs"],
        rules: {
          "eslint/no-console": "off",
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    include: process.env["E2E"] === "1" ? ["test/**/*.e2e.test.ts"] : ["test/**/*.test.ts"],
    exclude: process.env["E2E"] === "1" ? [] : ["test/**/*.e2e.test.ts"],
  },
});
