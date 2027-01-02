import { shortened } from "./clip.ts";
import type { AuthInteraction, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { SignInRow } from "./models";
import { formatError } from "./parse";

export type LoginAsk = {
  message: string;
  placeholder?: string;
  secret: boolean;
  isCode?: true;
  isOptional?: true;
  options?: Array<{ id: string; label: string }>;
  problem?: string;
};

export type WaitingLoginStep = {
  id: string;
  provider: string;
  state: "waiting";
  open?: { url: string; instructions?: string };
  code?: { url: string; text: string };
  takesLink?: true;
  /** The provider's page leads back to this installation, which then ends the sign-in by itself. */
  comesBack?: true;
  ask?: LoginAsk;
  note?: string;
};

export type DoneLoginStep = {
  id: string;
  provider: string;
  state: "done";
  row?: SignInRow;
  note?: string;
};

export type FailedLoginStep = {
  id: string;
  provider: string;
  state: "failed";
  error: string;
  takesLink?: true;
};

export type LoginStep = WaitingLoginStep | DoneLoginStep | FailedLoginStep;

export type RunLogin = (
  provider: string,
  interaction: AuthInteraction,
  type: AuthType,
) => Promise<SignInRow | void>;

export const BY_KEY = "api_key";

// OpenRouter sends the browser back to any https address (https://openrouter.ai/docs/guides/overview/auth/oauth). The
// others accept only the loopback address that their client is registered with.
const TAKE_ANY_ADDRESS: ReadonlySet<string> = new Set(["openrouter"]);

/** Where a provider's page leads back to, and whether that page covers the app, as on an iPhone's Home Screen. */
export type WayBack = { url: string; isOver: boolean };

const STATE = "model-";
export const isModelSignIn = (params: URLSearchParams): boolean =>
  params.get("state")?.startsWith(STATE) === true;

type Return = WayBack & { state: string; code: PromiseWithResolvers<string> };

type Session = {
  step: LoginStep;
  abort: AbortController;
  back?: Return;
  answer?: (text: string) => void;
  changed: PromiseWithResolvers<void>;
  startedAt: number;
};

const WITHOUT_A_BROWSER: ReadonlySet<string> = new Set(["copy_code", "device_code", "device-code"]);

// agent-default (not a user rule): 2026-12-26 — a provider's device code lasts 15 minutes.
const LASTS_MS = 20 * 60 * 1000;
// agent-default (not a user rule): 2026-12-26 — how long a call waits for the sign-in's next step before it answers anyway.
const STEP_MS = 20_000;
// agent-default (not a user rule): 2026-12-26 — well under the minute after which an idle Durable Object may leave memory.
const BEAT_MS = 15_000;

// agent-default (not a user rule): 2026-12-26 — a flow's own error may carry a request, an answer and a stack trace.
const MOST_ERROR = 300;

export function whyOf(error: unknown): string {
  const text = formatError(error);
  const said = /"error_description":\s*"([^"]+)"/.exec(text)?.[1];
  return said === undefined
    ? shortened(text.split("\n")[0] ?? "", MOST_ERROR)
    : `The provider said: ${said}`;
}

const isSettled = (step: LoginStep): boolean =>
  step.state !== "waiting" ||
  step.ask !== undefined ||
  step.code !== undefined ||
  (step.comesBack === true && step.open !== undefined);

function withWayBack(authorize: string, { url, state }: Return): string {
  const address = new URL(authorize);
  address.searchParams.set("callback_url", url);
  address.searchParams.set("state", state);
  return address.href;
}

const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=\/)/;

/** What is wrong with an address pasted for a code, if it can't have one: the page before the last, or the link itself. */
function problemWith(pasted: string, { ask, open }: WaitingLoginStep): string | undefined {
  const address = URL.parse(pasted.trim());
  if (address === null || !/^https?:$/.test(address.protocol)) {
    return undefined;
  }
  const { origin, pathname, searchParams } = address;
  const link = open === undefined ? null : URL.parse(open.url);
  const isLink = link?.origin === origin && link.pathname === pathname;
  if (!isLink && (searchParams.has("code") || searchParams.has("error"))) {
    return undefined;
  }
  const last = LOOPBACK.exec(ask?.placeholder ?? "")?.[0];
  return last === undefined
    ? "That address doesn’t contain a sign-in code. Paste the code shown after you sign in."
    : `That address doesn’t contain a sign-in code. Finish signing in, then copy the address of the page that won’t load. It starts with ${last}.`;
}

