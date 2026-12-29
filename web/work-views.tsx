import { Markdown } from "@earendil-works/elanor-markdown/react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { DesktopSession } from "../clients/pi-roam/desktop-session.ts";
import { parseDesktopView, parseFileView } from "../src/work-views.ts";
import type { FileView } from "../src/work-views.ts";
import { answerComponents } from "./agent-mentions.tsx";
import { desktopSocket, fileUrl } from "./api.ts";
import { Loading } from "./cloud.tsx";
import { Diff } from "./diff.tsx";
import { go, useRead } from "./hooks.ts";
import { ChevronIcon, DesktopIcon, FilesIcon } from "./icons.tsx";
import { LiveDesktopContext } from "./live-desktop.ts";
import { Notice } from "./notice.tsx";

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const timeOf = (at: number): string =>
  (new Date(at).toDateString() === new Date().toDateString() ? clock : dayAndClock).format(at);

type Shown = {
  id: string;
  /** Another member's agent, through whom its files are read. */
  shared: string | undefined;
  /** The file id of a newer version of it further down. */
  updatedBy: string | undefined;
};

function useKept<View>({ id, shared }: Shown, parse: (raw: unknown) => View | undefined) {
  const { value: view, problem } = useRead(
    useCallback(async () => {
      const response = await fetch(fileUrl(id, shared));
      const read = response.ok ? parse(await response.json()) : undefined;
      if (read === undefined) {
        throw new Error("This couldn’t be loaded.");
      }
      return read;
    }, [id, shared, parse]),
  );
  return { view, problem };
}

