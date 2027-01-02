import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { CLOUDFLARE_PLACEHOLDER, cloudflareReadError } from "./egress-policy";
import { isJsonObject } from "./parse";

function signedOut(command: string, output: string): boolean {
  if (/(?:^|[\s/;(|&])wrangler(?:@\S+)?\s+[\w-]/.test(command)) {
    return (
      /(?:not authenticated|not logged in)\. Please run `wrangler login`/i.test(output) ||
      output.includes("CLOUDFLARE_API_TOKEN environment variable for wrangler to work") ||
      (/\bwhoami\b/.test(command) && output.trim() === '{"loggedIn":false}')
    );
  }
  return (
    /(?:^|[\s/;(|&])cf(?:@\S+)?\s+[\w-]/.test(command) &&
    ((output.includes("No authentication token found.") && output.includes("cf auth login")) ||
      (/\bwhoami\b/.test(command) &&
        /"authenticated":\s*false,\s*"error":\s*"Not logged in"/.test(output)))
  );
}

async function checkLogin(
  account: string,
  send: (request: Request) => Promise<Response>,
): Promise<string> {
  const check = "Sandbox deploy login: reading workers.dev settings";
  try {
    const response = await send(
      new Request(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/subdomain`, {
        headers: { authorization: CLOUDFLARE_PLACEHOLDER },
      }),
    );
    if (!response.ok) {
      return await cloudflareReadError(response, check);
    }
    const data: unknown = await response.json();
    if (
      !isJsonObject(data) ||
      data["success"] !== true ||
      !isJsonObject(data["result"]) ||
      typeof data["result"]["subdomain"] !== "string"
    ) {
      return `${check} returned an unexpected response.`;
    }
    return (
      "The CLI checked its local login. The sandbox's managed login read workers.dev settings successfully; writes weren't tested. " +
      `For the owner's other Workers and test copies, not cloud-agents itself, the shell setup is \`export CLOUDFLARE_API_TOKEN=set-by-cloud-agents CLOUDFLARE_ACCOUNT_ID=${account}\` (placeholder). ` +
      "In the cloud-agents checkout, `scripts/test-copy.sh <name>` and `npm run test:e2e` set this up themselves."
    );
  } catch {
    return `${check} could not be verified.`;
  }
}

// Wrangler prints a sign-in prompt, even after a successful `wrangler whoami`, without checking the sandbox's managed login.
export async function wranglerDiagnostic(
  command: string,
  result: ToolExecutionResult,
  account: string,
  send: (request: Request) => Promise<Response>,
): Promise<ToolExecutionResult | undefined> {
  if (!result.output?.some((item) => item.type === "text" && signedOut(command, item.text))) {
    return undefined;
  }
  const message = await checkLogin(account, send);
  return {
    ...result,
    diagnostics: [
      ...(result.diagnostics ?? []),
      { severity: "info", code: "cloudflare_login", message },
    ],
  };
}