export class Logins {
  readonly #sessions = new Map<string, Session>();
  #beat: ReturnType<typeof setInterval> | undefined;
  readonly #run: RunLogin;
  readonly #now: () => number;

  constructor(run: RunLogin, now: () => number = Date.now) {
    this.#run = run;
    this.#now = now;
  }

  async start(provider: string, method?: string, wayBack?: WayBack): Promise<LoginStep> {
    this.#forgetOld();
    for (const [id, { step }] of this.#sessions) {
      if (step.provider === provider) {
        this.cancel(id);
      }
    }
    const back: Return | undefined =
      wayBack !== undefined && method !== BY_KEY && TAKE_ANY_ADDRESS.has(provider)
        ? { ...wayBack, state: `${STATE}${crypto.randomUUID()}`, code: Promise.withResolvers() }
        : undefined;
    back?.code.promise.catch(() => {});
    const session: Session = {
      step: {
        id: crypto.randomUUID(),
        provider,
        state: "waiting",
        ...(back !== undefined && { comesBack: true }),
      },
      abort: new AbortController(),
      ...(back !== undefined && { back }),
      changed: Promise.withResolvers(),
      startedAt: this.#now(),
    };
    this.#sessions.set(session.step.id, session);
    const change = (next: (step: LoginStep) => LoginStep) => {
      const updated = next(session.step);
      if (updated === session.step) {
        return;
      }
      session.step = updated;
      const { changed } = session;
      session.changed = Promise.withResolvers();
      changed.resolve();
      this.#stayWhileWaiting();
    };
    const changeWaiting = (next: (step: WaitingLoginStep) => WaitingLoginStep) =>
      change((step) => (step.state === "waiting" ? next(step) : step));
    const answers = new Set<string>();
    const withoutAnswers = (text: string) => {
      for (const answer of answers) {
        text = text.replaceAll(answer, "[hidden]");
      }
      return text;
    };
    const ask = (prompt: AuthPrompt, options?: Array<{ id: string; label: string }>) =>
      new Promise<string>((resolve, reject) => {
        const asked: LoginAsk = {
          message: withoutAnswers(prompt.message),
          secret: prompt.type === "secret",
          ...(prompt.type === "manual_code" && { isCode: true }),
          // Pi marks an optional prompt only in its text: "GitHub Enterprise URL/domain (blank for github.com)".
          ...(/\(blank for /.test(prompt.message) && { isOptional: true }),
          ...("placeholder" in prompt &&
            prompt.placeholder !== undefined && {
              placeholder: withoutAnswers(prompt.placeholder),
            }),
          ...(options !== undefined && { options }),
        };
        const over = () => {
          prompt.signal?.removeEventListener("abort", withdrawn);
          delete session.answer;
          changeWaiting(({ ask: _, ...rest }) => rest);
        };
        session.answer = (text) => {
          if ((prompt.type === "secret" || prompt.type === "manual_code") && text !== "") {
            answers.add(text);
          }
          over();
          resolve(text);
        };
        const withdrawn = () => {
          over();
          reject(new Error("No longer asked"));
        };
        if (prompt.signal?.aborted) {
          withdrawn();
          return;
        }
        prompt.signal?.addEventListener("abort", withdrawn, { once: true });
        changeWaiting((step) => ({ ...step, ask: asked }));
      });
    const interaction: AuthInteraction = {
      signal: session.abort.signal,
      prompt: async (prompt) => {
        if (back !== undefined && prompt.type === "manual_code") {
          const code = await back.code.promise;
          answers.add(code);
          return code;
        }
        if (prompt.type !== "select") {
          return ask(prompt);
        }
        const options = prompt.options.map(({ id, label }) => ({
          id,
          label: withoutAnswers(label),
        }));
        if (options.some(({ id }) => id === "browser")) {
          changeWaiting((step) => ({ ...step, takesLink: true }));
        }
        const chosen =
          options.find(({ id }) => id === method) ??
          (method === undefined ? options.find(({ id }) => WITHOUT_A_BROWSER.has(id)) : undefined);
        return chosen?.id ?? ask(prompt, options);
      },
      notify: (event) => {
        if (event.type === "auth_url") {
          const open = {
            url: back === undefined ? event.url : withWayBack(event.url, back),
            ...(event.instructions !== undefined && {
              instructions: withoutAnswers(event.instructions),
            }),
          };
          changeWaiting((step) => ({ ...step, open }));
        } else if (event.type === "device_code") {
          const code = {
            url: event.verificationUriComplete ?? event.verificationUri,
            text: event.userCode,
          };
          changeWaiting((step) => ({ ...step, code }));
        } else if (back === undefined) {
          changeWaiting((step) => ({ ...step, note: withoutAnswers(event.message) }));
        }
      },
    };
    this.#stayWhileWaiting();
    void this.#run(provider, interaction, method === BY_KEY ? "api_key" : "oauth").then(
      (row) =>
        change((step): DoneLoginStep => ({
          id: step.id,
          provider: step.provider,
          state: "done",
          ...(row !== undefined && { row }),
          ...(step.state === "waiting" && step.note !== undefined && { note: step.note }),
        })),
      (error: unknown) =>
        change((step): FailedLoginStep => ({
          id: step.id,
          provider: step.provider,
          state: "failed",
          error: whyOf(withoutAnswers(formatError(error))),
          ...((step.state === "waiting" || step.state === "failed") &&
            step.takesLink && { takesLink: true }),
        })),
    );
    return this.#settled(session);
  }

