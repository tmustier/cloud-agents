import { gzipSync } from "node:zlib";
import { build } from "vite-plus";
import { expect, it, vi } from "vite-plus/test";
import { webRequest } from "../src/web.ts";
import { pageWorker } from "../scripts/page-worker.ts";
import { scriptIn } from "../web/page-script.ts";

const long = (colour: string) =>
  colour.length === 4 ? colour.replaceAll(/[^#]/g, "$&$&") : colour;

async function page(change?: "hooks.ts" | "page.css") {
  const sizes = new Map<string, number>();
  let html = "";
  let worker = "";
  await build({
    mode: "production",
    logLevel: "error",
    build: { write: false, reportCompressedSize: false },
    plugins: [
      {
        name: "change-one-line",
        enforce: "pre",
        transform(source, id) {
          if (change === undefined || !id.endsWith(`/web/${change}`)) {
            return null;
          }
          const edit =
            change === "page.css" ? "body { --test-color: red }" : 'document.title = "Changed";';
          return `${source}\n${edit}`;
        },
      },
      {
        name: "measure-page",
        enforce: "post",
        generateBundle(_options, bundle) {
          for (const file of Object.values(bundle)) {
            if (file.fileName === "notifications.js" && file.type === "asset") {
              worker = Buffer.from(file.source).toString();
            }
            if (file.fileName === "index.html" && file.type === "asset") {
              html = Buffer.from(file.source).toString();
            } else if (file.fileName.startsWith("assets/")) {
              sizes.set(
                `/${file.fileName}`,
                gzipSync(file.type === "chunk" ? file.code : file.source).length,
              );
            }
          }
        },
      },
    ],
  });
  expect(worker).toBe(await pageWorker());
  const cloud = html.indexOf('id="opening"');
  const styles = [...html.matchAll(/<link [^>]*rel="stylesheet"[^>]*>/g)];
  expect(cloud).toBeGreaterThan(0);
  expect(styles.map(([tag]) => tag)).toEqual([
    expect.stringContaining("/assets/page-"),
    expect.stringContaining("/assets/controls-"),
  ]);
  const script = html.indexOf('<script type="module"');
  for (const { index } of styles) {
    expect(index).toBeGreaterThan(cloud);
    expect(index).toBeLessThan(script);
  }
  const fluff = /<path[^>]*class="fluff"[^>]*>/.exec(html.slice(cloud, script))?.[0];
  const atDusk = ["cloud", "cloud-edge"].flatMap(
    (name) =>
      new RegExp(`--${name}:([^;}]+)`)
        .exec(html)?.[1]
        ?.match(/#[\da-f]{3,6}/gi)
        ?.slice(-1) ?? [],
  );
  expect(atDusk).toHaveLength(2);
  const drawn = fluff?.match(/#[\da-f]{3,6}/gi) ?? [];
  expect(drawn.map(long)).toEqual(atDusk.map(long));
  const files = /<meta name="files" content="([^"]+)"/.exec(html)?.[1]?.split(" ") ?? [];
  expect(files.length).toBeGreaterThan(0);
  expect(files.toSorted()).toEqual(
    [...sizes.keys()]
      .filter(
        (path) =>
          /^\/assets\/[^/]+$/.test(path) &&
          (!/\.(?:woff2|wasm)$/.test(path) || path.startsWith("/assets/fast_render-")),
      )
      .sort(),
  );
  expect(files).toContainEqual(expect.stringMatching(/^\/assets\/fast_render-[\w-]+\.wasm$/));
  const shell = new Map<string, number>();
  for (const file of files) {
    expect(webRequest(new URL(file, "https://agents.example"))).toEqual({ kind: "file" });
    shell.set(file, sizes.get(file) ?? 0);
  }
  return { shell, entry: scriptIn(html) };
}

it("reuses most of the installed page after a one-line change to shared code or style", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const { shell: before, entry } = await page();
    const { shell: after } = await page("hooks.ts");
    let fetched = 0;
    let reused = 0;
    for (const [file, bytes] of after) {
      if (before.has(file)) {
        reused += bytes;
      } else {
        fetched += bytes;
      }
    }
    expect(fetched).toBeGreaterThan(0);
    expect(reused, `${fetched} new bytes, ${reused} reused (gzip)`).toBeGreaterThan(fetched);
    const styled = await page("page.css");
    expect(styled.entry).not.toBe(entry);
    const changes = [...styled.shell.keys()].filter(
      (path) => !before.has(path) && path !== styled.entry,
    );
    expect(changes).toEqual([expect.stringMatching(/\.css$/)]);
  } finally {
    vi.unstubAllEnvs();
  }
});
