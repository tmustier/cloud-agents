import type { DurableObjectCapability } from "agents/lifecycle";
import type { OwnApp } from "./connector-policy";
import {
  SENDER_SETUP,
  askToSend,
  forgetAtGoogle,
  parseSender,
  renewed,
  signedInToSend,
} from "./gmail-sender";
import type { GmailSender, SenderAsk, SenderSetup } from "./gmail-sender";
import { formatError } from "./parse";

const ASK = "senderAsk:";
const WHERE = "Your owner can sign in again in Settings, under Connections, Gmail.";

type Keep = {
  kv: SyncKvStorage;
  /** Where credentials are kept, by connector. */
  read: (connector: string) => string | undefined;
  write: (connector: string, sender: string) => void;
  forget: (connector: string) => void;
  callbackUrl: () => string;
  /** What a sign-in ends on when it goes back to no page. */
  page: (said: string) => string;
  locked: <T>(key: string, work: () => Promise<T>) => Promise<T>;
};

/** The owner's own sign-ins to Gmail, one for each connection to it, through which goes out what they approve. */
export class GmailSenders implements DurableObjectCapability {
  readonly #keep: Keep;

  constructor(keep: Keep) {
    this.#keep = keep;
  }

  of(connector: string): GmailSender | undefined {
    return parseSender(this.#keep.read(connector));
  }

  /** Starts a sign-in, or says what it needs first. */
  async connect(
    connector: string,
    { app: given, returnsTo }: { app?: OwnApp; returnsTo?: string },
  ): Promise<{ authUrl: string } | { needsApp: SenderSetup }> {
    const { kv, callbackUrl } = this.#keep;
    const redirectUri = callbackUrl();
    const app = given ?? this.of(connector)?.app;
    if (app === undefined) {
      return { needsApp: { redirectUri, setup: SENDER_SETUP } };
    }
    const { state, verifier, authUrl } = await askToSend(app, redirectUri);
    for (const [key] of kv.list({ prefix: ASK })) {
      kv.delete(key);
    }
    const ask: SenderAsk = {
      connector,
      app,
      verifier,
      ...(returnsTo !== undefined && { returnsTo }),
    };
    kv.put(`${ASK}${state}`, ask);
    return { authUrl };
  }

  /** Google sends the owner back to the address that all connectors share; `state` says that it is about this. */
  async onRequest({
    request,
  }: Parameters<NonNullable<DurableObjectCapability["onRequest"]>>[0]): Promise<
    Response | undefined
  > {
    const { kv, write, callbackUrl, page } = this.#keep;
    const { pathname, searchParams } = new URL(request.url);
    const key = `${ASK}${searchParams.get("state") ?? ""}`;
    const ask = pathname === "/connectors/callback" ? kv.get<SenderAsk>(key) : undefined;
    if (ask === undefined) {
      return undefined;
    }
    kv.delete(key);
    const answer = (said: string, status: number) =>
      new Response(page(said), {
        status,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    try {
      const code = searchParams.get("code");
      if (code === null) {
        throw new Error(searchParams.get("error") ?? "Google gave no code.");
      }
      const sender = await signedInToSend(ask, code, callbackUrl());
      write(ask.connector, JSON.stringify(sender));
      return ask.returnsTo === undefined
        ? answer(`What you approve now goes out from ${sender.address}.`, 200)
        : new Response(null, { status: 303, headers: { location: ask.returnsTo } });
    } catch (error) {
      return answer(`The Send button could not be set up: ${formatError(error)}`, 400);
    }
  }

  /** A token that sends, other than `stale`. */
  async token(connector: string, stale?: string): Promise<{ token: string } | { problem: string }> {
    return this.#keep.locked(`sender/${connector}`, async () => {
      const sender = this.of(connector);
      if (sender === undefined) {
        return { problem: `There is no sign-in to send with. ${WHERE}` };
      }
      // agent-default (not a user rule): 2026-12-29 — one that ends within a minute may end on the way.
      if (sender.token !== stale && sender.until > Date.now() + 60_000) {
        return { token: sender.token };
      }
      const next = await renewed(sender);
      if ("problem" in next) {
        return {
          problem: next.isEnded ? `Google ended the sign-in to send with. ${WHERE}` : next.problem,
        };
      }
      this.#keep.write(connector, JSON.stringify(next));
      return { token: next.token };
    });
  }

  /** Ends one, here and at Google. */
  async disconnect(connector: string): Promise<boolean> {
    const sender = this.of(connector);
    if (sender === undefined) {
      return false;
    }
    this.#keep.forget(connector);
    await forgetAtGoogle(sender).catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- it is gone here, and the owner can end it in their Google account.
      console.warn("Google did not end a sign-in", formatError(error));
    });
    return true;
  }
}