/** One line for what a newer version further down has replaced. */
function Earlier({ icon, name, updatedBy }: { icon: ReactNode; name: string; updatedBy: string }) {
  return (
    <button
      type="button"
      className="view-earlier"
      onClick={() =>
        document
          .getElementById(`view-${updatedBy}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" })
      }
    >
      {icon}
      <span className="name">{name}</span>
      <span className="quiet">Updated below</span>
    </button>
  );
}

/** An agent's screen in the conversation: live while the agent works, and as it was sent otherwise. A press opens it. */
export function DesktopShown({ agent, ...shown }: Shown & { agent: string }) {
  const { view, problem } = useKept(shown, parseDesktopView);
  const isLatest = useContext(LiveDesktopContext) === shown.id;
  const [last, setLast] = useState<string>();
  if (shown.updatedBy !== undefined) {
    return <Earlier icon={<DesktopIcon />} name="Desktop" updatedBy={shown.updatedBy} />;
  }
  if (view === undefined) {
    return problem === undefined ? <Loading what="desktop" /> : <Notice problem={problem} />;
  }
  const picture = <img src={last ?? fileUrl(view.picture, shown.shared)} alt="The desktop" />;
  return (
    <figure id={`view-${shown.id}`} className="view">
      {shown.shared === undefined ? (
        <button
          type="button"
          className="view-head"
          aria-label="Open the desktop"
          onClick={() => go(`/a/${agent}/desktop`)}
        >
          <DesktopIcon />
          <span className="name">Desktop</span>
          {isLatest ? (
            <span className="live">Live</span>
          ) : (
            <span className="quiet">{timeOf(view.at)}</span>
          )}
          <ChevronIcon />
          <span className="view-screen">
            {picture}
            {isLatest && <LiveScreen agent={agent} onLast={setLast} />}
          </span>
        </button>
      ) : (
        <div className="view-head">
          <DesktopIcon />
          <span className="name">Desktop</span>
          <span className="quiet">{timeOf(view.at)}</span>
          <span className="view-screen">{picture}</span>
        </div>
      )}
      {view.note !== undefined && <figcaption>{view.note}</figcaption>}
    </figure>
  );
}

/** Draws the screen over its picture while it is in sight, and hands over what it showed last. */
function LiveScreen({ agent, onLast }: { agent: string; onLast: (picture: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [isInSight, setInSight] = useState(false);
  const [isLive, setLive] = useState(false);
  useEffect(() => {
    if (canvas.current === null) {
      return undefined;
    }
    const seen = new IntersectionObserver(([entry]) => setInSight(entry?.isIntersecting === true));
    seen.observe(canvas.current);
    return () => seen.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (element === null || !isInSight) {
      return undefined;
    }
    let wasLive = false;
    const session = new DesktopSession(
      element,
      (channel) => desktopSocket(agent, channel),
      ({ kind }) => {
        wasLive ||= kind === "live";
        setLive(kind === "live");
      },
    );
    return () => {
      if (wasLive && element.width > 0) {
        onLast(element.toDataURL("image/jpeg"));
      }
      setLive(false);
      session.stop();
    };
  }, [agent, isInSight, onLast]);
  return <canvas ref={canvas} data-live={isLive ? "" : undefined} aria-hidden="true" />;
}

// agent-default (not a user rule): 2026-12-29 — how many lines of a file show before a press shows the rest.
const FIRST_LINES = 12;

const isMarkdown = (path: string): boolean => /\.(?:md|markdown)$/i.test(path);

/** A file of the agent's workspace in the conversation, or what changed in it: its first lines, until a press. */
export function FileShown({ agent, ...shown }: Shown & { agent: string }) {
  const { view, problem } = useKept(shown, parseFileView);
  const [isWhole, setWhole] = useState(false);
  if (view === undefined) {
    return problem === undefined ? <Loading what="file" /> : <Notice problem={problem} />;
  }
  const name = view.path.split("/").at(-1) ?? view.path;
  if (shown.updatedBy !== undefined) {
    return <Earlier icon={<FilesIcon />} name={name} updatedBy={shown.updatedBy} />;
  }
  const lines = (view.kind === "text" ? view.text : view.patch).split("\n");
  const isLong = lines.length > FIRST_LINES + 2;
  const count = isWhole || !isLong ? lines.length : FIRST_LINES;
  const head = (
    <>
      <FilesIcon />
      <span className="name" title={view.path}>
        {name}
      </span>
      <FileMeasure view={view} shown={lines.length} />
    </>
  );
  return (
    <figure id={`view-${shown.id}`} className="view">
      {view.kind === "changes" ? (
        <button
          type="button"
          className="view-head"
          aria-label={`What changed in ${view.path}`}
          onClick={() => go(`/a/${agent}/changes`)}
        >
          {head}
          <ChevronIcon />
        </button>
      ) : (
        <div className="view-head">{head}</div>
      )}
      <div className="view-text" data-cut={isWhole || !isLong ? undefined : ""}>
        {view.kind === "changes" ? (
          <Diff patch={lines.slice(0, count).join("\n")} />
        ) : isMarkdown(view.path) ? (
          <div className="answer" data-text-context="prose">
            <Markdown
              text={lines.slice(0, count).join("\n")}
              writing={false}
              components={answerComponents}
            />
          </div>
        ) : (
          <Numbered lines={lines.slice(0, count)} from={view.from} />
        )}
      </div>
      {isLong && (
        <button type="button" className="view-more" onClick={() => setWhole(!isWhole)}>
          {isWhole ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      )}
      {view.note !== undefined && <figcaption>{view.note}</figcaption>}
    </figure>
  );
}

function FileMeasure({ view, shown }: { view: FileView; shown: number }) {
  if (view.kind === "text") {
    return shown === view.lines ? null : (
      <span className="quiet">
        Lines {view.from}–{view.from + shown - 1}
      </span>
    );
  }
  return (
    <>
      {view.additions > 0 && <span className="added">+{view.additions}</span>}
      {view.deletions > 0 && <span className="removed">−{view.deletions}</span>}
    </>
  );
}

function Numbered({ lines, from }: { lines: ReadonlyArray<string>; from: number }) {
  return (
    <div className="diff">
      {lines.map((line, index) => (
        <div key={index}>
          <span className="number">{from + index}</span>
          <span className="line">{line}</span>
        </div>
      ))}
    </div>
  );
}
