import { useEffect, useRef, useState } from "react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import { Cloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { returnToDraft } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { useReducedMotion } from "./hooks.ts";

import { NewIcon } from "./icons.tsx";
import { lastChoice } from "./last-choice.ts";
import { sendSaying } from "./just-sent.ts";
import { hold, sendHeld, wasTakenBack } from "./outbox.ts";
import { PullMotion } from "./pull-motion.ts";
import type { PullPhase } from "./pull-motion.ts";
import { wav } from "./record.ts";
import { hear, keepInterrupted, leaveRecording, wordsIn } from "./spoken.ts";
import { useMicrophoneOwner } from "./microphone-owner.ts";
import { ownerSignal } from "./owner.ts";
import type { Hearing } from "./spoken.ts";
import { startAgent } from "./start-agent.ts";
import { beginStart } from "./starting.ts";

// agent-default (not a user rule): 2026-12-29 — how far the + is pulled before the cloud wakes, and how far back it nods off.
const WAKES_PX = 76;
const NODS_PX = 52;
// agent-default (not a user rule): 2026-12-29 — how long it is held there first, so that a brush past the + starts nothing.
const ARMING_MS = 500;
// agent-default (not a user rule): 2026-12-29 — a microphone that takes this long was asking the person first, which ends the touch on an iPhone.
const ASKED_MS = 1000;
const WAVES = 46;

const MOODS: Record<PullPhase, Mood> = {
  pulled: "asleep",
  arming: "asleep",
  listening: "open",
  back: "asleep",
  off: "glad",
};

export type PullProject = {
  readonly id: string | undefined;
  readonly name: string;
  /** Each thing goes where it belongs. */
  readonly isAny?: boolean;
};

export type Pull = {
  readonly to: (px: number) => void;
  readonly release: () => void;
  /** The phone broke the touch off. */
  readonly interrupt: () => void;
};

type PullToTalk = { readonly begin: () => Pull; readonly view: ReactNode };

type Session = {
  motion: PullMotion;
  phase: PullPhase;
  arming?: { abort: AbortController; hearing: Hearing; person: AbortSignal; interrupt: () => void };
};

function microphoneProblem(error: unknown): Problem {
  return error instanceof Error && error.name === "NotAllowedError"
    ? {
        text: "This page may not use the microphone. Allow it for this site in your browser’s settings.",
        signedOut: false,
      }
    : problemOf(error);
}

/** What was said, on its way. */
type Going = {
  hearing: Hearing;
  person: AbortSignal;
  choice: NonNullable<ReturnType<typeof lastChoice>>;
  row: Parameters<typeof beginStart>[0];
  shown: ReturnType<typeof beginStart>;
};

/** Says why nothing started, with what was said back in New agent. */
function unsent(
  report: ReturnType<typeof useHeld>["report"],
  error: unknown,
  said: string | undefined,
  what: string,
): void {
  if (said === "") {
    report("I didn’t hear anything, so no agent started.");
    return;
  }
  const { text, signedOut } = problemOf(error);
  if (said === undefined) {
    report({ text, signedOut });
    return;
  }
  returnToDraft("new", [said]);
  if (!wasTakenBack(error)) {
    report({ text: `${what}: ${text} What you said is in New agent.`, signedOut });
  }
}

