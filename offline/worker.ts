import worker from "../src/index.ts";
import { outside } from "./outside.ts";

export * from "../src/index.ts";

globalThis.fetch = outside;

/** Where the development server keeps the page's modules, which a built page has under `/assets/`. */
const PAGE_MODULE = /^\/(?:@|web\/|src\/|clients\/|node_modules\/)/;

export default {
  /** Signs the browser in with the API token, as Cloudflare Access can't here. */
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (PAGE_MODULE.test(url.pathname)) {
      return env.ASSETS.fetch(request);
    }
    const isFromPage =
      request.headers.get("authorization") === null && request.headers.has("sec-fetch-site");
    if (!isFromPage) {
      return worker.fetch(request, env, ctx);
    }
    const signedIn = new Request(request);
    signedIn.headers.set("authorization", `Bearer ${env.API_TOKEN}`);
    return worker.fetch(signedIn, env, ctx);
  },
} satisfies ExportedHandler<Env>;
