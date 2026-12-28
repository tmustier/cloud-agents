import { Button, ButtonLink, CopyButton, Input } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LoginStep } from "../src/logins.ts";
import type { SignInRow } from "../src/models.ts";
import { api } from "./api.ts";
import { problemOf, signInsChanged, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, dayOf, Group, Item, Unread, ValueForm } from "./settings-part.tsx";
import type { Read } from "./settings-part.tsx";

// agent-default (not a user rule): 2026-12-26 — how often the page asks whether a code was typed in at the provider.
const POLL_MS = 2000;

/** pi-ai's name for signing in with a link whose last page is pasted here, for when a code can't be used. */
const BY_LINK = "browser";

function stateOf({ signedIn, subscription }: SignInRow): string {
  if (signedIn === undefined) {
    return subscription === undefined ? "Add key" : "Sign in";
  }
  return signedIn.type === "oauth" ? "Signed in" : "API key";
}

/** A provider's name and its plan, which come as "OpenAI (ChatGPT Plus/Pro)". */
function namesOf({ name, subscription }: SignInRow): { name: string; detail?: string } {
  const [, company, plan] = /^(.+) \((.+)\)$/.exec(subscription ?? "") ?? [];
  return company !== undefined && plan !== undefined
    ? { name: company, detail: plan }
    : { name, ...(subscription !== undefined && { detail: subscription }) };
}

/** The model providers, and signing in to or out of each. */
export function ModelSignIns({ signIns }: { signIns: Read<Array<SignInRow>> }) {
  const { value: rows, refresh: read } = signIns;
  const refresh = useCallback(async () => {
    await read();
    signInsChanged();
  }, [read]);
  return (
    <>
      <Unread of={signIns} />
      {rows !== undefined && (
        <Group label="Models">
          {rows.map((row) => (
            <Item
              key={row.provider}
              {...namesOf(row)}
              value={stateOf(row)}
              isToDo={row.signedIn === undefined}
            >
              {(close) => <Provider row={row} refresh={refresh} onClose={close} />}
            </Item>
          ))}
        </Group>
      )}
    </>
  );
}

/** One provider: at once its sign-in when there is none yet, else the ways to change it. */
function Provider({
  row,
  refresh,
  onClose,
}: {
  row: SignInRow;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const { provider, name, subscription, takesKey, signedIn } = row;
  const [form, setForm] = useState<"sign-in" | "key" | undefined>(() =>
    signedIn !== undefined ? undefined : subscription === undefined ? "key" : "sign-in",
  );
  const toKey = takesKey && (
    <button type="button" className="plain" onClick={() => setForm("key")}>
      {signedIn?.type === "api_key" ? "Replace key" : "Use an API key"}
    </button>
  );
  const toSignIn = subscription !== undefined && (
    <button type="button" className="plain" onClick={() => setForm("sign-in")}>
      {signedIn?.type === "oauth" ? "Sign in again" : "Sign in"}
    </button>
  );
  if (form === "sign-in") {
    return (
      <SignIn
        provider={provider}
        beside={toKey}
        onDone={() => {
          onClose();
          void refresh();
        }}
      />
    );
  }
  if (form === "key") {
    return (
      <ValueForm
        label={`${name} API key, paid by use`}
        save={async (key) => {
          await api.setKey(provider, key);
          await refresh();
        }}
        onSaved={onClose}
        beside={toSignIn}
      />
    );
  }
  return (
    <>
      {signedIn !== undefined && (
        <p className="quiet">
          {signedIn.type === "oauth" ? "Signed in" : "Paid by use. Key added"}{" "}
          {dayOf(signedIn.updatedAt)}.
        </p>
      )}
      <div className="does">
        {toSignIn}
        {toKey}
        <Act
          label={signedIn?.type === "api_key" ? "Remove key" : "Sign out"}
          isRisky
          run={async () => {
            await api.removeCredential(provider);
            await refresh();
            onClose();
          }}
        />
      </div>
    </>
  );
}

/** One sign-in from its start to its end: what the provider's flow shows and asks, step by step. */
function SignIn({
  provider,
  beside,
  onDone,
}: {
  provider: string;
  /** Another way to use the provider. */
  beside: ReactNode;
  onDone: () => void;
}) {
  const [method, setMethod] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<LoginStep>();
  const [problem, setProblem] = useState<Problem>();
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
            setStep(first);
          } else {
            forget(first.id);
          }
        },
        (error: unknown) => {
          if (isShown) {
            setProblem(problemOf(error));
          }
        },
      );
    });
    return () => {
      isShown = false;
      setStep(undefined);
      setProblem(undefined);
      if (started !== undefined) {
        forget(started);
      }
    };
  }, [provider, method, attempt]);

  const id = step?.id;
  const isPolled = step?.state === "waiting" && step.ask === undefined;
  useEffect(() => {
    if (id === undefined || !isPolled) {
      return;
    }
    const timer = setInterval(() => {
      api.loginStep(id).then(setStep, (error: unknown) => setProblem(problemOf(error)));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [id, isPolled]);

  const isDone = step?.state === "done";
  const told = useRef(onDone);
  useEffect(() => {
    told.current = onDone;
  }, [onDone]);
  useEffect(() => {
    if (isDone) {
      told.current();
    }
  }, [isDone]);

  const again = (next: string | undefined) => {
    setMethod(next);
    setAttempt((count) => count + 1);
  };
  if (problem !== undefined || step?.state === "failed") {
    return (
      <div className="fields">
        <Notice
          problem={problem ?? { text: step?.error ?? "The sign-in failed.", signedOut: false }}
        />
        <div className="does">
          <Button onClick={() => again(method)}>Try again</Button>
          <OtherWay method={method} hasCode={step?.code !== undefined} onPick={again} />
          {beside}
        </div>
      </div>
    );
  }
  if (step === undefined || step.state === "done") {
    return <p className="quiet">{step === undefined ? "Asking the provider…" : "Signed in"}</p>;
  }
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
          {method === BY_LINK && (
            <p className="quiet">The last page won’t load. Copy its address and paste it below.</p>
          )}
        </>
      )}
      {step.ask !== undefined && (
        <Answer key={step.ask.message} id={step.id} ask={step.ask} onStep={setStep} />
      )}
      {step.ask === undefined && step.note !== undefined && <p className="quiet">{step.note}</p>}
      <div className="does">
        <OtherWay method={method} hasCode={step.code !== undefined} onPick={again} />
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
  hasCode,
  onPick,
}: {
  method: string | undefined;
  hasCode: boolean;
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
    hasCode && (
      <button type="button" className="plain" onClick={() => onPick(BY_LINK)}>
        Use a link instead
      </button>
    )
  );
}

function Answer({
  id,
  ask,
  onStep,
}: {
  id: string;
  ask: NonNullable<LoginStep["ask"]>;
  onStep: (step: LoginStep) => void;
}) {
  const action = useAction();
  const [text, setText] = useState("");
  const send = (answer: string) =>
    void action.run(async () => {
      onStep(await api.answerLogin(id, answer));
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
        <Button type="submit" disabled={action.pending || text.trim() === ""}>
          Continue
        </Button>
      </div>
    </form>
  );
}
