import { bytesOf, fromBase64Url, withOwnLinks } from "./mail-links";
import type { OwnApp } from "./connector-policy";
import { readOwnApp } from "./connector-policy";
import type { AskedBy } from "./sign-in-view";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse";

/** The owner's own sign-in to Gmail, which sends what they approve. Agents have no way to use it. */
export type GmailSender = {
  app: OwnApp;
  address: string;
  renewal: string;
  token: string;
  until: number;
};

/** A sign-in on its way, kept until Google sends the owner back. */
export type SenderAsk = {
  connector: string;
  app: OwnApp;
  verifier: string;
  returnsTo?: string;
  /** The agent that asked for it. */
  by?: AskedBy;
  createdAt?: number;
};

/** What an owner has to do before they can sign in, as for `NeededApp`. */
export type SenderSetup = { redirectUri: string; setup: string };

// Drafts, and sending them. It opens no other email.
const COMPOSE = "https://www.googleapis.com/auth/gmail.compose";
const MAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const TOKENS = "https://oauth2.googleapis.com/token";

export const SENDER_SETUP = "https://console.cloud.google.com/auth/clients/create";

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Where to sign in, and what to keep until Google answers under `state`. */
export async function askToSend(app: OwnApp, redirectUri: string) {
  const [state, verifier] = [`send-${random()}`, random()];
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: app.id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: `openid email ${COMPOSE}`,
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge: base64Url(new Uint8Array(hash)),
    code_challenge_method: "S256",
  }).toString();
  return { state, verifier, authUrl: url.href };
}

const said = async (response: Response) => {
  const text = await response.text();
  try {
    return parseJsonObject(text);
  } catch {
    return {};
  }
};

const problemIn = (body: Awaited<ReturnType<typeof said>>, status: number): string => {
  const { error, error_description: description } = body;
  const message = isJsonObject(error) ? error["message"] : (description ?? error);
  return typeof message === "string" ? message : `Google answered ${status}`;
};

async function tokens(
  app: OwnApp,
  of: Record<string, string>,
): Promise<
  { body: JsonObject; token: string; until: number } | { problem: string; isEnded: boolean }
> {
  const response = await fetch(TOKENS, {
    method: "POST",
    body: new URLSearchParams({ ...of, client_id: app.id, client_secret: app.secret }),
  });
  const body = await said(response);
  const { access_token: token, expires_in: seconds } = body;
  if (!response.ok || typeof token !== "string") {
    return {
      problem: problemIn(body, response.status),
      isEnded: body["error"] === "invalid_grant",
    };
  }
  const lasts = typeof seconds === "number" ? seconds : 0;
  return { body, token, until: Date.now() + lasts * 1000 };
}

/** Takes the code Google sent the owner back with. Throws an Error that says what is missing. */
export async function signedInToSend(
  { app, verifier }: SenderAsk,
  code: string,
  redirectUri: string,
): Promise<GmailSender> {
  const given = await tokens(app, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  if ("problem" in given) {
    throw new Error(given.problem);
  }
  const { body, token, until } = given;
  const { refresh_token: renewal, id_token: identity, scope } = body;
  if (typeof scope !== "string" || !scope.split(" ").includes(COMPOSE)) {
    throw new Error(
      "Google didn’t grant permission to send email. Sign in again and tick the box that allows it.",
    );
  }
  if (typeof renewal !== "string" || typeof identity !== "string") {
    throw new Error("Google didn’t return a refresh token. Sign in again.");
  }
  const { email } = parseJsonObject(fromBase64Url(identity.split(".")[1] ?? ""));
  if (typeof email !== "string") {
    throw new Error("Google didn’t return the account’s email address.");
  }
  // An app whose project hasn't turned on the Gmail API signs in all the same, and fails at the first email.
  const works = await fetch(`${MAIL}/profile`, { headers: { authorization: `Bearer ${token}` } });
  if (!works.ok) {
    throw new Error(problemIn(await said(works), works.status));
  }
  await works.body?.cancel();
  return { app, address: email.toLowerCase(), renewal, token, until };
}

/** The same sign-in with a new token. `isEnded` when Google takes it no longer, so that only its owner can go on. */
export async function renewed(
  sender: GmailSender,
): Promise<GmailSender | { problem: string; isEnded: boolean }> {
  const given = await tokens(sender.app, {
    grant_type: "refresh_token",
    refresh_token: sender.renewal,
  });
  if ("problem" in given) {
    return given;
  }
  const { body, token, until } = given;
  const { refresh_token: renewal } = body;
  return { ...sender, token, until, ...(typeof renewal === "string" && { renewal }) };
}

export async function forgetAtGoogle({ renewal }: GmailSender): Promise<void> {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    body: new URLSearchParams({ token: renewal }),
  });
  await response.body?.cancel();
}

