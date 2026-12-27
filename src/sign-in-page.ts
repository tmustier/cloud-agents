import { timingSafeEqualStrings } from "./auth";

export const SIGN_IN_PATH = "/connectors/sign-in";

const escapeAttribute = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

async function signatureOf(url: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`sign-in ${url}`));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The address of a page at `origin` that opens `url` in the browser it is in, even where an app claims `url`. */
export async function signInLink(origin: string, url: string, secret: string): Promise<string> {
  const link = new URL(SIGN_IN_PATH, origin);
  link.searchParams.set("to", url);
  link.searchParams.set("signature", await signatureOf(url, secret));
  return link.href;
}

/** Answers an address made by `signInLink`; any other is refused, so that it leads nowhere we did not choose. */
export async function answerSignInLink(address: URL, secret: string): Promise<Response> {
  const url = address.searchParams.get("to") ?? "";
  const signature = address.searchParams.get("signature") ?? "";
  if (secret === "" || !timingSafeEqualStrings(await signatureOf(url, secret), signature)) {
    return new Response("This link is not one of ours. Start again from Settings.", {
      status: 400,
    });
  }
  const nonce = crypto.randomUUID();
  return new Response(signInPage(url, nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

// iOS gives an address, also one it is redirected to, to the app that claims it, and Superhuman's app claims its
// sign-in page. WebKit doesn't for a load that a frame of another origin began, which a sandboxed one is:
// `shouldOpenExternalURLsPolicyToPropagate` in https://github.com/WebKit/WebKit/blob/main/Source/WebCore/loader/DocumentLoader.cpp
export function signInPage(url: string, nonce: string): string {
  const script = `top.location.replace(${JSON.stringify(url).replaceAll("<", String.raw`\u003c`)})`;
  const frame = escapeAttribute(`<script nonce="${nonce}">${script}</script>`);
  return `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title><body style="font: 16px/1.45 system-ui, sans-serif; margin: 24px"><p>Opening the sign-in…</p><p><a href="${escapeAttribute(url)}" rel="noreferrer">Continue</a> if nothing happens. If an app opens instead, come back, hold that link and choose “Open in New Tab”.</p><iframe hidden title="Opens the sign-in" sandbox="allow-scripts allow-top-navigation" srcdoc="${frame}"></iframe></body></html>`;
}
