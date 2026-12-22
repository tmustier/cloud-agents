import { DraftIcon } from "@earendil-works/elanor-icons-react/draft";
import { ReplyIcon } from "@earendil-works/elanor-icons-react/reply";
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { CopyButton, FileCard, IconButton } from "@earendil-works/elanor-react";
import { memo, useState } from "react";
import type { ReactNode } from "react";
import { didOf, gist, isGoing } from "../clients/pi-roam/chat-model.ts";
import type { Call, Row, Step, Steps } from "../clients/pi-roam/chat-model.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { fileUrl, imageUrl } from "./api.ts";
import { Diff } from "./diff.tsx";
import { useAction } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

type Whole = (entries: ReadonlyArray<number>) => Promise<Array<TimelineEntry>>;

export type Shown = Exclude<Row, Step> | Steps;

export const ChatRow = memo(function ChatRow({
  row,
  agent,
  reader,
  onQuote,
  going,
  whole,
}: {
  row: Shown;
  agent: string;
  /** Whose messages need no name. */
  reader: string | undefined;
  onQuote: (text: string) => void;
  going: boolean;
  whole: Whole;
}) {
  switch (row.kind) {
    case "message":
      return (
        <Said
          text={row.images > 0 ? withoutPictureMarks(row.text) : row.text}
          note={row.from === reader ? undefined : row.from}
          at={row.at}
        >
          <Brought agent={agent} row={row} />
        </Said>
      );
    case "answer":
      return (
        <div className="spoken">
          <Answer text={row.text} writing={row.writing} />
          {row.at !== undefined && (
            <div className="acts">
              <CopyButton value={row.text} aria-label="Copy answer" hierarchy="tertiary" />
              <IconButton
                density="compact"
                hierarchy="tertiary"
                aria-label="Quote answer"
                onClick={() => onQuote(row.text)}
              >
                <ReplyIcon />
              </IconButton>
              <Clock at={row.at} />
            </div>
          )}
        </div>
      );
    case "steps":
      return <StepsRow steps={row.steps} going={going} whole={whole} />;
    case "report":
      return (
        <Fold title={row.failed ? `${row.name} ended without an answer` : `${row.name} finished`}>
          <Answer text={row.text} writing={false} />
        </Fold>
      );
    case "marker":
      return (
        <Fold title={row.mark === "summary" ? "Earlier conversation, summarized" : "New context"}>
          <Answer text={row.text} writing={false} />
        </Fold>
      );
    case "image":
      return <p className="quiet">Picture</p>;
    default:
      return <p className="failed">{errorText(row.text)}</p>;
  }
});

/** What a provider said went wrong, without the JSON around it. */
function errorText(text: string): string {
  const said = /"message":\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
  if (said === undefined) {
    return text;
  }
  try {
    return String(JSON.parse(said));
  } catch {
    return text;
  }
}

export function Said({
  text,
  note,
  at,
  children,
}: {
  text: string;
  note?: string | undefined;
  at?: number | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="said">
      {note !== undefined && <span className="quiet">{note}</span>}
      {children}
      {quotesOf(text).map(({ quoted, words }, index) =>
        quoted ? <blockquote key={index}>{words}</blockquote> : <p key={index}>{words}</p>,
      )}
      {at !== undefined && <Clock at={at} />}
    </div>
  );
}

