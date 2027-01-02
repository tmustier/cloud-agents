import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { BUILTIN_PROVIDERS, BUILTIN_SIGN_INS } from "../src/builtin-providers.ts";
import { modelProvider, signIns } from "../src/models.ts";

it("is what Pi's list of providers makes it", () => {
  execFileSync("node", ["scripts/model-providers.ts", "--check"], {
    cwd: join(import.meta.dirname, ".."),
    stdio: "pipe",
  });
});

it("loads each provider under the name Settings shows for it", async () => {
  expect(BUILTIN_SIGN_INS.map(({ provider }) => provider)).toEqual(Object.keys(BUILTIN_PROVIDERS));
  for (const { provider: id, name } of BUILTIN_SIGN_INS) {
    const provider = await modelProvider(id);
    expect(provider).toMatchObject({ id, name });
    expect(provider?.getModels().length).toBeGreaterThan(0);
  }
});

it("offers one sign-in to ChatGPT, and OpenAI by key alone", async () => {
  const rows = signIns().filter(({ provider }) => provider.startsWith("openai"));
  expect(rows).toEqual([
    { provider: "openai", name: "OpenAI", signsIn: false, takesKey: true },
    expect.objectContaining({ provider: "openai-codex", signsIn: true, takesKey: false }),
  ]);
  const { oauth } = (await modelProvider("openai"))?.auth ?? {};
  const signal = new AbortController().signal;
  await expect(oauth?.login({ signal, prompt: async () => "", notify: () => {} })).rejects.toThrow(
    "openai-codex",
  );
  const kept = { type: "oauth", access: "a", refresh: "r", expires: 0 } as const;
  expect(await oauth?.toAuth(kept)).toMatchObject({ apiKey: "a" });
});
