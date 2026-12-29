/**
 * Meta answers a request that has no `User-Agent` with a redirect to a web page. A Worker's `fetch` adds none, and Pi's
 * sign-in to Meta, which takes no `fetch` of ours, doesn't either.
 */
const META = ["https://auth.meta.com/", "https://api.meta.ai/"];

export function namedToMeta(send: typeof fetch): typeof fetch {
  return (input, init) => {
    if (typeof input !== "string" || !META.some((origin) => input.startsWith(origin))) {
      return send(input, init);
    }
    const headers = new Headers(init?.headers);
    if (!headers.has("user-agent")) {
      headers.set("user-agent", "cloud-agents");
    }
    return send(input, { ...init, headers });
  };
}
