import { memo, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import {
  detailedCall,
  didOf,
  expandedCall,
  isGoing,
  scriptOutput,
} from "../clients/pi-roam/shared/chat-model.ts";
import type { Call, Step } from "../clients/pi-roam/shared/chat-model.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { api } from "./api.ts";
import { ApprovalDetails } from "./approval-details.tsx";
import { BusyCloud } from "./cloud.tsx";
import { CodeLines } from "./code-lines.tsx";
import { Diff } from "./diff.tsx";
import { FastMarkdown } from "./fast-markdown.tsx";
import { Fold } from "./fold.tsx";
import { usePresence } from "./held.tsx";
import { useAction, useNow } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { useRetained } from "./retained.ts";
import { spanWords, stopwatch } from "./span.ts";
import { StepDetailsContext } from "./step-details.ts";
import type { StepDetails } from "./step-details.ts";
import { CallWords, Outcomes, ReadsWords, SCRIPT } from "./step-words.tsx";
import {
  briefEntries,
  callsOf,
  HUGE_RESULT,
  landedIn,
  LARGE_RESULT,
  NO_MATCHES,
  pathOf,
  reportedIn,
  sizeOf,
  thoughtLine,
  traceOf,
} from "./trace.ts";
import type { Thought, TraceLine } from "./trace.ts";

function plural(count: number, one: string, many: string): Array<string> {
  return count === 0 ? [] : [count === 1 ? one : `${many.replace("#", String(count))}`];
}

export function didWords(steps: ReadonlyArray<Step>): string {
  const { scripts, ran, read, edited, used } = didOf(steps);
  const said = [
    ...plural(scripts, "ran a script", "ran # scripts"),
    ...plural(ran, "ran a command", "ran # commands"),
    ...plural(read, "read a file", "read # files"),
    ...plural(edited, "made an edit", "made # edits"),
    ...plural(used, "used a tool", "used # tools"),
  ].join(", ");
  return said === "" ? "Thought" : said.charAt(0).toUpperCase() + said.slice(1);
}

/** What steps came to, after the time they took. */
export function Landed({ steps }: { steps: ReadonlyArray<Step> }) {
  const landed = useMemo(() => landedIn(steps), [steps]);
  return landed === undefined ? null : (
    <>
      {" · "}
      <Outcomes outcomes={[landed]} />
    </>
  );
}

function Summary({ steps }: { steps: ReadonlyArray<Step> }) {
  const landed = useMemo(() => landedIn(steps), [steps]);
  const did = didWords(steps);
  return landed === undefined ? (
    did
  ) : (
    <>
      <Outcomes outcomes={[landed]} leads /> · {did.charAt(0).toLowerCase() + did.slice(1)}
    </>
  );
}

const TAIL_EXIT_MS = 180;
// agent-default (not a user rule): 2027-01-02 — the newest lines of work in hand that show without a press.
const NEWEST = 3;

export function StepsRow({
  agent,
  steps,
  going,
}: {
  agent: string;
  steps: ReadonlyArray<Step>;
  going: boolean;
}) {
  const lines = useMemo(() => traceOf(steps), [steps]);
  const running =
    steps.find((step) => step.kind === "call" && step.status === "running") ??
    steps.find((step) => step.kind === "call" && step.status === "parked") ??
    steps.find((step) => step.kind === "call" && isGoing(step));
  const call = running?.kind === "call" ? running : undefined;
  const tailText =
    call === undefined || call.output === ""
      ? ""
      : call.output.trimEnd().split("\n").slice(-6).join("\n");
  const hasTail = tailText !== "";
  const tailPresence = usePresence(hasTail, TAIL_EXIT_MS);
  const shownTail = useRetained(hasTail ? tailText : undefined, tailPresence.mounted);
  const isSummed = lines.length > (going ? NEWEST : 1);
  const { failed } = didOf(steps);
  return (
    <>
      <div className="steps-row">
        {isSummed && (
          <Fold
            title={<Summary steps={steps} />}
            note={failed > 0 && <span className="failed">{failed} failed</span>}
          >
            <Trace agent={agent} lines={lines} readsAhead={!going} />
          </Fold>
        )}
        {(going || !isSummed) && (
          <div className="newest-steps">
            <Trace agent={agent} lines={lines.slice(-NEWEST)} isNow={going} />
          </div>
        )}
      </div>
      {tailPresence.mounted && (
        <div className="reveal tail-wrap" data-open={tailPresence.shown ? "" : undefined}>
          <div className="reveal-inner">
            <pre className="code tail">{shownTail}</pre>
          </div>
        </div>
      )}
      {going && call?.name === "bash" && <Silence key={call.key} call={call} />}
    </>
  );
}

// agent-default (not a user rule): 2026-12-27 — a shorter command shows no time, and a shorter silence is not remarked on.
const LONG_COMMAND_MS = 5000;
const LONG_SILENCE_MS = 60_000;

function Elapsed({ call }: { call: Call }) {
  const now = useNow();
  const ms = call.startedAt === undefined ? 0 : now - call.startedAt;
  return ms < LONG_COMMAND_MS ? null : <time>{stopwatch(ms)}</time>;
}

function Silence({ call }: { call: Call }) {
  const { output, startedAt, printedAt } = call;
  const now = useNow();
  const [seen, setSeen] = useState({ output, at: printedAt });
  if (seen.output !== output) {
    setSeen({ output, at: now });
  }
  const since = output === "" ? startedAt : seen.at;
  if (since === undefined || now - since < LONG_SILENCE_MS) {
    return null;
  }
  return (
    <p className="aside">
      {output === ""
        ? "Still running. Nothing printed yet."
        : `Still running. Nothing new printed for ${spanWords(now - since)}.`}
    </p>
  );
}

/** Steps as lines, in the manner of Traceline: https://github.com/tmustier/pine-of-glass/tree/main/extensions/pi-traceline */
export function Trace({
  agent,
  lines,
  isNow = false,
  readsAhead = false,
}: {
  agent: string;
  lines: ReadonlyArray<TraceLine>;
  isNow?: boolean;
  readsAhead?: boolean;
}) {
  return (
    <div className="trace">
      {lines.map((line) => (
        <Line key={line.key} agent={agent} line={line} isNow={isNow} readsAhead={readsAhead} />
      ))}
    </div>
  );
}

const Line = memo(function Line({
  agent,
  line,
  isNow,
  readsAhead,
}: {
  agent: string;
  line: TraceLine;
  isNow: boolean;
  readsAhead: boolean;
}) {
  const calls = callsOf(line);
  const ahead = useAhead(briefEntries(line), readsAhead);
  const [first] = calls;
  if (line.kind === "thoughts") {
    const isWriting = line.thoughts.at(-1)?.writing === true;
    return (
      <StepFold
        {...ahead}
        kind="thought"
        isBusy={isNow && isWriting}
        words={isWriting ? "Thinking…" : thoughtLine(line.thoughts)}
        opened={isWriting ? "Thinking…" : "Thought"}
      >
        <Thoughts thoughts={line.thoughts} />
      </StepFold>
    );
  }
  if (first === undefined) {
    return null;
  }
  const isOne = line.kind === "call";
  return (
    <StepFold
      {...ahead}
      kind="call"
      state={stateOf(first)}
      isBusy={isNow && first.status !== "parked" && isGoing(first)}
      words={line.kind === "reads" ? <ReadsWords calls={calls} /> : <CallWords call={first} />}
      opened={line.kind === "reads" ? undefined : <CallWords call={first} linked />}
      note={isOne ? <CallNote call={first} isNow={isNow} /> : <ManyNote line={line} />}
    >
      {isOne ? (
        <CallDetails agent={agent} call={first} />
      ) : (
        <div className="trace">
          {calls.map((call) => (
            <Line
              key={call.key}
              agent={agent}
              line={{ kind: "call", key: call.key, call }}
              isNow={false}
              readsAhead
            />
          ))}
        </div>
      )}
    </StepFold>
  );
});

let inSight: IntersectionObserver | undefined;
const looks = new WeakMap<Element, () => void>();

/** Calls `look` once as soon as some of `element` shows. */
function onceInSight(element: Element, look: () => void): () => void {
  inSight ??= new IntersectionObserver((entries, observer) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        observer.unobserve(target);
        looks.get(target)?.();
      }
    }
  });
  looks.set(element, look);
  inSight.observe(element);
  return () => inSight?.unobserve(element);
}