/** Pulling the + to the left and holding it there, to say what a new agent in `project` is to do. */
export function usePullToTalk({
  project: { id: projectId, name: projectName, isAny = false },
  models,
  tick,
  onSaid,
  onStarted,
}: {
  project: PullProject;
  models: Models | undefined;
  tick: () => void;
  /** Where the list isn't on screen: runs once the cloud has flown off with what was said. */
  onSaid?: (() => void) | undefined;
  onStarted: () => Promise<void>;
}): PullToTalk {
  const [phase, setPhase] = useState<PullPhase>();
  const [words, setWords] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const session = useRef<Session>(undefined);
  const own = useMicrophoneOwner(stage);
  const isStill = useReducedMotion();
  const { report } = useHeld();
  useEffect(
    () => () => {
      session.current?.arming?.abort.abort();
      session.current?.motion.stop();
      session.current = undefined;
    },
    [],
  );

  const sayIt = async ({ person, hearing, choice, row, shown }: Going) => {
    let said: string | undefined;
    const key = crypto.randomUUID();
    try {
      await sendSaying(
        key,
        shown,
        async () => {
          said = await understand(hearing, person);
          if (said === "") {
            throw new Error("Nothing was heard.");
          }
          shown.say(said);
          const body = { key, text: said, files: [], ...choice, sendsDraft: false };
          hold({ kind: "say", key, written: [said], body, row: { ...row, task: said } });
          return sendHeld(
            key,
            (signal) => api.say(body, signal),
            (why) => shown.waits(why, key),
          );
        },
        onStarted,
      );
    } catch (error) {
      if (!person.aborted) {
        unsent(report, error, said, "That wasn’t sent");
      }
    }
  };

  const start = async ({ person, hearing, choice, row, shown }: Going) => {
    let said: string | undefined;
    const key = crypto.randomUUID();
    try {
      await startAgent(
        shown,
        async () => {
          said = await understand(hearing, person);
          if (said === "") {
            throw new Error("Nothing was heard.");
          }
          shown.say(said);
          return {
            task: said,
            files: [],
            ...choice,
            requestId: key,
            ...(projectId !== undefined && { project: projectId }),
            sendsDraft: false,
          };
        },
        {
          held: {
            key,
            now: () => ({
              row: { ...row, task: said ?? row.task },
              written: said === undefined ? [] : [said],
            }),
          },
        },
      );
      void onStarted();
    } catch (error) {
      if (!person.aborted) {
        unsent(report, error, said, "The new agent didn’t start");
      }
    }
  };

  const begin = (): Pull => {
    session.current?.arming?.abort.abort();
    session.current?.motion.stop();
    session.current = undefined;
    flushSync(() => setPhase(undefined));
    flushSync(() => {
      setPhase("pulled");
      setWords("");
    });
    if (stage.current === null) {
      throw new Error("The pull has nowhere to show.");
    }
    const one: Session = {
      motion: new PullMotion(stage.current, isStill, () => {
        if (session.current === one) {
          session.current = undefined;
          setPhase(undefined);
        }
      }),
      phase: "pulled",
    };
    session.current = one;
    let heard = "";
    const enter = (next: PullPhase) => {
      one.phase = next;
      one.motion.enter(next);
      if (session.current === one) {
        setPhase(next);
      }
    };
    const disarm = () => {
      one.arming?.abort.abort();
      delete one.arming;
    };
    const drop = () => {
      disarm();
      enter("off");
      one.motion.letGo();
    };

    const arm = () => {
      const abort = new AbortController();
      const person = ownerSignal;
      let interrupted = false;
      const interrupt = () => {
        interrupted = one.arming?.abort === abort && one.phase === "listening";
        abort.abort();
        if (one.arming?.abort === abort) {
          drop();
        }
      };
      const release = own("recording", interrupt);
      if (!release) {
        drop();
        return;
      }
      abort.signal.addEventListener("abort", release, { once: true });
      const hearing = hear(
        abort.signal,
        (preview) => {
          heard = preview;
          setWords(preview);
        },
        (audio) => {
          release();
          if (interrupted && audio !== undefined) {
            keepInterrupted(person, audio, report);
          }
        },
      );
      one.arming = { abort, hearing, interrupt, person };
      enter("arming");
      const askedAt = performance.now();
      const held = new Promise((resolve) => {
        setTimeout(resolve, ARMING_MS);
      });
      void Promise.all([hearing.ready, held]).then(
        () => {
          if (!abort.signal.aborted) {
            enter("listening");
            one.motion.hears(hearing.level);
            tick();
          }
        },
        (error: unknown) => {
          if (!abort.signal.aborted) {
            report(microphoneProblem(error));
            drop();
          } else if (error instanceof Error && error.name === "AbortError") {
            if (performance.now() - askedAt > ASKED_MS) {
              report("The microphone is ready. Pull the + again to talk.");
            }
          }
        },
      );
    };

    const send = ({ person, hearing }: NonNullable<Session["arming"]>) => {
      if (models === undefined) {
        report({ text: "The models are still loading. Try again in a moment.", signedOut: false });
        drop();
        return;
      }
      const choice = lastChoice(models);
      if (choice === undefined) {
        report({ text: "Connect a model provider under Models first.", signedOut: false });
        drop();
        return;
      }
      const row = {
        task: heard === "" ? "…" : heard,
        model: choice.model,
        ...(projectId !== undefined && { project: { id: projectId, name: projectName } }),
      };
      const shown = flushSync(() => beginStart(row, true));
      delete one.arming;
      enter("off");
      one.motion.letGo();
      const rowSign = () =>
        document.querySelector<HTMLElement>(
          `.list a[data-agent="${CSS.escape(shown.agent() ?? shown.id)}"] .sign`,
        ) ?? undefined;
      void one.motion.fly(onSaid === undefined ? rowSign : () => undefined).then(onSaid);
      void (isAny ? sayIt : start)({ person, hearing, choice, row, shown });
    };

    return {
      to: (px) => {
        one.motion.pull(px);
        const isFar = px > (one.phase === "pulled" || one.phase === "back" ? WAKES_PX : NODS_PX);
        if (one.phase === "pulled" && isFar) {
          arm();
        } else if (one.phase === "arming" && !isFar) {
          disarm();
          enter("pulled");
        } else if (one.phase === "listening" && !isFar) {
          enter("back");
          tick();
        } else if (one.phase === "back" && isFar) {
          enter("listening");
          tick();
        }
      },
      release: () => {
        if (one.phase === "listening" && one.arming !== undefined) {
          tick();
          send(one.arming);
        } else {
          drop();
        }
      },
      interrupt: () => {
        if (one.arming) {
          one.arming.interrupt();
        } else {
          drop();
        }
      },
    };
  };

  const view = phase !== undefined && (
    <div ref={stage} className="pull" data-phase={phase}>
      <div className="pull-dim" />
      <div className="pull-words" aria-live="polite">
        <span>{projectName}</span>
        <p data-waits={words === "" ? "" : undefined}>
          {words === "" ? (phase === "listening" ? "I’m listening…" : "") : words}
        </p>
      </div>
      <div className="pull-sky" aria-hidden="true">
        <div className="pull-cloud">
          <Cloud mood={MOODS[phase]} />
        </div>
      </div>
      <div className="pull-bar" aria-hidden="true">
        <NewIcon />
        <div className="pull-wave">
          {Array.from({ length: WAVES }, (_, index) => (
            <i key={index} />
          ))}
        </div>
      </div>
    </div>
  );
  return { begin, view };
}

/** All that was said; a recording that can't be turned into words is kept for New agent. */
async function understand(hearing: Hearing, signal: AbortSignal): Promise<string> {
  const samples = await hearing.finish();
  signal.throwIfAborted();
  try {
    const words = await wordsIn(samples, signal);
    signal.throwIfAborted();
    return words;
  } catch (error) {
    signal.throwIfAborted();
    leaveRecording(wav(samples));
    const { text, signedOut } = problemOf(error);
    const problem = new Error(
      `Couldn’t turn what you said into words: ${text} The recording is in New agent.`,
      { cause: error },
    );
    if (signedOut) {
      problem.name = "SignedOut";
    }
    throw problem;
  }
}
