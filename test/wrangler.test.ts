import { expect, it, vi } from "vite-plus/test";
import { wranglerDiagnostic } from "../src/wrangler";

const account = "b".repeat(32);
const signedOut = "You are not authenticated. Please run `wrangler login`.";
const output = (text: string) => [{ type: "text" as const, text }];

it.each([
  ["npx wrangler whoami", signedOut, 0],
  ["./node_modules/.bin/wrangler whoami --json", '{"loggedIn":false}', 1],
  [
    "npx wrangler deploy --name preview",
    "it's necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work.",
    1,
  ],
  [
    "npx wrangler auth token --json",
    "Not logged in. Please run `wrangler login` to authenticate.",
    1,
  ],
  ["npx cf workers list", "No authentication token found. Run 'cf auth login'", 1],
  ["cf whoami", '{"authenticated": false, "error": "Not logged in"}', 1],
] as const)(
  "checks managed reads for %s without replaying or changing the outcome",
  async (command, text, exitCode) => {
    const probe = vi.fn(async (_request: Request) =>
      Response.json({ success: true, result: { subdomain: "example" } }),
    );
    const original = {
      output: output(text),
      isError: exitCode !== 0,
      structuredOutput: { exitCode },
    };
    const result = await wranglerDiagnostic(command, original, account, probe);
    expect(probe).toHaveBeenCalledTimes(1);
    const request = probe.mock.calls[0]?.[0];
    expect(request?.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${account}/workers/subdomain`,
    );
    expect(request?.method).toBe("GET");
    expect(request?.headers.get("authorization")).toBe("Bearer set-by-cloud-agents");
    expect(result).toMatchObject(original);
    const note = result?.diagnostics?.[0]?.message;
    expect(note).toContain(
      `CLOUDFLARE_API_TOKEN=set-by-cloud-agents CLOUDFLARE_ACCOUNT_ID=${account}`,
    );
    expect(note).toContain("writes weren't tested");
    expect(note).toContain("not cloud-agents itself");
    expect(note).toContain("scripts/test-copy.sh");
    expect(note).toContain("npm run test:e2e");
  },
);

it("distinguishes Cloudflare and network errors from a missing key and keeps upstream bodies private", async () => {
  for (const [reply, reason] of [
    [new Response("upstream-secret", { status: 403 }), "HTTP 403"],
    [
      new Response("Blocked by sandbox egress allowlist: api.cloudflare.com", { status: 403 }),
      "allowlist",
    ],
    [new Response("Platform credentials cannot be routed", { status: 503 }), "cannot be routed"],
    [
      Response.json({ success: false, result: { subdomain: "upstream-secret" } }),
      "unexpected response",
    ],
  ] as const) {
    const result = await wranglerDiagnostic(
      "wrangler whoami",
      { output: output(signedOut) },
      account,
      async () => reply,
    );
    const note = result?.diagnostics?.[0]?.message;
    expect(note).toContain(reason);
    expect(note).not.toMatch(/upstream-secret|Settings|set-by-cloud-agents/);
  }
});

it("leaves permission failures, signed-in users and unrelated programs alone", async () => {
  const probe = vi.fn<() => Promise<Response>>();
  for (const [command, text] of [
    ["npx wrangler deploy", "Cloudflare deploy refused: Not this account"],
    ["wrangler whoami", "You are logged in with an Account API Token"],
    ["cat error.log", signedOut],
    ["cat src/wrangler.ts", signedOut],
  ] as const) {
    expect(
      await wranglerDiagnostic(command, { output: output(text) }, account, probe),
    ).toBeUndefined();
  }
  expect(probe).not.toHaveBeenCalled();
});
