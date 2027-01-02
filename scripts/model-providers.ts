// npm run providers [-- --check]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { adapted, BY_KEY_ONLY } from "../src/provider-adapters.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = "src/builtin-providers.ts";
const PI = "@earendil-works/pi-ai/providers";

/** The module and the function that make each provider of `builtinProviders`, in its order, as Pi's file names them. */
function makers(): Array<{ module: string; name: string }> {
  const all = readFileSync(join(ROOT, "node_modules", PI, "../dist/providers/all.js"), "utf8");
  const modules = new Map(
    Array.from(
      all.matchAll(/^import \{ (\w+) \} from "\.\/([\w-]+)\.js";$/gm),
      ([, name = "", module = ""]) => [name, module] as const,
    ),
  );
  const list =
    /export function builtinProviders\(\) \{\s*return \[([^\]]*)\];/.exec(all)?.[1] ?? "";
  return Array.from(list.matchAll(/(\w+)\(\)/g), ([, name = ""]) => {
    const module = modules.get(name);
    if (module === undefined) {
      throw new Error(`Pi's providers/all.js imports no ${name}`);
    }
    return { module, name };
  });
}

function signIn({ id, name, auth }: Provider) {
  const oauth = BY_KEY_ONLY.has(id) ? undefined : auth.oauth;
  return {
    provider: id,
    name,
    ...(oauth?.isSubscription === true && { subscription: oauth.name }),
    signsIn: oauth !== undefined,
    takesKey: auth.apiKey?.login !== undefined,
  };
}

function generated(): string {
  const made = makers();
  const providers = builtinProviders();
  if (made.length !== providers.length) {
    throw new Error(
      `Pi's providers/all.js lists ${made.length} providers and makes ${providers.length}`,
    );
  }
  const offered = providers
    .map((provider, at) => ({ provider, from: made[at] }))
    .filter(({ provider }) => provider.getModels().length > 0);
  const rows = offered.map(({ provider }) => `  ${JSON.stringify(signIn(adapted(provider)))},`);
  const loaders = offered.map(
    ({ provider, from }) =>
      `  ${JSON.stringify(provider.id)}: async () => (await import("${PI}/${from?.module}")).${from?.name}(),`,
  );
  return `// Written by \`npm run providers\` from Pi's list of providers. test/builtin-providers.test.ts fails while it is out of date.
import type { Provider } from "@earendil-works/pi-ai";

/** What Settings shows of each provider, known without loading it. */
export const BUILTIN_SIGN_INS: ReadonlyArray<{
  provider: string;
  name: string;
  subscription?: string;
  signsIn: boolean;
  takesKey: boolean;
}> = [
${rows.join("\n")}
];

/**
 * Pi's providers, each in a part of the build that loads when it is first asked for: a provider's module reads and
 * flattens its whole list of models as it loads, 1.2 MB of JSON for all of them, and a deployment uses a few.
 */
export const BUILTIN_PROVIDERS = {
${loaders.join("\n")}
} satisfies { [id: string]: () => Promise<Provider> };
`;
}

const text = execFileSync(join(ROOT, "node_modules/.bin/vp"), ["fmt", "--stdin-filepath", OUT], {
  cwd: ROOT,
  input: generated(),
  encoding: "utf8",
});
const path = join(ROOT, OUT);
if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== text) {
    process.stderr.write(`${OUT} is out of date with Pi's providers: run \`npm run providers\`.\n`);
    process.exit(1);
  }
} else {
  writeFileSync(path, text);
}
