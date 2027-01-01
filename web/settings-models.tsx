import { Button, ButtonLink, CopyButton, Input } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LoginAsk, LoginStep } from "../src/logins.ts";
import type { SignInRow } from "../src/models.ts";
import type { CustomApi } from "../src/own-providers.ts";
import { mayHavePlan } from "../src/plan-limits.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import { signInsChanged, useAction } from "./hooks.ts";

import { RowsCover } from "./in-order.tsx";
import { AgainIcon, KeyIcon, SignOutIcon } from "./icons.tsx";
import { MakerLogo } from "./maker-logo.tsx";
import { Notice } from "./notice.tsx";
import { backText, PlanBar, PlanBarCover, PlanUnread, usageAge } from "./plan-limits.tsx";
import { Act, dayOf, Group, Item, SaveForm } from "./settings-part.tsx";
import type { usePlansLeft } from "./plan-limits.tsx";
import type { Answered } from "./question.ts";

// agent-default (not a user rule): 2026-12-26 — how often the page asks whether a code was typed in at the provider.
const POLL_MS = 2000;

/** pi-ai's name for signing in with a link whose last page is pasted here, for when a code can't be used. */
const BY_LINK = "browser";
/** Asks for the provider's key, and whatever else it needs with one. */
const BY_KEY = "api_key";

const RADIUS = "radius";
/** Shown before you add one. The others are found under "Add provider". */
const USUAL: ReadonlySet<string> = new Set([
  RADIUS,
  "anthropic",
  "antigravity",
  "openai-codex",
  "opencode-go",
  "xai",
]);

const isListed = ({ provider, signedIn, isCustom }: SignInRow): boolean =>
  signedIn !== undefined || isCustom === true || USUAL.has(provider);

/** Where a sign-in made for a program on your computer ends, which a browser elsewhere can't load. */
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)\b/;

const firstStep = ({ signsIn }: SignInRow): string => (signsIn ? "Sign in" : "Add key");

function stateOf(row: SignInRow): string {
  return row.signedIn === undefined
    ? firstStep(row)
    : row.signedIn.type === "oauth"
      ? "Signed in"
      : "API key";
}

/** A provider's name and its plan, which come as "OpenAI (ChatGPT Plus/Pro)". */
function namesOf({ name, subscription }: SignInRow): { name: string; detail?: string } {
  const [, company, plan] = /^(.+) \((.+)\)$/.exec(subscription ?? "") ?? [];
  return company !== undefined && plan !== undefined
    ? { name: company, detail: plan }
    : {
        name,
        ...(subscription !== undefined && subscription !== name && { detail: subscription }),
      };
}

const byName = (a: SignInRow, b: SignInRow): number =>
  namesOf(a).name.localeCompare(namesOf(b).name);

/** What can be used of a provider that you sign in to. */
function waysOf(row: SignInRow): string {
  const { detail = "subscription" } = namesOf(row);
  const account =
    row.subscription === undefined ? "Account" : detail.slice(0, 1).toUpperCase() + detail.slice(1);
  return row.takesKey ? `${account} or API key` : account;
}

// agent-default (not a user rule): 2026-12-30 — the rows that stand in for providers: the width of each name in percent, and whether what is left of a plan stands below.
const COVER_ROWS = [
  { width: 34, hasPlan: true },
  { width: 48, hasPlan: true },
  { width: 28, hasPlan: true },
  { width: 22, hasPlan: false },
];

function CoverRow({ width, hasPlan }: { width: number; hasPlan: boolean }) {
  return (
    <div className="item">
      <div className="item-head">
        <span className="ghost mark" />
        <span className="what">
          <span>
            <span className="ghost" style={{ inlineSize: `${width}%` }} />
          </span>
          <span className="quiet">
            <span className="ghost" style={{ inlineSize: `${width + 16}%` }} />
          </span>
        </span>
      </div>
      {hasPlan && (
        <div className="item-body">
          <PlanBarCover />
        </div>
      )}
    </div>
  );
}

/** Stands in for the providers until they are read, laid out as they will be. */
export function SignInsCover() {
  return (
    <>
      <div className="settings-card">
        <CoverRow width={26} hasPlan />
      </div>
      <div className="settings-card">
        {COVER_ROWS.map((row) => (
          <CoverRow key={row.width} {...row} />
        ))}
      </div>
      <RowsCover rows={2} />
    </>
  );
}