/** Reads what `Control` keeps. */
export function parseSender(stored: string | undefined): GmailSender | undefined {
  const value = stored === undefined ? undefined : parseJsonObject(stored);
  const app = readOwnApp(value?.["app"]);
  if (value === undefined || app === undefined) {
    return undefined;
  }
  const { address, renewal, token, until } = value;
  return typeof address === "string" &&
    typeof renewal === "string" &&
    typeof token === "string" &&
    typeof until === "number"
    ? { app, address, renewal, token, until }
    : undefined;
}

/** A saved draft in one version, and its text as it was handed to Google. */
export type DraftToSend = { draftId: string; messageId: string; written: string };

/** `isSent` is unknown when Google's answer to the sending itself was lost. */
export type OwnSend =
  | { id: string; threadId: string }
  | { problem: string; isSent: false | "unknown" };

/**
 * Sends a saved draft with its own links back in place. `claim` is asked right before, and says whether this is the one
 * time that the approval may be used. `refused` starts over with another token, if it can.
 */
export async function sendDraft(
  { draftId, messageId, written }: DraftToSend,
  token: string,
  claim: () => Promise<boolean>,
  refused: (token: string) => Promise<OwnSend> | undefined,
): Promise<OwnSend> {
  const authorization = `Bearer ${token}`;
  const read = await fetch(`${MAIL}/drafts/${encodeURIComponent(draftId)}?format=raw`, {
    headers: { authorization },
  });
  const again = read.status === 401 ? refused(token) : undefined;
  if (again !== undefined) {
    await read.body?.cancel();
    return again;
  }
  const draft = await said(read);
  const message = isJsonObject(draft["message"]) ? draft["message"] : {};
  const { raw, threadId } = message;
  if (!read.ok || typeof raw !== "string") {
    const problem =
      read.status === 404
        ? "The draft isn’t in the account that sends what is approved."
        : problemIn(draft, read.status);
    return { problem, isSent: false };
  }
  if (message["id"] !== messageId) {
    return { problem: "The draft changed after the approval.", isSent: false };
  }
  const email = bytesOf(withOwnLinks(fromBase64Url(raw), written));
  if (!(await claim())) {
    return { problem: "This approval was already used.", isSent: "unknown" };
  }
  const mark = `mail-${crypto.randomUUID()}`;
  const about = JSON.stringify({
    id: draftId,
    message: typeof threadId === "string" ? { threadId } : {},
  });
  // Google takes an email of more than a few megabytes only this way.
  const sent = await fetch(
    "https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts/send?uploadType=multipart",
    {
      method: "POST",
      headers: { authorization, "content-type": `multipart/related; boundary=${mark}` },
      body: new Blob([
        `--${mark}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${about}\r\n--${mark}\r\ncontent-type: message/rfc822\r\n\r\n`,
        email,
        `\r\n--${mark}--`,
      ]),
    },
  );
  const answer = await said(sent);
  if (!sent.ok) {
    return {
      problem: problemIn(answer, sent.status),
      isSent: sent.status >= 500 ? "unknown" : false,
    };
  }
  const { id, threadId: thread } = answer;
  return {
    id: typeof id === "string" ? id : "",
    threadId: typeof thread === "string" ? thread : "",
  };
}
