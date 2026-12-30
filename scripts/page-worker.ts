import { join } from "node:path";
import { build } from "rolldown";
import type { Plugin } from "vite-plus";

const name = "notifications.js";

/** The classic service worker at its stable address, with the page matcher bundled into it. */
export async function pageWorker(): Promise<string> {
  const { output } = await build({
    input: join(import.meta.dirname, "../web/page-worker.js"),
    write: false,
    output: { format: "iife", minify: true },
  });
  const [worker] = output;
  if (output.length !== 1 || worker?.type !== "chunk" || worker.imports.length > 0) {
    throw new Error("Expected a self-contained service worker");
  }
  return worker.code;
}

export const installedPage: Plugin = {
  name: "installed-page",
  async generateBundle() {
    if (this.environment.name === "client") {
      this.emitFile({ type: "asset", fileName: name, source: await pageWorker() });
    }
  },
  configureServer(server) {
    server.middlewares.use(`/${name}`, (_request, response, next) => {
      pageWorker()
        .then((script) => {
          response.setHeader("Content-Type", "text/javascript");
          response.end(script);
        })
        .catch(next);
    });
  },
};