function changedSignIn(provider: string, row: SignInRow | undefined) {
  answers.signIns.change((rows) => {
    const rest = rows.filter((one) => one.provider !== provider);
    return row === undefined ? rest : [...rest, row];
  });
  if (row?.signedIn === undefined) {
    answers.credentials.change((stored) => stored.filter((one) => one.provider !== provider));
  }
  answers.limits.change((limits) => {
    const { [provider]: _previous, ...plans } = limits.plans;
    return { ...limits, plans };
  });
  signInsChanged();
}

function savedSignIn(row: SignInRow | undefined) {
  if (row === undefined) {
    void answers.signIns.refresh();
    signInsChanged();
  } else {
    changedSignIn(row.provider, row);
  }
}

/** The model providers you use or are likely to, signing in to or out of each, and the way to add others. */
export function ModelSignIns({
  signIns,
  plans,
}: {
  signIns: Answered<Array<SignInRow>>;
  plans: Pick<ReturnType<typeof usePlansLeft>, "planOf" | "isUnread">;
}) {
  const { value: rows } = signIns;
  const [adding, setAdding] = useState<"known" | "custom">();
  const [initialProvider] = useState(
    () => new URLSearchParams(location.search).get("provider") ?? undefined,
  );
  const toggle = (one: "known" | "custom") => () =>
    setAdding((open) => (open === one ? undefined : one));
  const radius = rows?.find(({ provider }) => provider === RADIUS);
  const { planOf, isUnread } = plans;
  const rowOf = (row: SignInRow, icon: ReactNode = <MakerLogo provider={row.provider} />) => {
    const hasPlan = row.signedIn !== undefined && mayHavePlan(row.provider, row.signedIn.type);
    const plan = hasPlan ? planOf(row.provider) : undefined;
    return (
      <Item
        key={row.provider}
        {...namesOf(row)}
        {...(row === radius && {
          detail:
            plan?.limits.plan === undefined
              ? "By the people who make Pi"
              : `${plan.limits.plan} plan`,
        })}
        icon={icon}
        value={plan === undefined ? stateOf(row) : backText(plan.limits)}
        isUsedUp={plan !== undefined}
        startsOpen={row.provider === initialProvider}
        below={(isOpen) =>
          hasPlan &&
          (plan !== undefined ? (
            <PlanBar limits={plan.limits} isOpen={isOpen} isUnread={isUnread(row.provider)} />
          ) : (
            isUnread(row.provider) && (
              <div className="plan-bar">
                <PlanUnread />
              </div>
            )
          ))
        }
        isToDo={row.signedIn === undefined}
      >
        {(close) => <Provider row={row} usage={plan && usageAge(plan)} onClose={close} />}
      </Item>
    );
  };
  return (
    <>
      <Notice problem={signIns.problem} />
      {rows !== undefined && (
        <>
          {radius !== undefined && (
            <div className="radius">
              <Group label="Radius">{rowOf(radius)}</Group>
            </div>
          )}
          <Group label="Models">
            {rows
              .filter((row) => row !== radius && isListed(row))
              .toSorted(byName)
              .map((row) => rowOf(row))}
          </Group>
          <Group label="New provider">
            <Item name="Add provider" isAdd isOpen={adding === "known"} onToggle={toggle("known")}>
              {(close) => (
                <OtherProviders rows={rows.filter((row) => !isListed(row))} onAdded={close} />
              )}
            </Item>
            <Item
              name="Add custom provider"
              isAdd
              isOpen={adding === "custom"}
              onToggle={toggle("custom")}
            >
              {(close) => <NewProvider onAdded={close} />}
            </Item>
          </Group>
        </>
      )}
    </>
  );
}

