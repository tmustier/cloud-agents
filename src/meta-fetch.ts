// Meta answers a request that has no `User-Agent` with a redirect to a web page. A Worker's `fetch` adds none, and
// neither does Pi's sign-in to Meta, which doesn't use our `fetch`.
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