/** `text` in turns of what its author quoted and what they wrote. */
export function quotesOf(text: string): Array<{ quoted: boolean; words: string }> {
  const parts: Array<{ quoted: boolean; words: string }> = [];
  for (const line of text.split("\n")) {
    const quoted = /^>( |$)/.test(line);
    const words = quoted ? line.slice(2) : line;
    const last = parts.at(-1);
    if (last?.quoted === quoted) {
      last.words += `\n${words}`;
    } else {
      parts.push({ quoted, words });
    }
  }
  return parts.flatMap(({ quoted, words }) => {
    const trimmed = words.trim();
    return trimmed === "" ? [] : [{ quoted, words: trimmed }];
  });
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function Clock({ at }: { at: number }) {
  const when = new Date(at);
  const [today] = useState(() => new Date().toDateString());
  return (
    <time dateTime={when.toISOString()} title={when.toLocaleString()}>
      {when.toDateString() === today ? "" : `${day.format(when)}, `}
      {clock.format(when)}
    </time>
  );
}

/** `text` without the sign the chat model leaves for each picture, which show themselves here. */
const withoutPictureMarks = (text: string) =>
  text
    .split("\n\n")
    .filter((part) => part !== "\u{1F5BC}")
    .join("\n\n");

/** The files and pictures a message came with. */
function Brought({ agent, row }: { agent: string; row: Extract<Shown, { kind: "message" }> }) {
  const pictures = row.files.filter((file) => file.contentType.startsWith("image/"));
  const shown = [
    ...pictures.map((file) => ({ key: file.id, url: fileUrl(file.id), name: file.name })),
    ...Array.from({ length: row.images }, (_, index) => ({
      key: String(index),
      url: imageUrl(agent, row.entry, index),
      name: "Picture",
    })),
  ];
  const others = row.files.filter((file) => !pictures.includes(file));
  return (
    <>
      {shown.map(({ key, url, name }) => (
        <a key={key} href={url} target="_blank" rel="noreferrer">
          <img src={url} alt={name} loading="lazy" />
        </a>
      ))}
      {others.map((file) => (
        <FileCard.Root key={file.id}>
          <FileCard.Icon>
            <DraftIcon />
          </FileCard.Icon>
          <FileCard.Title render={<a href={fileUrl(file.id)} download={file.name} />}>
            {file.name}
          </FileCard.Title>
          <FileCard.Description>{size(file.size)}</FileCard.Description>
        </FileCard.Root>
      ))}
    </>
  );
}

function size(bytes: number): string {
  return bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function Answer({ text, writing }: { text: string; writing: boolean }) {
  return (
    <div className="answer" data-text-context="prose">
      <Markdown breaks text={text} writing={writing} />
    </div>
  );
}

function Fold({
  title,
  note,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="fold"
      onToggle={(event) => {
        if (event.target === event.currentTarget) {
          setOpen(event.currentTarget.open);
        }
      }}
    >
      <summary>
        <span className="gist">{title}</span>
        {note}
        <ChevronIcon />
      </summary>
      {open && <div className="inside">{children}</div>}
    </details>
  );
}

function plural(count: number, one: string, many: string): Array<string> {
  return count === 0 ? [] : [count === 1 ? one : `${many.replace("#", String(count))}`];
}

function didWords(steps: ReadonlyArray<Step>): string {
  const { ran, read, edited, used } = didOf(steps);
  const said = [
    ...plural(ran, "ran a command", "ran # commands"),
    ...plural(read, "read a file", "read # files"),
    ...plural(edited, "made an edit", "made # edits"),
    ...plural(used, "used a tool", "used # tools"),
  ].join(", ");
  return said === "" ? "Thought" : said.charAt(0).toUpperCase() + said.slice(1);
}

function StepsRow({
  steps,
  going,
  whole,
}: {
  steps: ReadonlyArray<Step>;
  going: boolean;
  whole: Whole;
}) {
  const last = steps.at(-1);
  if (steps.length === 1 && last !== undefined && !going) {
    return <StepRow step={last} whole={whole} />;
  }
  const running = steps.findLast((step) => step.kind === "call" && isGoing(step));
  const now = running ?? last;
  const { failed } = didOf(steps);
  return (
    <>
      <Fold
        title={
          going && now !== undefined ? (
            <>
              <span className="working" aria-hidden="true" />{" "}
              {now.kind === "call" ? <CallWords call={now} /> : "Thinking…"}
            </>
          ) : (
            didWords(steps)
          )
        }
        note={failed > 0 && !going && <span className="failed">{failed} failed</span>}
      >
        {steps.map((step) => (
          <StepRow key={step.key} step={step} whole={whole} />
        ))}
      </Fold>
      {running?.kind === "call" && running.output !== "" && (
        <pre className="code tail">{running.output.trimEnd().split("\n").slice(-6).join("\n")}</pre>
      )}
    </>
  );
}

function StepRow({ step, whole }: { step: Step; whole: Whole }) {
  return step.kind === "call" ? (
    <CallRow call={step} whole={whole} />
  ) : (
    <Fold title={step.writing ? "Thinking…" : "Thought"}>
      <p className="thought">{step.text}</p>
    </Fold>
  );
}

const VERBS = new Map([
  ["bash", ["Running", "Ran"]],
  ["read", ["Reading", "Read"]],
  ["edit", ["Editing", "Edited"]],
  ["write", ["Writing", "Wrote"]],
]);

function CallWords({ call }: { call: Call }) {
  return (
    <>
      <b>{VERBS.get(call.name)?.[isGoing(call) ? 0 : 1] ?? call.name}</b>{" "}
      <span className="argument">{gist(call.arguments)}</span>
    </>
  );
}

function callNote(call: Call): ReactNode {
  if (call.status === "failed") {
    return <span className="failed">failed</span>;
  }
  if (call.status === "stopped") {
    return <span className="quiet">stopped</span>;
  }
  if (call.status === "parked") {
    return <span className="quiet">waiting</span>;
  }
  return call.durationMs !== undefined && call.durationMs >= 1000 ? (
    <span className="quiet">{(call.durationMs / 1000).toFixed(1)} s</span>
  ) : null;
}

function CallRow({ call, whole }: { call: Call; whole: Whole }) {
  const { pending, problem, run } = useAction();
  const [full, setFull] = useState<Array<TimelineEntry>>();
  const shown = full === undefined ? call : unclipped(call, full);
  return (
    <Fold title={<CallWords call={call} />} note={callNote(call)}>
      {shown.patch === undefined ? (
        Object.entries(shown.arguments).map(([name, value]) => (
          <div key={name}>
            <span className="quiet">{name}</span>
            <pre className="code">{value}</pre>
          </div>
        ))
      ) : (
        <Diff patch={shown.patch} />
      )}
      {shown.output !== "" && (shown.patch === undefined || call.status === "failed") && (
        <pre className="code output">{shown.output}</pre>
      )}
      {call.clippedIn.length > 0 && full === undefined && (
        <button
          type="button"
          className="plain"
          disabled={pending}
          onClick={() => void run(async () => setFull(await whole(call.clippedIn)))}
        >
          Show all of it
        </button>
      )}
      <Notice problem={problem} />
    </Fold>
  );
}

function unclipped(call: Call, entries: ReadonlyArray<TimelineEntry>): Call {
  const parts = entries.flatMap((entry) => entry.parts);
  const asked = parts.find((part) => part.type === "tool_call" && part.callId === call.callId);
  const result = parts.find((part) => part.type === "tool_result" && part.callId === call.callId);
  return {
    ...call,
    arguments: asked?.type === "tool_call" ? asked.arguments : call.arguments,
    output: result?.type === "tool_result" ? result.text : call.output,
    patch: result?.type === "tool_result" ? result.patch : call.patch,
  };
}
