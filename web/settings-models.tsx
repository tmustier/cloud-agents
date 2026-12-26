import { Button, ButtonLink, CopyButton, Input } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LoginStep } from "../src/logins.ts";
import type { SignInRow } from "../src/models.ts";
import { api } from "./api.ts";
import { problemOf, signInsChanged, useAction, useRead } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, dayOf, Item, Part, ValueForm } from "./settings-part.tsx";

// agent-default (not a user rule): 2026-12-26 — how often the page asks whether a code was typed in at the provider.
const POLL_MS = 2000;

/** pi-ai's name for signing in with a link whose last page is pasted here, for when a code can't be used. */
const BY_LINK = "browser";

function stateOf({ signedIn }: SignInRow): string {
  if (signedIn === undefined) {
    return "Not signed in";
  }
  const how = signedIn.type === "oauth" ? "Signed in" : "Uses an API key, paid by use,";
  return `${how} since ${dayOf(signedIn.updatedAt)}`;
}

/** The model providers, and signing in to or out of each. */
export function ModelSignIns() {
  const { value: rows, problem, refresh: read } = useRead(api.signIns);
  const refresh = useCallback(async () => {
    await read();
    signInsChanged();
  }, [read]);
  const [open, setOpen] = useState<{ provider: string; form: "sign-in" | "key" }>();
  return (
    <Part
      title="Models"
      about="Agents use the models of the providers you are signed in to. A subscription’s sign-in is renewed by itself."
    >
      <Notice problem={problem} />
      {rows === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {rows?.map((row) => {
        const form = open?.provider === row.provider ? open.form : undefined;
        const toggle = (next: "sign-in" | "key") =>
          setOpen(form === next ? undefined : { provider: row.provider, form: next });
        return (
          <Item
            key={row.provider}
            name={row.subscription ?? row.name}
            state={stateOf(row)}
            acts={
              <>
                {row.subscription !== undefined && (
                  <button type="button" className="plain" onClick={() => toggle("sign-in")}>
                    {row.signedIn?.type === "oauth" ? "Sign in again" : "Sign in"}
                  </button>
                )}
                {row.takesKey && (
                  <button type="button" className="plain" onClick={() => toggle("key")}>
                    {row.signedIn?.type === "api_key" ? "Replace the key" : "Use an API key"}
                  </button>
                )}
                {row.signedIn !== undefined && (
                  <Act
                    label="Sign out"
                    isRisky
                    run={async () => {
                      await api.removeCredential(row.provider);
                      await refresh();
                    }}
                  />
                )}
              </>
            }
          >
            {form === "sign-in" && (
              <SignIn
                provider={row.provider}
                onDone={() => void refresh()}
                onClose={() => setOpen(undefined)}
              />
            )}
            {form === "key" && (
              <ValueForm
                label={`${row.name} API key`}
                save={async (key) => {
                  await api.setKey(row.provider, key);
                  await refresh();
                }}
                onClose={() => setOpen(undefined)}
              />
            )}
          </Item>
        );
      })}
    </Part>
  );
}

/** One sign-in from its start to its end: what the provider's flow shows and asks, step by step. */
function SignIn({
  provider,
  onDone,
  onClose,
}: {
  provider: string;
  onDone: () => void;
  onClose: () => void;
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
          <button type="button" className="plain" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }
  if (step === undefined) {
    return <p className="quiet fields">Asking the provider…</p>;
  }
  if (step.state === "done") {
    return (
      <div className="fields">
        <p>Signed in.</p>
        <div className="does">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="fields">
      {step.code !== undefined && (
        <>
          <p>Open the provider’s page, sign in, and type this code there:</p>
          <p className="typed">
            <code>{step.code.text}</code>
            <CopyButton value={step.code.text} aria-label="Copy the code" hierarchy="tertiary" />
          </p>
          <Opens url={step.code.url} />
          <p className="quiet">This page goes on by itself once the provider knows it’s you.</p>
        </>
      )}
      {step.open !== undefined && (
        <>
          <Opens url={step.open.url} />
          {method === BY_LINK && (
            <p className="quiet">
              After you sign in, the browser tries to open a page on this device that isn’t there.
              Copy that page’s address and paste it below.
            </p>
          )}
        </>
      )}
      {step.ask !== undefined && (
        <Answer key={step.ask.message} id={step.id} ask={step.ask} onStep={setStep} />
      )}
      {step.ask === undefined && step.note !== undefined && <p className="quiet">{step.note}</p>}
      <div className="does">
        <OtherWay method={method} hasCode={step.code !== undefined} onPick={again} />
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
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