/** The providers Pi knows that you don't use yet, to look through or search. */
function OtherProviders({
  rows,
  onAdded,
}: {
  rows: ReadonlyArray<SignInRow>;
  onAdded: () => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  const [starting, setStarting] = useState(false);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows
    .filter(({ provider, name, subscription = "" }) => {
      const text = `${provider} ${name} ${subscription}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .toSorted(byName);
  return (
    <div className="fields directory">
      <Input
        inputMode="search"
        aria-label="Search providers"
        placeholder="Search providers"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul>
        {found.map((row) => (
          <li key={row.provider}>
            <div className="service">
              <span className="what">
                <strong>{namesOf(row).name}</strong>
                {row.signsIn && <span className="quiet">{waysOf(row)}</span>}
              </span>
              <Button
                hierarchy="secondary"
                aria-label={`${firstStep(row)}: ${namesOf(row).name}`}
                aria-expanded={picked === row.provider}
                disabled={picked === row.provider && starting}
                onClick={() => setPicked(picked === row.provider ? undefined : row.provider)}
              >
                {firstStep(row)}
              </Button>
            </div>
            {picked === row.provider && (
              <Provider row={row} onClose={onAdded} onStarting={setStarting} />
            )}
          </li>
        ))}
      </ul>
      {found.length === 0 && (
        <p className="quiet">Nothing by that name. Add it as a custom provider instead.</p>
      )}
    </div>
  );
}

const APIS: ReadonlyArray<{ api: CustomApi; label: string; example: string }> = [
  {
    api: "openai-completions",
    label: "OpenAI Chat Completions",
    example: "https://api.example.com/v1",
  },
  { api: "openai-responses", label: "OpenAI Responses", example: "https://api.example.com/v1" },
  { api: "anthropic-messages", label: "Anthropic Messages", example: "https://api.example.com" },
];
const PLAIN = {
  autoComplete: "off",
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

/** A provider that Pi doesn't know, reached by an API it does. */
function NewProvider({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [kind, setKind] = useState(APIS[0]);
  const [key, setKey] = useState("");
  const [models, setModels] = useState("");
  const named = models.split(/[\s,]+/).filter(Boolean);
  return (
    <SaveForm
      label="Add"
      isReady={
        name.trim() !== "" && /^https:\/\/\S+\.\S+/.test(baseUrl.trim()) && key.trim() !== ""
      }
      save={async () => {
        const { row } = await api.addProvider({
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          api: kind?.api ?? "openai-completions",
          key: key.trim(),
          ...(named.length > 0 && { models: named }),
        });
        savedSignIn(row);
      }}
      onSaved={onAdded}
    >
      <label>
        <span>Name</span>
        <Input
          {...PLAIN}
          placeholder="Our gateway"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        <span>API</span>
        <select
          value={kind?.api}
          onChange={(event) => setKind(APIS.find(({ api: one }) => one === event.target.value))}
        >
          {APIS.map(({ api: one, label }) => (
            <option key={one} value={one}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Address</span>
        <Input
          {...PLAIN}
          type="url"
          inputMode="url"
          placeholder={kind?.example}
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>
      <label>
        <span>API key</span>
        <Input
          {...PLAIN}
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <label>
        <span>Models (blank to ask the provider)</span>
        <Input
          {...PLAIN}
          placeholder="model-a, model-b"
          value={models}
          onChange={(event) => setModels(event.target.value)}
        />
      </label>
    </SaveForm>
  );
}

/** One provider: at once its sign-in when there is none yet, else the ways to change it. */
function Provider({
  row,
  usage,
  onClose,
  onStarting,
}: {
  row: SignInRow;
  /** How old what it says of its plan is. */
  usage?: string | undefined;
  onClose: () => void;
  onStarting?: (starting: boolean) => void;
}) {
  const { provider, subscription, signsIn, takesKey, signedIn, isCustom } = row;
  const [form, setForm] = useState<"sign-in" | "key" | undefined>(() =>
    signedIn !== undefined ? undefined : signsIn ? "sign-in" : "key",
  );
  const toKey = takesKey && (
    <button type="button" className="plain" onClick={() => setForm("key")}>
      {form === undefined && <KeyIcon />}
      {signedIn?.type === "api_key" ? "Replace key" : "Use an API key"}
    </button>
  );
  const toSignIn = signsIn && (
    <button type="button" className="plain" onClick={() => setForm("sign-in")}>
      {form === undefined && <AgainIcon />}
      {signedIn?.type === "oauth" ? "Sign in again" : "Sign in"}
    </button>
  );
  if (form !== undefined) {
    const isKey = form === "key";
    return (
      <>
        {isKey && subscription !== undefined && (
          <p className="quiet">A key is paid by use, apart from your subscription.</p>
        )}
        <SignIn
          key={form}
          provider={provider}
          {...(isKey && { by: BY_KEY })}
          beside={isKey ? toSignIn : toKey}
          onDone={onClose}
          onStarting={onStarting}
        />
      </>
    );
  }
  return (
    <>
      {signedIn !== undefined && (
        <p className="quiet since">
          <span>
            {signedIn.type === "oauth" ? "Signed in" : "Key added"} {dayOf(signedIn.updatedAt)}
          </span>
          {usage !== undefined && <span>{usage}</span>}
        </p>
      )}
      <div className="ways">
        {toSignIn}
        {toKey}
        <Act
          label={
            isCustom ? "Remove provider" : signedIn?.type === "api_key" ? "Remove key" : "Sign out"
          }
          icon={<SignOutIcon />}
          isRisky
          run={async () => {
            await (isCustom ? api.removeProvider(provider) : api.removeCredential(provider));
            const { signedIn: _old, ...unsigned } = row;
            changedSignIn(provider, isCustom ? undefined : unsigned);
            onClose();
          }}
        />
      </div>
    </>
  );
}

/** Explicit OAuth / API-key sign-in phase for a model provider. */
export type ModelSignInPhase =
  | { readonly phase: "starting" }
  | { readonly phase: "waiting"; readonly step: Extract<LoginStep, { state: "waiting" }> }
  | { readonly phase: "done"; readonly step: Extract<LoginStep, { state: "done" }> }
  | { readonly phase: "failed"; readonly problem: Problem; readonly takesLink: boolean };

export function modelSignInPhaseFrom(step: LoginStep): ModelSignInPhase {
  switch (step.state) {
    case "waiting":
      return { phase: "waiting", step };
    case "done":
      return { phase: "done", step };
    case "failed":
      return {
        phase: "failed",
        problem: { text: step.error, signedOut: false },
        takesLink: step.takesLink === true,
      };
  }
}

/** One sign-in from its start to its end: what the provider's flow shows and asks, step by step. */
function SignIn({
  provider,
  by,
  beside,
  onDone,
  onStarting,
}: {
  provider: string;
  /** The way to begin with, when not the provider's usual one. */
  by?: string;
  /** Another way to use the provider. */
  beside: ReactNode;
  onDone: () => void;
  onStarting: ((starting: boolean) => void) | undefined;
}) {
  const [method, setMethod] = useState(by);
  const [attempt, setAttempt] = useState(0);
  const [retryKey, setRetryKey] = useState<{ message: string; text: string }>();
  const [shown, setShown] = useState<ModelSignInPhase>({ phase: "starting" });
  const starting = shown.phase === "starting";
  useEffect(() => {
    onStarting?.(starting);
  }, [onStarting, starting]);
  useEffect(() => {
    let isShown = true;
    let started: string | undefined;
    const forget = (id: string) => void api.cancelLogin(id).catch(() => {});
    // React's StrictMode runs an effect, undoes it and runs it again at once. Two sign-ins started so can reach the
    // Worker in either order, and the later one there ends the other, which may be the one shown.
    queueMicrotask(() => {
      if (!isShown) {
        return;
      }
      api.startLogin(provider, method).then(
        (first) => {
          started = first.id;
          if (isShown) {
            setShown(modelSignInPhaseFrom(first));
          } else {
            forget(first.id);
          }
        },
        (error: unknown) => {
          if (isShown) {
            setShown({ phase: "failed", problem: problemOf(error), takesLink: false });
          }
        },
      );
    });
    return () => {
      isShown = false;
      setShown({ phase: "starting" });
      if (started !== undefined) {
        forget(started);
      }
    };
  }, [provider, method, attempt]);

  /** Goes on from `asked`, unless another step or sign-in took its place while the Worker answered. */
  const goOn = useCallback(
    (asked: Extract<LoginStep, { state: "waiting" }>, next: ModelSignInPhase) =>
      setShown((now) => (now.phase === "waiting" && now.step === asked ? next : now)),
    [],
  );
  useEffect(() => {
    if (shown.phase !== "waiting" || shown.step.ask !== undefined) {
      return undefined;
    }
    const waitingStep = shown.step;
    const timer = setInterval(() => {
      if (!document.hidden) {
        api.loginStep(waitingStep.id).then(
          (next) => goOn(waitingStep, modelSignInPhaseFrom(next)),
          (error: unknown) =>
            goOn(waitingStep, {
              phase: "failed",
              problem: problemOf(error),
              takesLink: waitingStep.takesLink === true,
            }),
        );
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [shown, goOn]);

  const told = useRef(onDone);
  useEffect(() => {
    told.current = onDone;
  }, [onDone]);
  useEffect(() => {
    if (shown.phase === "done") {
      savedSignIn(shown.step.row);
      told.current();
    }
  }, [shown]);

  const again = (next: string | undefined) => {
    setMethod(next);
    setAttempt((count) => count + 1);
  };
  if (shown.phase === "failed") {
    return (
      <div className="fields">
        <Notice problem={shown.problem} />
        <div className="does">
          <Button onClick={() => again(method)}>Try again</Button>
          <OtherWay method={method} takesLink={shown.takesLink} onPick={again} />
          {beside}
        </div>
      </div>
    );
  }
  if (shown.phase === "starting" || shown.phase === "done") {
    return (
      <p className="quiet" role="status">
        {shown.phase === "starting" ? "Asking the provider…" : "Signed in"}
      </p>
    );
  }
  const { step } = shown;
  return (
    <div className="fields">
      {step.code !== undefined && (
        <>
          <p>Sign in there and enter this code:</p>
          <p className="typed">
            <code>{step.code.text}</code>
            <CopyButton value={step.code.text} aria-label="Copy the code" hierarchy="tertiary" />
          </p>
          <Opens url={step.code.url} />
        </>
      )}
      {step.open !== undefined && (
        <>
          <Opens url={step.open.url} />
          {(method === BY_LINK || LOOPBACK.test(step.ask?.placeholder ?? "")) && (
            <p className="quiet">The last page won’t load. Copy its address and paste it below.</p>
          )}
        </>
      )}
      {step.ask !== undefined && (
        <Answer
          key={step.ask.message}
          id={step.id}
          ask={step.ask}
          initial={step.ask.secret && step.ask.message === retryKey?.message ? retryKey.text : ""}
          onStep={(next, text) => {
            setRetryKey(
              method === BY_KEY && next.state === "failed" && step.ask?.secret
                ? { message: step.ask.message, text }
                : undefined,
            );
            goOn(step, modelSignInPhaseFrom(next));
          }}
        />
      )}
      {step.ask === undefined && step.note !== undefined && <p className="quiet">{step.note}</p>}
      <div className="does">
        <OtherWay
          method={method}
          takesLink={step.code !== undefined && step.takesLink === true}
          onPick={again}
        />
        {beside}
      </div>
    </div>
  );
}

function Opens({ url }: { url: string }) {
  return (
    <ButtonLink href={url} target="_blank" rel="noreferrer">
      Open {new URL(url).hostname}
    </ButtonLink>
  );
}

/** A provider with a code to type also takes a link, for accounts on which codes are switched off. */
function OtherWay({
  method,
  takesLink,
  onPick,
}: {
  method: string | undefined;
  takesLink: boolean;
  onPick: (method: string | undefined) => void;
}) {
  if (method === BY_LINK) {
    return (
      <button type="button" className="plain" onClick={() => onPick(undefined)}>
        Use a code instead
      </button>
    );
  }
  return (
    takesLink && (
      <button type="button" className="plain" onClick={() => onPick(BY_LINK)}>
        Use a link instead
      </button>
    )
  );
}

function Answer({
  id,
  ask,
  initial,
  onStep,
}: {
  id: string;
  ask: LoginAsk;
  initial: string;
  onStep: (step: LoginStep, answer: string) => void;
}) {
  const action = useAction();
  const [text, setText] = useState(initial);
  const send = (answer: string) =>
    void action.run(async () => {
      onStep(await api.answerLogin(id, answer), answer);
    });
  if (ask.options !== undefined) {
    return (
      <div className="fields">
        <p>{ask.message}</p>
        <div className="does">
          {ask.options.map((option) => (
            <Button
              key={option.id}
              hierarchy="secondary"
              disabled={action.pending}
              onClick={() => send(option.id)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <Notice problem={action.problem} />
      </div>
    );
  }
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        send(text.trim());
      }}
    >
      <label>
        <span>{ask.message}</span>
        <Input
          type={ask.secret ? "password" : "text"}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={ask.placeholder}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <Notice problem={action.problem} />
      <div className="does">
        <Button
          type="submit"
          disabled={action.pending || (text.trim() === "" && ask.isOptional !== true)}
        >
          Continue
        </Button>
      </div>
    </form>
  );
}
