import { expect, it, vi, afterEach } from "vite-plus/test";
import { GitHubCopies } from "../src/github-copies.ts";
import { askGitHub } from "../src/project.ts";
afterEach(() => vi.unstubAllGlobals());

it("asks again, using the same copy only for a 304 on the same login, path and representation", async () => {
  const copies = new GitHubCopies();
  const observed: Array<string | null> = [];
  let body = "one";
  let refused = false;
  vi.stubGlobal("fetch", async (_url: string, opts: RequestInit) => {
    const tag = new Headers(opts.headers).get("if-none-match");
    observed.push(tag);
    if (refused) {
      return new Response("refused", { status: 403 });
    }
    return tag === body
      ? new Response(null, { status: 304 })
      : new Response(body, { headers: { etag: body } });
  });
  const ask = askGitHub("alice", copies);
  expect(await (await ask("/user")).text()).toBe("one");
  expect(await (await ask("/user")).text()).toBe("one");
  body = "two";
  expect(await (await ask("/user")).text()).toBe("two");
  refused = true;
  expect((await ask("/user")).status).toBe(403);
  refused = false;
  await ask("/user", "application/vnd.github.raw");
  await ask("/other");
  await askGitHub("bob", copies)("/user");
  expect(observed).toEqual([null, "one", "one", "two", null, null, null]);
});

it("answers with the copy while GitHub's limit is used up or it can't be reached", async () => {
  const copies = new GitHubCopies();
  let answer = (): Response => new Response(String(copies), { headers: { etag: "one" } });
  vi.stubGlobal("fetch", async () => answer());
  const ask = askGitHub("alice", copies);
  const first = await (await ask("/user")).text();
  answer = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
  expect(await (await ask("/user")).text()).toBe(first);
  expect((await ask("/other")).status).toBe(403);
  answer = () => {
    throw new TypeError("fetch failed");
  };
  expect(await (await ask("/user")).text()).toBe(first);
  await expect(ask("/other")).rejects.toThrow("fetch failed");
});

it("bounds copies across many distinct commits", async () => {
  const copies = new GitHubCopies();
  const read = async (path: string) =>
    copies.read(
      "token",
      path,
      "json",
      async () => new Response(new Uint8Array(3 * 1024 * 1024), { headers: { etag: "large" } }),
    );
  await read("a");
  await read("b");
  await copies.read("token", "a", "json", async (tag) => {
    expect(tag).toBeUndefined();
    return new Response(null, { status: 404 });
  });
});
