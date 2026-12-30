import { Script } from "node:vm";
import { pageWorker } from "../scripts/page-worker.ts";

const worker = new Script(await pageWorker());
export const origin = "https://agents.example";

type Fetch = {
  request: { method: string; mode: string; url: string };
  respondWith: (response: Promise<Response>) => void;
};

export function device() {
  let refused: string | undefined;
  function call(operation: string) {
    calls.push(operation);
    if (refused === operation.split(" ")[0]) {
      throw new Error(`Cache refused ${operation}`);
    }
  }
  const files = new Map<string, Response>();
  const calls: Array<string> = [];
  const cache = {
    keys() {
      call("keys");
      return Array.from(files.keys(), (path) => new Request(origin + path));
    },
    match(path: string) {
      call(`match ${path}`);
      return files.get(path)?.clone();
    },
    addAll(paths: Array<string>) {
      call(`add ${paths.join(" ")}`);
      if (paths.includes("/missing")) {
        throw new Error("Missing file");
      }
      for (const path of paths) {
        files.set(path, new Response(path));
      }
    },
    put(path: string, answer: Response) {
      call(`put ${path}`);
      files.set(path, answer);
    },
    delete(request: Request) {
      const path = new URL(request.url).pathname;
      call(`delete ${path}`);
      return files.delete(path);
    },
  };
  let answer: Promise<Response> | undefined;
  let fetch: ((event: Fetch) => void) | undefined;
  worker.runInNewContext({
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
        call("open");
        return cache;
      },
    },
    fetch: () => answer ?? new Response("network"),
  });
  function request(path: string, mode: string, method = "GET") {
    let result: Promise<Response> | undefined;
    fetch?.({
      request: { method, mode, url: new URL(path, origin).href },
      respondWith: (work) => {
        result = work;
      },
    });
    return result?.then((response) => response.text());
  }
  return {
    files,
    calls,
    request,
    refuse(operation?: string) {
      refused = operation;
    },
    open: (path: string) => request(path, "navigate"),
    refresh(html: string | Promise<Response>, headers?: HeadersInit) {
      answer = typeof html === "string" ? Promise.resolve(new Response(html, { headers })) : html;
      const result = request("/", "cors");
      answer = undefined;
      if (result === undefined) {
        throw new Error("Worker missed a page refresh");
      }
      return result;
    },
  };
}
