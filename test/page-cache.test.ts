import { runInNewContext } from "node:vm";
import { expect, it } from "vite-plus/test";
import { pageWorker } from "../scripts/page-worker.ts";
import { webRequest } from "../src/web.ts";
import { pageAt } from "../src/page-route.ts";
import { PLACE_PATHS } from "../web/places.ts";

const worker = await pageWorker();
const origin = "https://agents.example";
const script = "/assets/script.js";
const styles = "/assets/theme.css";
const shell = (title: string, file = script) =>
  `<meta name="files" content="${file} ${styles}"><title>${title}</title>`;

type Fetch = {
  request: { method: string; mode: string; url: string };
  respondWith: (response: Promise<Response>) => void;
};

function device() {
  const files = new Map<string, Response>();
  const calls: Array<string> = [];
  const cache = {
    keys() {
      calls.push("keys");
      return Array.from(files.keys(), (path) => new Request(origin + path));
    },
    match(path: string) {
      calls.push(`match ${path}`);
      return files.get(path)?.clone();
    },
    addAll(paths: Array<string>) {
      calls.push(`add ${paths.join(" ")}`);
      if (paths.includes("/missing")) {
        throw new Error("Missing file");
      }
      for (const path of paths) {
        files.set(path, new Response(path));
      }
    },
    put(path: string, answer: Response) {
      calls.push(`put ${path}`);
      files.set(path, answer);
    },
    delete(request: Request) {
      const path = new URL(request.url).pathname;
      calls.push(`delete ${path}`);
      return files.delete(path);
    },
  };
  let answer = new Response("network");
  let fetch: ((event: Fetch) => void) | undefined;
  runInNewContext(worker, {
    URL,
    self: {
      location: { origin },
      addEventListener(kind: string, on: (event: Fetch) => void) {
        if (kind === "fetch") {
          fetch = on;
        }
      },
    },
    caches: {
      open() {
        calls.push("open");
        return cache;
      },
    },
    fetch: () => answer.clone(),
  });
  function request(path: string, mode: string) {
    let result: Promise<Response> | undefined;
    fetch?.({
      request: { method: "GET", mode, url: origin + path },
      respondWith: (work) => {
        result = work;
      },
    });
    return result?.then((response) => response.text());
  }
  return {
    files,
    calls,
    open: (path: string) => request(path, "navigate"),
    refresh(html: string, headers?: HeadersInit) {
      answer = new Response(html, { headers });
      return request("/", "cors");
    },
  };
}

it("opens Cost offline and verifies an unchanged install once without rewriting the page", async () => {
  const { calls, open, refresh } = device();
  const page = shell("Agents");
  await refresh(page);
  expect(calls.splice(0)).toEqual(["open", "match /", "keys", `add ${script} ${styles}`, "put /"]);
  expect(await open("/cost")).toBe(page);
  expect(calls.splice(0)).toEqual(["open", "match /", "keys"]);
  expect(await refresh(page)).toBe(page);
  expect(calls).toEqual(["open", "match /", "keys"]);
});

it("opens the same deep links by a tap, in the Worker and from the installed copy", async () => {
  const { open, refresh } = device();
  const page = shell("Agents");
  await refresh(page);
  const id = "agent-1";
  for (const path of [
    ...Object.values(PLACE_PATHS),
    "/standing",
    "/new?project=abc",
    "/cost",
    "/usage",
    "/settings",
    "/settings/models",
    "/settings/secrets",
    `/a/${id}`,
    `/a/${id}/agents`,
    `/a/${id}/changes`,
    `/a/${id}/desktop`,
    `/a/${id}/portal/3000`,
    `/a/${id}/file/f_5?line=25`,
  ]) {
    const url = new URL(path, origin);
    const chatId = path.startsWith("/a/") ? id : undefined;
    expect(pageAt(url.pathname), path).toBeDefined();
    expect(webRequest(url), path).toEqual({ kind: "page", chatId });
    expect(await open(path), path).toBe(page);
  }
  for (const path of [
    "/api/list",
    "/models",
    "/portal/agent-1/3000",
    "/settings/extra/path",
    "/cost/x",
    "/a/",
    "/a/a1/file/",
    "/a/a1/file/a/b",
    "/a/a1/file/%2F",
    "/a/a1/portal/123456",
    `/a/${"x".repeat(101)}`,
    `/a/a1/file/${"x".repeat(101)}`,
  ]) {
    expect(pageAt(path), path).toBeUndefined();
    expect(webRequest(new URL(path, origin))?.kind, path).not.toBe("page");
    expect(await open(path), path).toBeUndefined();
  }
});

it("repairs a missing asset or a removed page, even with an unchanged release", async () => {
  const { calls, files, open, refresh } = device();
  const page = shell("Agents");
  await refresh(page);
  files.delete(styles);
  await refresh("network");
  expect(await open("/")).toBe("network");
  calls.length = 0;
  await refresh(page);
  expect(calls).toEqual(["open", "match /", "keys", `add ${styles}`]);
  files.delete("/");
  await refresh(page);
  expect(await open("/focus")).toBe(page);
});

it("keeps the working page on a failed release, then installs only the missing files and removes stale ones", async () => {
  const { calls, open, refresh } = device();
  await refresh(shell("First"));
  await expect(refresh(shell("Failed", "/missing"))).rejects.toThrow("Missing file");
  expect(await open("/settings/models")).toBe(shell("First"));
  calls.length = 0;
  const next = shell("Next", "/assets/next.js");
  await refresh(next);
  expect(calls).toEqual([
    "open",
    "match /",
    "keys",
    "add /assets/next.js",
    "put /",
    `delete ${script}`,
  ]);
  expect(await open("/a/a1")).toBe(next);
});

it("picks up changes to markup and security headers even when every asset is unchanged", async () => {
  const { files, open, refresh } = device();
  await refresh(shell("Before"));
  await refresh(shell("After"));
  expect(await open("/")).toBe(shell("After"));
  await refresh(shell("After"), { "content-security-policy": "default-src 'none'" });
  expect(files.get("/")?.headers.get("content-security-policy")).toBe("default-src 'none'");
});
