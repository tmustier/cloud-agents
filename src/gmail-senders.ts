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
import { signInAnswer } from "./sign-in-page";
import type { SignInEnd } from "./sign-in-page";
import type { AskedBy, SignInNews } from "./sign-in-view";

const ASK = "senderAsk:";
const ENDED = "senderEnded:";
const endedKey = (connector: string) => `${ENDED}${connector}`;
// agent-default (not a user rule): 2026-12-31 — matches Directory's OAuth callback lifetime.
export const SENDER_ASK_TTL_MS = 30 * 60_000;
const WHERE =
  "connect_account signs in again, or your owner does it from ask_owner's `connect`, or in Settings, under Connections, Gmail.";
const ALLOWS = "Manage drafts and send the emails you approve, not open your other mail";

export type GmailSenderState = "none" | "active" | "revoked";

type Keep = {
  kv: SyncKvStorage;
  /** Where credentials are kept, by connector. */
  read: (connector: string) => string | undefined;
  write: (connector: string, sender: string) => void;
  forget: (connector: string) => void;
  /** Apps that agents made, until a sign-in through them worked. */
  apps: {
    read: (connector: string) => OwnApp | undefined;
    forget: (connector: string) => void;
  };
  /** The address that a connection reaches, when Google says it. */
  accountOf: (connector: string) => Promise<string | undefined>;
  /** Tells the agent that asked for a sign-in how it went. */
  tell: (by: AskedBy, news: SignInNews) => void;
  callbackUrl: () => string;
  settings: string | undefined;
  locked: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  now?: () => number;
};

/** The owner's own sign-ins to Gmail, one for each connection to it, through which goes out what they approve. */
export class GmailSenders implements DurableObjectCapability {
  readonly #keep: Keep;
  readonly #now: () => number;

  constructor(keep: Keep) {
    this.#keep = keep;
    this.#now = keep.now ?? Date.now;
  }

