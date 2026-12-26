import { webRequest } from "../src/web.ts";

/** Where the development server keeps the page's modules, which a built page has under `/assets/`. */
const PAGE_MODULE = /^\/(?:@|web\/|src\/|clients\/|node_modules\/)/;

/**
 * Signs the page in with the API token, as Cloudflare Access can't here. Only the page and its own calls are, which the
 * Worker then holds to what the page may do; every other request needs a token of its own.
 */
export async function answerOffline(
  request: Request,
  env: Pick<Env, "API_TOKEN" | "ASSETS">,
  answer: (request: Request) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  if (PAGE_MODULE.test(url.pathname)) {
    return env.ASSETS.fetch(request);
  }
  const from = request.headers.get("sec-fetch-site");
  const isPage = webRequest(url) !== undefined && (from === "same-origin" || from === "none");
  if (!isPage || request.headers.has("authorization")) {
    return answer(request);
  }
  const signedIn = new Request(request);
  signedIn.headers.set("authorization", `Bearer ${env.API_TOKEN}`);
  return answer(signedIn);
}
