import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { BUILTIN_PROVIDERS, BUILTIN_SIGN_INS } from "../src/builtin-providers.ts";
import { modelProvider } from "../src/models.ts";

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
