import { join } from "node:path";
import cloudflareLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { offlineOptions } from "./offline/config.ts";

const piRoam = join(import.meta.dirname, "node_modules/@earendil-works/pi-roam");

export default defineConfig(({ mode }) => ({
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
  plugins: process.env["VITEST"] ? [] : [cloudflare(mode === "offline" ? offlineOptions() : {})],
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
        files: ["cli/**/*.ts", "scripts/**/*.mjs", "offline/start.ts"],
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