/** Has what a line opens to on its way before it is pressed: as it shows, or as a finger lands on it. */
function useAhead(entries: ReadonlyArray<number>, readsAhead: boolean) {
  const details = useContext(StepDetailsContext);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const key = entries.join(",");
  useEffect(
    () =>
      element === null || key === "" || !readsAhead
        ? undefined
        : onceInSight(element, () => details.ahead(key.split(",").map(Number))),
    [details, element, key, readsAhead],
  );
  return { ref: setElement, onPointerDown: () => details.ahead(entries) };
}

type State = "going" | "done" | "failed" | "warned" | "stopped";

function stateOf({ status, facts }: Call): State {
  if (status === "failed") {
    return facts?.failure === NO_MATCHES ? "stopped" : "failed";
  }
  if (status === "stopped" || status === "declined") {
    return "stopped";
  }
  if (status !== "done") {
    return "going";
  }
  return facts?.outcomes?.some(({ tone }) => tone === "error") === true ? "warned" : "done";
}

function StepFold({
  ref,
  onPointerDown,
  kind,
  state = "done",
  isBusy,
  words,
  opened = words,
  note,
  children,
}: {
  ref: (element: HTMLElement | null) => void;
  onPointerDown: () => void;
  kind: "call" | "thought";
  state?: State;
  isBusy: boolean;
  words: ReactNode;
  opened?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      ref={ref}
      className="step-fold"
      data-kind={kind}
      data-state={state}
      onToggle={(event) => {
        if (event.target === event.currentTarget) {
          setOpen(event.currentTarget.open);
        }
      }}
    >
      <summary className="aside" onPointerDown={onPointerDown}>
        <span className="bullet">{isBusy ? <BusyCloud /> : <ChevronIcon />}</span>
        <span className="words">{open ? opened : words}</span>
        {note}
      </summary>
      {open && <div className="inside">{children}</div>}
    </details>
  );
}

