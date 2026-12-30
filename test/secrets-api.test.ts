import { describe, expect, it } from "vite-plus/test";
import { answerSecrets } from "../src/secrets-api.ts";
import type { SecretChange } from "../src/secrets.ts";

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

/** Records what reaches Control. */
async function ask(method: string, address: string, body?: unknown) {
  const calls = new Array<unknown>();
  const control = {
    secrets: async () => (calls.push("all"), []),
    secretsFor: async (repo?: string) => (calls.push({ for: repo ?? null }), []),
    saveSecret: async (change: SecretChange) => {
      calls.push(change);
      return { secret: { name: change.name, use: { kind: "env" as const }, updatedAt: 1 } };
    },
    takeSecret: async (name: string, repos?: Array<string>) => {
      calls.push({ removed: name, repos });
      return true;
    },
  };
  const url = new URL(`https://agents.example${address}`);
  const init = body === undefined ? { method } : { method, body: JSON.stringify(body) };
  const response = await answerSecrets(
    new Request(url, init),
    url,
    fake<Parameters<typeof answerSecrets>[2]>(control),
  );
  return { status: response.status, calls };
}

describe("whose secret a request is about", () => {
  const secret = { value: "v", use: { kind: "env" } };

  it("is said in the address, the same for every method", async () => {
    const put = await ask("PUT", "/secrets/KEY?repo=me%2Fshop", secret);
    expect(put).toEqual({ status: 200, calls: [{ name: "KEY", repos: ["me/shop"], ...secret }] });
    expect((await ask("PUT", "/secrets/KEY", secret)).calls).toEqual([{ name: "KEY", ...secret }]);
    const removed = await ask("DELETE", "/secrets/KEY?repo=me/shop");
    expect(removed.calls).toEqual([{ removed: "KEY", repos: ["me/shop"] }]);
    const both = await ask("DELETE", "/secrets/KEY?repo=me/shop&repo=me/site");
    expect(both.calls).toEqual([{ removed: "KEY", repos: ["me/shop", "me/site"] }]);
    expect((await ask("GET", "/secrets")).calls).toEqual(["all"]);
    expect((await ask("GET", "/secrets?repo=me/shop")).calls).toEqual([{ for: "me/shop" }]);
    expect((await ask("GET", "/secrets?repo=none")).calls).toEqual([{ for: null }]);
  });

  it("never becomes every agent by a slip", async () => {
    for (const query of ["?repo=", "?repo=%20", "?repo=shop", "?repo=none", "?repo=a/b&repo="]) {
      for (const [method, body] of [
        ["PUT", secret],
        ["DELETE", undefined],
      ] as const) {
        expect(await ask(method, `/secrets/KEY${query}`, body)).toEqual({ status: 400, calls: [] });
      }
    }
    expect(await ask("GET", "/secrets?repo=a/b&repo=c/d")).toEqual({ status: 400, calls: [] });
    for (const repo of ["me/shop", "", 7, null, ["me/shop"]]) {
      expect(await ask("PUT", "/secrets/KEY", { ...secret, repo })).toEqual({
        status: 400,
        calls: [],
      });
    }
  });
});
