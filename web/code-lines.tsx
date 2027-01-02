import { Fragment, memo, useMemo, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import type { colored, Run } from "./code-colors.ts";
import { numbersFor } from "./code-layout.ts";
import { extensionOf } from "./file-text.ts";
import { patchKinds } from "./patch-kinds.ts";

let colors: { colored: typeof colored } | undefined;
let loading: Promise<void> | undefined;
const watchers = new Set<() => void>();

export function loadColors(): Promise<void> {
  loading ??= import("./code-colors.ts")
    .then(async (module) => {
      await module.start();
      colors = module;
      for (const watcher of watchers) {
        watcher();
      }
    })
    .catch((error: unknown) => {
      loading = undefined;
      reportError(error);
    });
  return loading;
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  void loadColors();
  return () => watchers.delete(watcher);
}

// agent-default (not a user rule): 2027-01-02 — a longer text has more colored words than a phone draws at once.
const MOST_COLORED = 300_000;

export function useColored(name: string, text: string): Array<Array<Run>> | undefined {
  const ready = useSyncExternalStore(watch, () => colors);
  return useMemo(
    () => (text.length > MOST_COLORED ? undefined : ready?.colored(name, text)),
    [ready, name, text],
  );
}

function Runs({ runs }: { runs: ReadonlyArray<Run> }) {
  return runs.map(({ text, color }, index) =>
    color === undefined ? (
      <Fragment key={index}>{text}</Fragment>
    ) : (
      <span key={index} style={{ color }}>
        {text}
      </span>
    ),
  );
}

const isThere = ({ text }: Run): boolean => text !== "";

function splitAt(runs: ReadonlyArray<Run>, at: number): [Array<Run>, Array<Run>] {
  const before: Array<Run> = [];
  const after: Array<Run> = [];
  let from = 0;
  for (const { text, color } of runs) {
    const cut = Math.min(Math.max(at - from, 0), text.length);
    before.push({ text: text.slice(0, cut), color });
    after.push({ text: text.slice(cut), color });
    from += text.length;
  }
  return [before.filter(isThere), after.filter(isThere)];
}

// Browsers break a line between its indentation and a word that is too long for it, which leaves an empty line.
// agent-default (not a user rule): 2027-01-02 — a word of this many letters may be too long for a phone.
const LONG_WORD = /^\s+\S(?=\S{19})/;

export function Colored({ line, runs }: { line: string; runs: ReadonlyArray<Run> | undefined }) {
  const all =
    runs !== undefined && runs.map(({ text }) => text).join("") === line
      ? runs
      : [{ text: line, color: undefined }];
  const start = LONG_WORD.exec(line)?.[0].length;
  if (start === undefined) {
    return <Runs runs={all} />;
  }
  const [kept, rest] = splitAt(all, start);
  return (
    <>
      <span className="kept-together">
        <Runs runs={kept} />
      </span>
      <Runs runs={rest} />
    </>
  );
}

// agent-default (not a user rule): 2027-01-02 — the rest of a line that doesn't fit begins at most this far in, so that a phone has room for it.
const MOST_IN = 16;
const TAB = 2;

function hanging(line: string): CSSProperties & { "--in": number } {
  const before = /^\s*/.exec(line)?.[0] ?? "";
  const tabs = before.split("\t").length - 1;
  return { "--in": Math.min(before.length + tabs * (TAB - 1), MOST_IN) };
}

const isPatch = (name: string): boolean => ["patch", "diff"].includes(extensionOf(name));

export const CodeLines = memo(function CodeLines({
  name,
  written,
  shown,
  first,
}: {
  name: string;
  written: string;
  shown: string;
  first: number;
}) {
  const text = shown.replace(/\n$/, "");
  const lines = useMemo(() => text.split("\n"), [text]);
  const numbers = useMemo(
    () => (shown === written ? undefined : numbersFor(written, text, first)),
    [shown, written, text, first],
  );
  const kinds = useMemo(() => (isPatch(name) ? patchKinds(lines) : undefined), [name, lines]);
  const runs = useColored(name, text);
  return lines.map((line, index) => (
    <div
      key={index}
      data-line={numbers === undefined ? first + index : (numbers[index] ?? "")}
      data-kind={kinds?.[index]}
      style={hanging(line)}
    >
      <Colored line={line} runs={kinds === undefined ? runs?.[index] : undefined} />
      {"\n"}
    </div>
  ));
});