// agent-default (not a user rule): 2027-01-02 — a quicker step and a smaller result say nothing worth room in a line.
const LONG_STEP_MS = 10_000;
const NOTED_SIZE = 1000;

const ms = (calls: ReadonlyArray<Call>): number =>
  calls.reduce((sum, { durationMs = 0 }) => sum + durationMs, 0);

const shortSpan = (time: number): string =>
  time < 60_000 ? `${Math.round(time / 1000)} s` : stopwatch(time);

function Size({ size }: { size: number }) {
  return size < NOTED_SIZE ? null : (
    <span
      className="size"
      data-size={size >= HUGE_RESULT ? "huge" : size >= LARGE_RESULT ? "large" : undefined}
      title={`${size.toLocaleString()} characters`}
    >
      {(size / 1000).toFixed(size < 100_000 ? 1 : 0)}k ch
    </span>
  );
}

function CallNote({ call, isNow }: { call: Call; isNow: boolean }) {
  const { status, facts } = call;
  if (status === "failed") {
    const why = facts?.failure ?? "failed";
    return (
      <span className={why === NO_MATCHES ? "note" : "note failed"} title={why}>
        {why}
      </span>
    );
  }
  if (status === "stopped" || status === "declined" || status === "parked") {
    const said = { stopped: "stopped", declined: "not approved", parked: "waiting" }[status];
    return <span className="note">{said}</span>;
  }
  if (status !== "done") {
    return isNow ? <Elapsed call={call} /> : null;
  }
  return (
    <span className="note">
      {(call.durationMs ?? 0) >= LONG_STEP_MS && <span>{shortSpan(ms([call]))}</span>}
      {facts?.lines !== undefined ? (
        <span>{facts.lines === 1 ? "1 line" : `${facts.lines.toLocaleString()} lines`}</span>
      ) : (
        facts?.diff === undefined && call.pictures === undefined && <Size size={sizeOf(call)} />
      )}
    </span>
  );
}

const ManyNote = ({ line }: { line: TraceLine }) => {
  const calls = callsOf(line);
  return (
    <span className="note">
      {line.kind === "same" && <span>×{calls.length}</span>}
      <Size size={calls.reduce((sum, call) => sum + sizeOf(call), 0)} />
    </span>
  );
};

const NOTHING: ReadonlyArray<number> = [];

/** What didn't come with the chat of `entries`, and how reading it goes. */
function useDetails(entries: ReadonlyArray<number>) {
  const details: StepDetails = useContext(StepDetailsContext);
  const found = useSyncExternalStore(details.watch, details.found);
  const { problem, run } = useAction();
  const key = entries.join(",");
  useEffect(() => {
    if (key !== "") {
      void run(() => details.load(key.split(",").map(Number)));
    }
  }, [details, key, run]);
  const isMissing = entries.some((id) => !found.has(id));
  return {
    found,
    isMissing,
    problem: isMissing ? problem : undefined,
    retry: () => void run(() => details.load(entries)),
  };
}

function Missing({ problem, retry }: Pick<ReturnType<typeof useDetails>, "problem" | "retry">) {
  return problem === undefined ? (
    <p className="quiet loading-step">Loading…</p>
  ) : (
    <>
      <Notice problem={problem} />
      <button type="button" className="plain" onClick={retry}>
        Try again
      </button>
    </>
  );
}

function Thoughts({ thoughts }: { thoughts: ReadonlyArray<Thought> }) {
  const entries = thoughts.flatMap(({ briefIn }) => briefIn?.entry ?? []);
  const { found, isMissing, problem, retry } = useDetails(entries);
  return (
    <>
      {thoughts.map(({ key, text, briefIn, writing }) => {
        const part = briefIn && found.get(briefIn.entry)?.parts[briefIn.part];
        return (
          <div key={key} className="answer thought" data-text-context="prose">
            <FastMarkdown
              breaks
              text={part?.type === "thinking" ? part.text : text}
              writing={writing}
              mode="chat"
            />
          </div>
        );
      })}
      {isMissing && <Missing problem={problem} retry={retry} />}
    </>
  );
}

