import { shortened } from "./clip.ts";
import type { AuthInteraction, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { SignInRow } from "./models";
import { formatError } from "./parse";

/** What the person has to answer. With `options`, one of their ids. */
export type LoginAsk = {
  message: string;
  placeholder?: string;
  secret: boolean;
  /** Whether no answer is one too. */
  isOptional?: true;
  options?: Array<{ id: string; label: string }>;
};

export type WaitingLoginStep = {
  id: string;
  provider: string;
  state: "waiting";
  /** A page of the provider to open. */
  open?: { url: string; instructions?: string };
  /** A code to type on the page at `url`. */
  code?: { url: string; text: string };
  /** Whether the provider also signs in by a link whose last page is pasted here. */
  takesLink?: true;
  ask?: LoginAsk;
  note?: string;
};

export type DoneLoginStep = {
  id: string;
  provider: string;
  state: "done";
  /** The saved sign-in once this flow is done. */
  row?: SignInRow;
  note?: string;
};

export type FailedLoginStep = {
  id: string;
  provider: string;
  state: "failed";
  error: string;
  /** Whether the provider also signs in by a link whose last page is pasted here. */
  takesLink?: true;
};

/** What a sign-in waits for, as the page shows it (`GET /logins/:id`). */
export type LoginStep = WaitingLoginStep | DoneLoginStep | FailedLoginStep;

/** Runs a provider's sign-in with `interaction`, or asks for its key, and keeps what it ends with. */
export type RunLogin = (
  provider: string,
  interaction: AuthInteraction,
  type: AuthType,
) => Promise<SignInRow | void>;

/** The method that asks for a provider's key, and whatever else it needs with one, rather than signing in. */
export const BY_KEY = "api_key";

type Session = {
  step: LoginStep;
  abort: AbortController;
  answer?: (text: string) => void;
  /** Resolves when `step` next changes. */
  changed: PromiseWithResolvers<void>;
  startedAt: number;
};

/** The ways of signing in that need no browser on the machine that asks, by the names pi-ai's flows give them. */
const WITHOUT_A_BROWSER: ReadonlySet<string> = new Set(["copy_code", "device_code", "device-code"]);

// agent-default (not a user rule): 2026-12-26 — a provider's device code lasts 15 minutes.
const LASTS_MS = 20 * 60 * 1000;
// agent-default (not a user rule): 2026-12-26 — how long a call waits for the sign-in's next step before it answers anyway.
const STEP_MS = 20_000;
// agent-default (not a user rule): 2026-12-26 — well under the minute after which an idle Durable Object may leave memory.
const BEAT_MS = 15_000;

// agent-default (not a user rule): 2026-12-26 — a flow's own error may carry a request, an answer and a stack trace.
const MOST_ERROR = 300;

/** Why a sign-in failed, in a line: what the provider said where the flow quotes it, or the start of its error. */
export function whyOf(error: unknown): string {
  const text = formatError(error);
  const said = /"error_description":\s*"([^"]+)"/.exec(text)?.[1];
  return said === undefined
    ? shortened(text.split("\n")[0] ?? "", MOST_ERROR)
    : `The provider said: ${said}`;
}

/** Whether the sign-in can only go on once the person has done something. */
const isSettled = (step: LoginStep): boolean =>
  step.state !== "waiting" || step.ask !== undefined || step.code !== undefined;

/**
 * Sign-ins in progress, each a provider's own flow whose questions and links go to the page. They live in memory: one
 * that the Worker's restart ends has to be started again.
 */
export class Logins {
  readonly #sessions = new Map<string, Session>();
  #beat: ReturnType<typeof setInterval> | undefined;
  readonly #run: RunLogin;
  readonly #now: () => number;

  constructor(run: RunLogin, now: () => number = Date.now) {
    this.#run = run;
    this.#now = now;
  }

  /** Starts a sign-in, by `method` where the provider offers several. Answers once it waits for the person. */
  async start(provider: string, method?: string): Promise<LoginStep> {
    this.#forgetOld();
    for (const [id, { step }] of this.#sessions) {
      if (step.provider === provider) {
        this.cancel(id);
      }
    }
    const session: Session = {
      step: { id: crypto.randomUUID(), provider, state: "waiting" },
      abort: new AbortController(),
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
          // Pi says it in words alone: "GitHub Enterprise URL/domain (blank for github.com)".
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
            url: event.url,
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
        } else {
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

  /** Gives the sign-in what it asked for. Answers once it is over or waits for the person again. */
  async answer(id: string, text: string): Promise<LoginStep | undefined> {
    this.#forgetOld();
    const session = this.#sessions.get(id);
    if (session?.answer === undefined) {
      return session?.step;
    }
    session.answer(text);
    return this.#settled(session);
  }

  cancel(id: string): boolean {
    const session = this.#sessions.get(id);
    session?.abort.abort(new Error("Login cancelled"));
    const wasThere = this.#sessions.delete(id);
    this.#stayWhileWaiting();
    return wasThere;
  }

  /**
   * A Durable Object that waits only for its next request leaves memory after about a minute, and these sign-ins
   * with it, while their person is still at the provider. A pending timer keeps it.
   */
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