  of(connector: string): GmailSender | undefined {
    return parseSender(this.#keep.read(connector));
  }

  hasEnded(connector: string): boolean {
    return this.#keep.kv.get<boolean>(endedKey(connector)) === true;
  }

  stateOf(connector: string): GmailSenderState {
    if (this.of(connector) === undefined) {
      return "none";
    }
    return this.hasEnded(connector) ? "revoked" : "active";
  }

  /** The app that a sign-in goes through: the one an agent made for it last, when an agent asks for it. */
  appOf(connector: string, isForAgent: boolean): OwnApp | undefined {
    const made = isForAgent ? this.#keep.apps.read(connector) : undefined;
    return made ?? this.of(connector)?.app;
  }

  /** Starts a sign-in, or says what it needs first. */
  async connect(
    connector: string,
    { app: given, returnsTo, by }: { app?: OwnApp; returnsTo?: string; by?: AskedBy },
  ): Promise<{ authUrl: string } | { needsApp: SenderSetup }> {
    const { kv, callbackUrl } = this.#keep;
    const redirectUri = callbackUrl();
    const app = given ?? this.appOf(connector, by !== undefined);
    if (app === undefined) {
      return { needsApp: { redirectUri, setup: SENDER_SETUP } };
    }
    const { state, verifier, authUrl } = await askToSend(app, redirectUri);
    const now = this.#now();
    this.#pruneExpired(now);
    this.#cancelPending(connector);
    const ask: SenderAsk = {
      connector,
      app,
      verifier,
      createdAt: now,
      ...(returnsTo !== undefined && { returnsTo }),
      ...(by !== undefined && { by }),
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
    const { kv, write, callbackUrl, settings, apps, tell } = this.#keep;
    const { pathname, searchParams } = new URL(request.url);
    const key = `${ASK}${searchParams.get("state") ?? ""}`;
    const ask = pathname === "/connectors/callback" ? kv.get<SenderAsk>(key) : undefined;
    if (ask === undefined) {
      return undefined;
    }
    kv.delete(key);
    const now = this.#now();
    const answer = (end: Pick<SignInEnd, "worked" | "title" | "detail">) =>
      signInAnswer({ ...end, settings, isOver: ask.returnsTo === undefined });
    if (ask.createdAt !== undefined && now - ask.createdAt > SENDER_ASK_TTL_MS) {
      const detail = "This sign-in link has expired. Start again.";
      if (ask.by !== undefined) {
        tell(ask.by, { connector: ask.connector, service: "Gmail", problem: detail });
      }
      return answer({ worked: false, title: "Your Send button isn’t set up", detail });
    }
    try {
      const code = searchParams.get("code");
      if (code === null) {
        throw new Error(searchParams.get("error") ?? "Google didn’t return a sign-in code.");
      }
      const sender = await signedInToSend(ask, code, callbackUrl());
      await this.#checkAccount(ask, sender);
      write(ask.connector, JSON.stringify(sender));
      kv.delete(endedKey(ask.connector));
      if (apps.read(ask.connector)?.secret === ask.app.secret) {
        apps.forget(ask.connector);
      }
      if (ask.by !== undefined) {
        tell(ask.by, {
          connector: ask.connector,
          service: "Gmail",
          serviceId: "gmail",
          purpose: "send",
          account: sender.address,
          allows: ALLOWS,
          where: ask.by.where,
          at: now,
        });
      }
      return ask.returnsTo === undefined
        ? answer({
            worked: true,
            title: "Your Send button is on",
            detail: `What you approve now goes out from ${sender.address}.`,
          })
        : new Response(null, { status: 303, headers: { location: ask.returnsTo } });
    } catch (error) {
      if (ask.by !== undefined) {
        const { connector } = ask;
        tell(ask.by, { connector, service: "Gmail", problem: formatError(error) });
      }
      return answer({
        worked: false,
        title: "Your Send button isn’t set up",
        detail: formatError(error),
      });
    }
  }

  // agent-rule (not a user rule): 2026-12-30 — drafts are in the connection's account, so another could send none of them.
  // When Google doesn't say which that is, an agent can't put another account in place of the one that sends now.
  async #checkAccount({ connector, by }: SenderAsk, sender: GmailSender): Promise<void> {
    const reached = await this.#keep.accountOf(connector);
    const expected = reached ?? (by === undefined ? undefined : this.of(connector)?.address);
    if (expected !== undefined && expected !== sender.address) {
      await forgetAtGoogle(sender).catch(() => {});
      throw new Error(
        `This connection is to ${expected}, and the sign-in was as ${sender.address}. Sign in as ${expected}.`,
      );
    }
  }

  /** A token that sends, other than `stale`. */
  async token(connector: string, stale?: string): Promise<{ token: string } | { problem: string }> {
    return this.#keep.locked(`sender/${connector}`, async () => {
      const sender = this.of(connector);
      if (sender === undefined) {
        return { problem: `There is no sign-in to send with. ${WHERE}` };
      }
      if (this.hasEnded(connector)) {
        return { problem: `The Gmail sign-in for sending has expired. ${WHERE}` };
      }
      // agent-default (not a user rule): 2026-12-29 — one that ends within a minute may end on the way.
      if (sender.token !== stale && sender.until > this.#now() + 60_000) {
        return { token: sender.token };
      }
      const next = await renewed(sender);
      if ("problem" in next) {
        if (next.isEnded) {
          this.#keep.kv.put(endedKey(connector), true);
        }
        return {
          problem: next.isEnded
            ? `The Gmail sign-in for sending has expired. ${WHERE}`
            : next.problem,
        };
      }
      this.#keep.kv.delete(endedKey(connector));
      this.#keep.write(connector, JSON.stringify(next));
      return { token: next.token };
    });
  }

  #pruneExpired(now: number): void {
    const { kv } = this.#keep;
    for (const [key, ask] of kv.list<SenderAsk>({ prefix: ASK })) {
      if (ask.createdAt !== undefined && now - ask.createdAt > SENDER_ASK_TTL_MS) {
        kv.delete(key);
      }
    }
  }

  #cancelPending(connector: string): void {
    const { kv } = this.#keep;
    for (const [key, ask] of kv.list<SenderAsk>({ prefix: ASK })) {
      if (ask.connector === connector) {
        kv.delete(key);
      }
    }
  }

  /** Ends one, here and at Google. */
  async disconnect(connector: string): Promise<boolean> {
    this.#pruneExpired(this.#now());
    this.#cancelPending(connector);
    this.#keep.kv.delete(endedKey(connector));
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