/** Code as the page shows files, with numbers when its first line has one. */
const Code = ({ name, text, first }: { name: string; text: string; first?: number }) => (
  <div
    className="code file-text"
    data-look="lines"
    data-numbered={first === undefined ? undefined : ""}
  >
    <CodeLines name={name} written={text} shown={text} first={first ?? 1} />
  </div>
);

// agent-default (not a user rule): 2027-01-02 — a longer argument has a box of its own below its name.
const SHORT_ARGUMENT = 80;

function Arguments({ call }: { call: Call }) {
  const { command, content, doing: _, ...others } = call.arguments;
  const script = call.name === SCRIPT ? others["code"] : undefined;
  const { code: _code, ...withoutCode } = others;
  const rest = script === undefined ? others : withoutCode;
  const path = pathOf(call);
  const isFile = path !== undefined && ["read", "write", "edit"].includes(call.name);
  const given = Object.entries(rest).filter(
    ([name]) => !isFile || !["path", "file_path", "offset", "limit"].includes(name),
  );
  const short = given.filter(([, value]) => value.length <= SHORT_ARGUMENT && !/\n/.test(value));
  const long = given.filter((one) => !short.includes(one));
  return (
    <>
      {command !== undefined && <Code name="command.sh" text={command} />}
      {script !== undefined && <Code name="script.js" text={script} />}
      {content !== undefined && <Code name={path ?? ""} text={content} />}
      {short.length > 0 && (
        <dl className="arguments">
          {short.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {long.map(([name, value]) => (
        <div key={name}>
          <span className="quiet">{name}</span>
          <pre className="code">{value}</pre>
        </div>
      ))}
    </>
  );
}

function indented(text: string): string {
  if (!/^\s*[[{]/.test(text)) {
    return text;
  }
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function Output({ call, output }: { call: Call; output: string }) {
  const { text, reported } = useMemo(
    () => reportedIn(call.name === SCRIPT ? scriptOutput(output) : output),
    [call.name, output],
  );
  const shown = useMemo(() => indented(text), [text]);
  const path = pathOf(call);
  return (
    <>
      {text.trim() !== "" &&
        (call.name === "read" && path !== undefined && call.status === "done" ? (
          <Code name={path} text={text} first={Number(call.arguments["offset"] ?? 1)} />
        ) : (
          <pre className="code output">{shown}</pre>
        ))}
      {reported !== undefined && <p className="quiet reported">{reported}</p>}
    </>
  );
}

function CallDetails({ agent, call }: { agent: string; call: Call }) {
  const { found, problem: unread, retry } = useDetails(call.briefIn ?? NOTHING);
  const { pending, problem, run } = useAction();
  const [full, setFull] = useState<Array<TimelineEntry>>([]);
  const clipped = detailedCall(call, found);
  const shown = expandedCall(clipped, full);
  const isMissing = shown.briefIn !== undefined;
  // A command's output is there as it runs, and its result is read once it is done.
  const output = useRetained(shown.output === "" ? undefined : shown.output, isMissing);
  const isFileChange = Boolean(shown.patch) || call.name === "write";
  const given = shown.patch ? <Diff patch={shown.patch} /> : <Arguments call={shown} />;
  const toggle = async () => {
    if (shown.clippedIn.length === 0) {
      setFull([]);
    } else {
      const more = await Promise.all(shown.clippedIn.map((entry) => api.entry(agent, entry)));
      setFull([...full, ...more]);
    }
  };
  return (
    <>
      {call.resultEntry !== undefined && (
        <ApprovalDetails
          key={`${agent}:${call.resultEntry}`}
          agent={agent}
          entry={call.resultEntry}
          tool={call.name}
        />
      )}
      {shown.calls !== undefined && shown.calls.length > 0 && (
        <Trace agent={agent} lines={traceOf(shown.calls)} />
      )}
      {call.name !== SCRIPT && given}
      {output !== undefined && (!isFileChange || call.status === "failed") && (
        <Output call={shown} output={output} />
      )}
      {call.name === SCRIPT && given}
      {call.inScript === true && call.status === "done" && (
        <p className="quiet">The script got the result. It isn’t kept in the thread.</p>
      )}
      {isMissing && <Missing problem={unread} retry={retry} />}
      {clipped.clippedIn.length > 0 && (
        <button type="button" className="plain" disabled={pending} onClick={() => void run(toggle)}>
          {shown.clippedIn.length > 0 ? "Show all" : "Show less"}
        </button>
      )}
      <Notice problem={problem} />
    </>
  );
}