  step(id: string): LoginStep | undefined {
    this.#forgetOld();
    return this.#sessions.get(id)?.step;
  }

  async answer(id: string, text: string): Promise<LoginStep | undefined> {
    this.#forgetOld();
    const session = this.#sessions.get(id);
    if (session?.answer === undefined) {
      return session?.step;
    }
    const { step } = session;
    if (step.state === "waiting" && step.ask?.isCode) {
      const problem = problemWith(text, step);
      if (problem !== undefined) {
        session.step = { ...step, ask: { ...step.ask, problem } };
        return session.step;
      }
    }
    session.answer(text);
    return this.#settled(session);
  }

  /** Ends the sign-in whose provider led back here with `state`, and says how, and whether that page covers the app. */
  async cameBack(
    params: URLSearchParams,
  ): Promise<{ step: DoneLoginStep | FailedLoginStep; isOver: boolean } | undefined> {
    this.#forgetOld();
    const state = params.get("state");
    const session = [...this.#sessions.values()].find(({ back }) => back?.state === state);
    if (session?.back === undefined) {
      return undefined;
    }
    const { code, isOver } = session.back;
    const given = params.get("code");
    if (given) {
      code.resolve(given);
    } else {
      const why = params.get("error_description") ?? params.get("error");
      code.reject(new Error(why ?? "The provider didn’t return a sign-in code."));
    }
    while (session.step.state === "waiting") {
      await session.changed.promise;
    }
    return { step: session.step, isOver };
  }

  cancel(id: string): boolean {
    const session = this.#sessions.get(id);
    session?.abort.abort(new Error("Login cancelled"));
    const wasThere = this.#sessions.delete(id);
    this.#stayWhileWaiting();
    return wasThere;
  }

  // Cloudflare evicts a Durable Object about a minute after its last request, and these sign-ins with it, while the
  // person is still at the provider. A pending timer keeps it in memory.
  #stayWhileWaiting(): void {
    const waits = [...this.#sessions.values()].some(({ step }) => step.state === "waiting");
    if (waits && this.#beat === undefined) {
      this.#beat = setInterval(() => this.#forgetOld(), BEAT_MS);
    } else if (!waits && this.#beat !== undefined) {
      clearInterval(this.#beat);
      this.#beat = undefined;
    }
  }

  async #settled(session: Session): Promise<LoginStep> {
    const until = this.#now() + STEP_MS;
    while (!isSettled(session.step) && this.#now() < until) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, until - this.#now()));
      });
      await Promise.race([session.changed.promise, late]);
      clearTimeout(timer);
    }
    return session.step;
  }

  #forgetOld(): void {
    for (const [id, session] of this.#sessions) {
      if (this.#now() - session.startedAt > LASTS_MS) {
        this.cancel(id);
      }
    }
  }
}
