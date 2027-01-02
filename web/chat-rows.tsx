import { withSpokenQuote } from "../src/spoken-quote.ts";
import { ReadAloud } from "./read-aloud.tsx";
import { DraftIcon } from "@earendil-works/elanor-icons-react/draft";
import { LinkIcon } from "@earendil-works/elanor-icons-react/link";
import { ReplyIcon } from "@earendil-works/elanor-icons-react/reply";
import { FastMarkdown } from "./fast-markdown.tsx";
import { Chip, CopyButton, FileCard, IconButton, Popover } from "@earendil-works/elanor-react";
import {
  createContext,
  Fragment,
  lazy,
  memo,
  Suspense,
  useContext,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import { RowLine } from "./row-line.tsx";
import { isRowUnread, treesOf } from "./sections.ts";
import type { AgentLanding, AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyOf } from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { didOf, withoutTimeLeft } from "../clients/pi-roam/shared/chat-model.ts";
import type {
  Made,
  Picture,
  Row,
  Shown,
  StartedAgent,
  Turn,
} from "../clients/pi-roam/shared/chat-model.ts";
import { watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { deriveChildRequestId } from "../src/protocol.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { answeredIn, isSavedSecret } from "../src/answered.ts";
import type { Answered } from "../src/answered.ts";
import { AgentLink } from "./agent-link.tsx";
import { agentsById, AgentsContext } from "./agent-mentions.tsx";
import { ago, lineOf, MarkSign, NodeSign, StartedSign, StartedSigns } from "./agent-list.tsx";
import { BeforeAfter, sizeIn } from "./before-after.tsx";
import { Thumb } from "./decision.tsx";
import { imageUrl, livePageUrl } from "./api.ts";
import { ChevronIcon } from "./icons.tsx";
import { go, useCoarsePointer, useNow } from "./hooks.ts";
import { countText } from "./figure-text.ts";
import { Fold } from "./fold.tsx";
import { handBackOf, leadOf } from "../clients/pi-roam/shared/hand-back.ts";
import type { ProofKind } from "../clients/pi-roam/shared/hand-back.ts";
import { Tracks } from "./tracks.tsx";
import { isLivePage } from "../src/live-page.ts";
import { uiViewKind } from "../src/ui-views.ts";
import { ViewCover } from "./view-cover.tsx";
import { LivePage } from "./live-page.tsx";
import { takeBack } from "./outbox.ts";
import { NONE_ASKED, shownFor } from "./shown.ts";
import type { AskedNow } from "./shown.ts";
import { VisibleImage, open, Pictures, PictureStrip } from "./pictures.tsx";
import { Recording } from "./recording.tsx";
import { spanWords } from "./span.ts";
import { didWords, Landed, StepsRow, Trace } from "./steps.tsx";
import { traceOf } from "./trace.ts";

const DesktopShown = lazy(() =>
  import("./work-views.tsx").then((m) => ({ default: m.DesktopShown })),
);
const FileShown = lazy(() => import("./work-views.tsx").then((m) => ({ default: m.FileShown })));
const SignedInShown = lazy(() =>
  import("./signed-in.tsx").then((m) => ({ default: m.SignedInShown })),
);
const MapView = lazy(() => import("./map-view.tsx").then((m) => ({ default: m.MapView })));
import type { Shot } from "./pictures.tsx";
import { FileLink } from "./file-link.tsx";
import { sizeText } from "./file-text.ts";
import {
  marksOf,
  piecesOf,
  quotesOf,
  withoutLoneMarks,
  withoutPictureMarks,
} from "../src/marked-words.ts";
import type { Sending } from "./sending.ts";
import { arrivedFile, attachmentUrl, useUploads } from "./uploads.ts";
import { childOrder, FEW, startedPath, startedWords } from "./started.ts";

const NONE: ReadonlyArray<AgentLanding> = [];
const NO_REACTIONS: ReadonlyArray<string> = [];
const NO_FILES: ReadonlyArray<TimelineFile> = [];

export const ChatRow = memo(function ChatRow({
  row,
  agent,
  reader,
  onQuote,
  onChange,
  going,
  target,
  waits,
  landings = NONE,
  part,
  earlierSteps,
  earlierPending = false,
}: {
  row: Shown | Turn;
  agent: string;
  reader: string | undefined;
  onQuote: ((text: string) => void) | undefined;
  onChange?: ((answered: Answered) => void) | undefined;
  going: boolean;
  target: string | undefined;
  waits?: string;
  landings?: ReadonlyArray<AgentLanding>;
  part?: AnswerPart | undefined;
  earlierSteps?: (() => void) | undefined;
  earlierPending?: boolean;
}) {
  switch (row.kind) {
    case "message": {
      if (row.agent !== undefined) {
        return <FromAgent agent={agent} from={row.agent} row={row} target={target} waits={waits} />;
      }
      const { answered, rest } = answeredIn(row.text);
      return (
        <Said
          id={row.key}
          agent={agent}
          linked={row.key === target}
          text={row.images > 0 ? withoutPictureMarks(rest) : rest}
          files={row.files}
          note={noteOf(row.from === reader ? undefined : row.from, waits)}
          at={row.at}
          reactions={row.reactions}
        >
          <Brought agent={agent} row={row} />
          {answered.map((one) => (
            <div key={one.question} className="answered">
              <span className="quiet">{one.question}</span>
              <span className="chosen">
                <AnsweredThumb agent={agent} entry={row.entry} answered={one} />
                <b>{one.answer}</b>
              </span>
              {onChange !== undefined && (
                <button
                  type="button"
                  aria-label={`Change the answer to: ${one.question}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isSavedSecret(one.answer)) {
                      go("/settings/secrets");
                    } else {
                      onChange(one);
                    }
                  }}
                >
                  Change
                </button>
              )}
            </div>
          ))}
        </Said>
      );
    }
    case "answer":
      return (
        <AnswerRow
          row={row}
          agent={agent}
          target={target}
          landings={landings}
          onQuote={onQuote}
          part={part}
        />
      );
    case "steps":
      return <StepsRow agent={agent} steps={row.steps} going={going} />;
    case "report":
      return (
        <Fold
          title={
            <>
              <AgentLink agent={row.agent}>{row.name}</AgentLink>{" "}
              {row.failed ? "ended without an answer" : "finished"}
              <Waits>{waits}</Waits>
            </>
          }
        >
          <Others text={row.text} />
        </Fold>
      );
    case "marker":
      return (
        <Fold
          title={
            row.mark === "reset"
              ? "New context"
              : `Compacted${row.from === undefined ? "" : ` from ${countText(row.from)} tokens`}`
          }
          note={row.at !== undefined && <Clock at={row.at} />}
        >
          <Others text={row.text} />
        </Fold>
      );
    case "event":
      return <Event row={row} waits={waits} />;
    case "image":
      return <Pictures shots={[shotOf(agent, row)]} />;
    case "made":
      return <MadeRow agent={agent} made={row} />;
    case "turn":
      return (
        <Fold
          title={<WorkedFor turn={row} />}
          target={row.rows.find(({ key }) => key === target)?.key}
        >
          <div className="turn">
            {earlierSteps !== undefined && (
              <button
                type="button"
                className="plain earlier-steps"
                disabled={earlierPending}
                onClick={earlierSteps}
              >
                Show earlier steps
              </button>
            )}
            {row.rows.map((inner) =>
              inner.kind === "steps" ? (
                <Trace key={inner.key} agent={agent} lines={traceOf(inner.steps)} readsAhead />
              ) : (
                <ChatRow
                  key={inner.key}
                  row={inner}
                  agent={agent}
                  reader={reader}
                  onQuote={onQuote}
                  onChange={onChange}
                  going={false}
                  target={target}
                />
              ),
            )}
          </div>
        </Fold>
      );
    default:
      return <ErrorRow row={row} going={going} />;
  }
});

const Waits = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : <span className="waits"> · {children}</span>;

const noteOf = (from: string | undefined, waits: string | undefined): string | undefined =>
  from === undefined || waits === undefined ? (from ?? waits) : `${from} · ${waits}`;

const Others = ({ text, children }: { text: string; children?: ReactNode }) => (
  <div className="turn others">
    <Answer text={text} writing={false} />
    {children}
  </div>
);

function FromAgent({
  agent,
  from,
  row,
  target,
  waits,
}: {
  agent: string;
  from: string;
  row: Extract<Row, { kind: "message" }>;
  target: string | undefined;
  waits: string | undefined;
}) {
  const isTarget = row.key === target;
  const { reactions = NO_REACTIONS } = row;
  const text = row.images > 0 ? withoutPictureMarks(row.text) : row.text;
  return (
    <div className="from-agent" id={`m${row.key}`} data-linked={isTarget ? "" : undefined}>
      <Fold
        title={
          <>
            Message from <AgentLink agent={from}>{row.from}</AgentLink>
            <Waits>{waits}</Waits>
          </>
        }
        note={reactions.length > 0 && <Reactions reactions={reactions} />}
        preview={plainWords(text)}
        target={isTarget ? row.key : undefined}
      >
        <Others text={text}>
          {row.at !== undefined && (
            <div className="acts">
              <LinkButton agent={agent} id={row.key} />
              <Clock at={row.at} />
            </div>
          )}
        </Others>
      </Fold>
      <Brought agent={agent} row={row} />
    </div>
  );
}

function Reactions({ reactions }: { reactions: ReadonlyArray<string> }) {
  const [atFirst] = useState(reactions);
  return (
    <span
      className="reactions"
      role="img"
      aria-label={`The agent reacted with ${reactions.join(" ")}`}
    >
      {reactions.map((one) => (
        <span key={one} data-arrived={atFirst.includes(one) ? undefined : ""}>
          {one}
        </span>
      ))}
    </span>
  );
}

function ErrorRow({ row, going }: { row: Extract<Row, { kind: "error" }>; going: boolean }) {
  const { from, to, times } = row;
  const isOver = row.passed || !going;
  const span =
    isOver && from !== undefined && to !== undefined ? ` over ${spanWords(to - from)}` : "";
  return (
    <p className={`aside ${row.passed ? "" : going ? "retrying" : "failed"}`}>
      <span>
        {isOver ? row.text : withoutTimeLeft(row.text)}
        {times > 1 && (
          <span className="tries">
            Tried {times} times
            {span}
            {row.passed && ", then went on"}
            {!isOver && from !== undefined && (
              <>
                {" since "}
                <Clock at={from} />
              </>
            )}
          </span>
        )}
      </span>
    </p>
  );
}

// agent-default (not a user rule): 2027-01-02 — from how long a wait on its end is a time of day instead of a countdown.
const LONG_WAIT_MS = 10 * 60_000;

export function Retrying({
  retry,
}: {
  retry: { at: number; why: string | undefined } | undefined;
}) {
  const now = useNow();
  const left = (retry?.at ?? 0) - now;
  return (
    <p className="aside">
      <MarkSign mark="retrying" />
      <span>
        {retry?.why !== undefined && `${retry.why} `}
        {left < 1000 ? (
          "Trying again…"
        ) : left < LONG_WAIT_MS ? (
          `Trying again in ${spanWords(left)}`
        ) : (
          <>
            Trying again at <Clock at={retry?.at ?? 0} />
          </>
        )}
      </span>
    </p>
  );
}

function WorkedFor({ turn }: { turn: Turn }) {
  const steps = useMemo(
    () => turn.rows.flatMap((row) => (row.kind === "steps" ? row.steps : [])),
    [turn.rows],
  );
  const { failed } = didOf(steps);
  const isSentBack = turn.rows.some((row) => row.kind === "event" && row.within === true);
  return (
    <>
      {turn.ms === undefined || turn.ms < 1000
        ? didWords(steps)
        : `Worked for ${spanWords(turn.ms)}`}
      <Landed steps={steps} />
      {failed > 0 && ` · ${failed}\u00A0failed`}
      {isSentBack && " · sent back once"}
    </>
  );
}

function Event({
  row,
  waits,
}: {
  row: Extract<Row, { kind: "event" }>;
  waits: string | undefined;
}) {
  const line = (
    <>
      {row.url === undefined ? (
        row.from
      ) : (
        <a href={row.url} target="_blank" rel="noreferrer">
          {watchLabel(row.url)}
        </a>
      )}
      : {waits === undefined ? row.title : row.title.replace(/\.$/, "")}
      <Waits>{waits}</Waits>
    </>
  );
  const time = row.at !== undefined && <Clock at={row.at} />;
  return row.more === "" ? (
    <p className="aside">
      <span className="gist">{line}</span>
      {time}
    </p>
  ) : (
    <Fold title={line} note={time}>
      <Others text={row.more} />
    </Fold>
  );
}

const shotOf = (agent: string, { entry, index }: Picture): Shot => ({
  src: imageUrl(agent, entry, index),
  alt: "Picture",
});

export const SupersededViewsContext = createContext<ReadonlyMap<string, string>>(new Map());

type AnswerPart = "lead" | "rest";

export const AskedContext = createContext<AskedNow>(NONE_ASKED);

function AnsweredThumb({
  agent,
  entry,
  answered,
}: {
  agent: string;
  entry: number;
  answered: Answered;
}) {
  const asked = useContext(AskedContext).byAnswer.get(entry)?.get(answered.question);
  const shared = useSharedAgent(agent);
  const shown = asked === undefined ? undefined : shownFor(asked, answered.answer);
  if (asked === undefined || shown === undefined) {
    return null;
  }
  const isOfOption = asked.options.some(({ label }) => label === shown.label);
  return (
    <Thumb
      options={isOfOption ? asked.options : [{ label: shown.label, shows: shown.file }]}
      chosen={shown.label}
      agent={shared}
    />
  );
}

export function MadeRow({ agent, made }: { agent: string; made: Made }) {
  const urlOf = useFileUrl(agent);
  const shared = useSharedAgent(agent);
  const superseded = useContext(SupersededViewsContext);
  const { elsewhere, files: inQuestions } = useContext(AskedContext);
  const files = made.files.filter(({ id }) => !inQuestions.has(id));
  const asked = made.asked.filter((one) => !elsewhere.has(one));
  const pages = files.filter((file) => isLivePage(file.contentType));
  const views = files.flatMap((file) => {
    const kind = uiViewKind(file.contentType);
    return kind === undefined ? [] : [{ file, kind }];
  });
  const viewIds = new Set(views.map(({ file }) => file.id));
  const { changes, pictures, agents } = made;
  if (changes.length + pictures.length + agents.length + files.length + asked.length === 0) {
    return null;
  }
  return (
    <div className="made">
      {made.changes.map((change) => (
        <BeforeAfter key={change.after.id} change={change} urlOf={urlOf} />
      ))}
      <PictureStrip shots={made.pictures.map((picture) => shotOf(agent, picture))} />
      <Files
        agent={agent}
        files={files.filter((file) => !pages.includes(file) && !viewIds.has(file.id))}
      />
      {views.map(({ file: { id, name }, kind }) => {
        const shown = { id, shared, updatedBy: superseded.get(id) };
        return (
          <Suspense key={id} fallback={<ViewCover kind={kind} id={id} />}>
            {kind === "map" ? (
              <MapView {...shown} name={name} />
            ) : kind === "desktop" ? (
              <DesktopShown {...shown} agent={agent} />
            ) : kind === "sign-in" ? (
              <SignedInShown {...shown} />
            ) : (
              <FileShown {...shown} agent={agent} />
            )}
          </Suspense>
        );
      })}
      {pages.map((page) => (
        <Fragment key={page.id}>
          <LivePage id={page.id} src={livePageUrl(page.id, shared)} name={page.name} />
          <FileNote file={page} />
        </Fragment>
      ))}
      {asked.map(({ question, shows, options }) => (
        <div key={question} className="answered">
          <span className="quiet">{question}</span>
          <span className="chosen">
            {(shows === undefined ? options : [{ label: question, shows }]).map(
              ({ label }, _, all) => (
                <Thumb key={label} options={all} chosen={label} agent={shared} />
              ),
            )}
          </span>
        </div>
      ))}
      <StartedAgents parent={agent} started={made.agents} />
    </div>
  );
}

export function nodesOf(agents: ReadonlyArray<AgentRow>): Map<string, AgentNode> {
  const nodes = new Map<string, AgentNode>();
  const keep = (node: AgentNode) => {
    nodes.set(node.agent.id, node);
    node.children.forEach(keep);
  };
  treesOf(agents).forEach(keep);
  return nodes;
}

export const NodesContext = createContext<ReadonlyMap<string, AgentNode>>(new Map());

const agentsByRequestIdCache = new WeakMap<ReadonlyArray<AgentRow>, Map<string, AgentRow>>();

function agentsByRequestId(agents: ReadonlyArray<AgentRow>): Map<string, AgentRow> {
  const cached = agentsByRequestIdCache.get(agents);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map<string, AgentRow>();
  for (const agent of agents) {
    if (agent.requestId !== undefined) {
      map.set(agent.requestId, agent);
    }
  }
  agentsByRequestIdCache.set(agents, map);
  return map;
}

function StartedAgents({
  parent,
  started,
}: {
  parent: string;
  started: ReadonlyArray<StartedAgent>;
}) {
  const agents = useContext(AgentsContext);
  const nodes = useContext(NodesContext);
  if (started.length === 0) {
    return null;
  }
  const byRequestId = agentsByRequestId(agents);
  const lines = started.map(({ callId, name }) => {
    const requestId = deriveChildRequestId(parent, callId);
    const found = byRequestId.get(requestId);
    return { key: callId, name, node: found === undefined ? undefined : nodes.get(found.id) };
  });
  return lines.length === 1 ? (
    <AgentLines lines={lines} isAlone />
  ) : (
    <Fold title={`Started ${lines.length} agents`}>
      <AgentLines lines={lines} />
    </Fold>
  );
}

export function Below({ agent, started }: { agent: string; started: ReadonlyArray<AgentNode> }) {
  const now = useNow();
  const children = started.toSorted(childOrder);
  const all = children.flatMap(familyOf);
  const sign = <StartedSigns nodes={children} now={now} />;
  return all.length > FEW ? (
    <li>
      <button type="button" className="aside opens" onClick={() => go(startedPath(agent))}>
        <span className="sign">{sign}</span>
        <span className="gist">{startedWords(all)}</span>
        <ChevronIcon />
      </button>
    </li>
  ) : (
    <li>
      <Fold sign={sign} title={startedWords(all)}>
        <AgentLines
          lines={children.map((node) => ({ key: node.agent.id, name: node.agent.name, node }))}
        />
      </Fold>
    </li>
  );
}

function AgentLines({
  lines,
  isAlone = false,
}: {
  lines: ReadonlyArray<{ key: string; name: string; node: AgentNode | undefined }>;
  isAlone?: boolean;
}) {
  const now = useNow();
  const [showsAll, setShowsAll] = useState(false);
  const Sign = isAlone ? StartedSign : NodeSign;
  const shown = showsAll ? lines : lines.slice(0, FEW);
  return (
    <ul className="subs">
      {shown.map(({ key, name, node }) => (
        <li key={key}>
          {node === undefined ? (
            <span className="sub">
              <MarkSign mark="none" />
              <span className="name">{name}</span>
            </span>
          ) : (
            <AgentLink agent={node.agent.id} className="sub">
              <Sign node={node} now={now} />
              <span className="name" data-unread={isRowUnread(node, now) || undefined}>
                {node.agent.name}
              </span>
              <RowLine parts={lineOf(node.agent)} />
              {node.agent.status !== "running" && <time>{ago(node.agent.updatedAt)}</time>}
            </AgentLink>
          )}
        </li>
      ))}
      {shown.length < lines.length && (
        <li>
          <button type="button" className="sub more-subs" onClick={() => setShowsAll(true)}>
            Show {lines.length - shown.length} more
          </button>
        </li>
      )}
    </ul>
  );
}

export function Said({
  id,
  agent,
  linked = false,
  isLeaving = false,
  text,
  files = NO_FILES,
  note,
  at,
  reactions = NO_REACTIONS,
  children,
}: {
  id?: string;
  agent?: string;
  linked?: boolean;
  isLeaving?: boolean;
  text: string;
  files?: ReadonlyArray<TimelineFile>;
  note?: ReactNode;
  at?: number | undefined;
  reactions?: ReadonlyArray<string> | undefined;
  children?: ReactNode;
}) {
  const [showsActs, setShowsActs] = useState(false);
  const marks = marksOf(files);
  const seen = new Map<string, number>();
  return (
    <div
      className="said"
      id={id === undefined ? undefined : `m${id}`}
      data-linked={linked ? "" : undefined}
      data-leaving={isLeaving ? "" : undefined}
      data-acts={showsActs || linked ? "" : undefined}
      onClick={({ currentTarget, nativeEvent }) => {
        const path = nativeEvent.composedPath();
        const own = [...currentTarget.querySelectorAll("a,button,img,video,audio")];
        if (!own.some((one) => path.includes(one))) {
          setShowsActs(!showsActs);
        }
      }}
    >
      {note !== undefined && !isLeaving && <span className="quiet">{note}</span>}
      {children}
      {quotesOf(withoutLoneMarks(withSpokenQuote(text), marks)).map(({ quoted, words }, index) =>
        quoted ? (
          <blockquote key={index}>{words}</blockquote>
        ) : (
          <p key={index}>
            <MarkedWords agent={agent} pieces={piecesOf(words, marks, seen)} />
          </p>
        ),
      )}
      {(at !== undefined || (isLeaving && note !== undefined)) && (
        <div className="acts">
          {at !== undefined ? (
            <>
              {agent !== undefined && id !== undefined && <LinkButton agent={agent} id={id} />}
              <Clock at={at} />
            </>
          ) : (
            <span className="quiet">{note}</span>
          )}
        </div>
      )}
      {reactions.length > 0 && <Reactions reactions={reactions} />}
    </div>
  );
}

function LinkButton({ agent, id }: { agent: string; id: string }) {
  return (
    <CopyButton
      value={() => `${location.origin}/a/${agent}#m${id}`}
      icon={<LinkIcon />}
      aria-label="Copy a link to this message"
      hierarchy="tertiary"
    />
  );
}

export const plainWords = (text: string) => text.replaceAll(/[\s#*`>|]+/g, " ").trim();

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function Clock({ at }: { at: number }) {
  const when = new Date(at);
  const [today] = useState(() => new Date().toDateString());
  const touch = useCoarsePointer();
  const full = when.toLocaleString();
  const time = (
    <time dateTime={when.toISOString()} title={full}>
      {when.toDateString() !== today && <span>{day.format(when)},</span>}{" "}
      <span>{clock.format(when)}</span>
    </time>
  );
  return touch ? (
    <Popover.Root>
      <Popover.Trigger className="stamp" aria-label={full}>
        {time}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={8}>
          <Popover.Popup>
            <Popover.Title className="touch-detail">{full}</Popover.Title>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  ) : (
    time
  );
}

export function Leaving({ agent, one }: { agent: string; one: Sending }) {
  const uploads = useUploads();
  const { text, brings = NO_FILES, key, waits } = one;
  const isUploading = brings.some(({ id }) => uploads.get(id)?.state === "going");
  const files = brings.map(arrivedFile);
  const note =
    waits === undefined ? (
      isUploading ? (
        "Uploading…"
      ) : (
        "Sending…"
      )
    ) : (
      <>
        {waits}{" "}
        <button type="button" className="link" onClick={() => takeBack(key)}>
          Edit
        </button>
      </>
    );
  return (
    <Said text={text} files={files} agent={agent} note={note} isLeaving>
      <Files agent={agent} files={files} />
    </Said>
  );
}

function MarkedWords({
  agent,
  pieces,
}: {
  agent: string | undefined;
  pieces: ReadonlyArray<string | TimelineFile>;
}) {
  const urlOf = useFileUrl(agent);
  return pieces.map((piece, index) => {
    if (typeof piece === "string") {
      return piece;
    }
    return piece.contentType.startsWith("image/") ? (
      <Chip.Root
        key={index}
        className="file-chip"
        variant="soft"
        render={<button type="button" aria-haspopup="dialog" onClick={open} />}
        aria-label={`View ${piece.name}`}
      >
        <span className="chip-picture">
          <VisibleImage draggable={false} key={piece.id} src={urlOf(piece)} alt={piece.name} />
        </span>
        <Chip.Label>Photo</Chip.Label>
      </Chip.Root>
    ) : (
      <Chip.Root
        key={index}
        className="file-chip"
        variant="soft"
        {...(agent !== undefined && {
          render: <FileLink agent={agent} file={piece.id} name={piece.name} />,
        })}
      >
        <Chip.Icon>
          <DraftIcon />
        </Chip.Icon>
        <Chip.Label>{piece.name}</Chip.Label>
      </Chip.Root>
    );
  });
}

function Brought({ agent, row }: { agent: string; row: Extract<Row, { kind: "message" }> }) {
  const pictures = Array.from({ length: row.images }, (_, index) =>
    shotOf(agent, { entry: row.entry, index }),
  );
  return (
    <>
      <Pictures shots={pictures} />
      <Files agent={agent} files={row.files} />
    </>
  );
}

function useFileUrl(agent: string | undefined): (file: TimelineFile) => string {
  const shared = useSharedAgent(agent);
  return (file) => attachmentUrl(file, shared);
}

export const SharedAgentContext = createContext<boolean | undefined>(undefined);

function useSharedAgent(agent: string | undefined): string | undefined {
  const provided = useContext(SharedAgentContext);
  const agents = useContext(AgentsContext);
  if (provided !== undefined) {
    return provided ? agent : undefined;
  }
  const isShared = agent !== undefined && agentsById(agents).get(agent)?.access !== undefined;
  return isShared ? agent : undefined;
}

function FileNote({ file, named = false }: { file: TimelineFile; named?: boolean }) {
  return file.note === undefined ? null : (
    <span className="quiet file-note">
      {named ? `${file.name}: ` : ""}
      {file.note}
    </span>
  );
}

function Files({ agent, files }: { agent: string; files: ReadonlyArray<TimelineFile> }) {
  const urlOf = useFileUrl(agent);
  const pictures = files.filter((file) => file.contentType.startsWith("image/"));
  const recordings = files.filter((file) => file.contentType.startsWith("video/"));
  const others = files.filter((file) => !pictures.includes(file) && !recordings.includes(file));
  return (
    <>
      <Pictures
        shots={pictures.map((file) => ({ src: urlOf(file), alt: file.name, size: sizeIn(file) }))}
      />
      {pictures.map((file) => (
        <FileNote key={file.id} file={file} named={pictures.length > 1} />
      ))}
      {recordings.map((file) => (
        <Fragment key={file.id}>
          <Recording src={urlOf(file)} label={file.name} size={sizeIn(file)} />
          <FileNote file={file} />
        </Fragment>
      ))}
      {others.map((file) => (
        <Fragment key={file.id}>
          <FileCard.Root>
            <FileCard.Icon>
              <DraftIcon />
            </FileCard.Icon>
            <FileCard.Title render={<FileLink agent={agent} file={file.id} name={file.name} />}>
              {file.name}
            </FileCard.Title>
            <FileCard.Description>{sizeText(file.size)}</FileCard.Description>
          </FileCard.Root>
          <FileNote file={file} />
        </Fragment>
      ))}
    </>
  );
}

function AnswerRow({
  row,
  agent,
  target,
  landings,
  onQuote,
  part,
}: {
  part: AnswerPart | undefined;
  row: Extract<Row, { kind: "answer" }>;
  agent: string;
  target: string | undefined;
  landings: ReadonlyArray<AgentLanding>;
  onQuote: ((text: string) => void) | undefined;
}) {
  const [wasWriting, setWasWriting] = useState(row.writing);
  if (row.writing && !wasWriting) {
    setWasWriting(true);
  }
  const arrived = row.at !== undefined && wasWriting;
  const [showsActs, setShowsActs] = useState(false);
  const { lead, rest } = useMemo(
    () => (part === undefined ? { lead: row.text, rest: "" } : leadOf(row.text)),
    [part, row.text],
  );
  const isLead = part === "lead" && rest !== "";
  if (part === "rest" && rest === "") {
    return null;
  }
  return (
    <div
      className={part === "lead" ? "spoken lead" : "spoken"}
      id={part === "rest" ? undefined : `m${row.key}`}
      data-linked={row.key === target ? "" : undefined}
      data-acts={showsActs || row.key === target ? "" : undefined}
      onClick={({ currentTarget, nativeEvent }) => {
        const path = nativeEvent.composedPath();
        const own = [...currentTarget.querySelectorAll("a, button, summary")];
        if (!own.some((one) => path.includes(one))) {
          setShowsActs(!showsActs);
        }
      }}
    >
      {row.to !== undefined && part !== "rest" && (
        <p className="aside reply-to">
          <span>
            Reply to{" "}
            {row.to.map(({ agent: other, name }, index) => (
              <Fragment key={other}>
                {index > 0 && ", "}
                <AgentLink agent={other}>{name}</AgentLink>
              </Fragment>
            ))}
          </span>
        </p>
      )}
      <HandBackAnswer
        text={isLead ? lead : part === "rest" ? rest : row.text}
        writing={row.writing}
        landings={isLead ? NONE : landings}
        onQuote={onQuote}
      />
      {row.cut === true && !isLead && <p className="aside">Cut off before it was finished</p>}
      {row.at !== undefined && !isLead && (
        <div className="acts" data-arrived={arrived ? "" : undefined}>
          <CopyButton value={row.text} aria-label="Copy answer" hierarchy="tertiary" />
          <ReadAloud text={row.text} />
          {onQuote !== undefined && (
            <IconButton
              density="compact"
              hierarchy="tertiary"
              aria-label="Quote answer"
              onClick={() => onQuote(row.text)}
            >
              <ReplyIcon />
            </IconButton>
          )}
          <span className="on-press">
            <LinkButton agent={agent} id={row.key} />
            <Clock at={row.at} />
          </span>
        </div>
      )}
    </div>
  );
}

const Answer = memo(function Answer({ text, writing }: { text: string; writing: boolean }) {
  return (
    <div className="answer" data-text-context="prose">
      <FastMarkdown breaks text={text} writing={writing} mode="chat" />
    </div>
  );
});

const PROOF: Record<ProofKind, string> = {
  chose: "Chose for you",
  checked: "Checked",
  notChecked: "Not checked",
  leftOpen: "Left open",
};

const BACKING: ReadonlySet<ProofKind> = new Set(["checked", "notChecked"]);

export function HandBackAnswer({
  text,
  writing,
  landings,
  onQuote,
}: {
  text: string;
  writing: boolean;
  landings: ReadonlyArray<AgentLanding>;
  onQuote: ((text: string) => void) | undefined;
}) {
  const handed = useMemo(() => handBackOf(text), [text]);
  if (handed === undefined) {
    return <Answer text={text} writing={writing} />;
  }
  const { result, proof, rest } = handed;
  const part = ({ kind, text: said }: (typeof proof)[number]) => (
    <section key={kind} data-kind={kind}>
      <h4>
        {PROOF[kind]}
        {kind === "chose" && !writing && onQuote !== undefined && (
          <button type="button" className="plain" onClick={() => onQuote(said)}>
            Change
          </button>
        )}
      </h4>
      <Answer text={said} writing={writing && rest === undefined} />
    </section>
  );
  const backing = proof.filter(({ kind }) => BACKING.has(kind));
  return (
    <div className="hand-back">
      {result !== "" && <Answer text={result} writing={false} />}
      {proof.filter(({ kind }) => !BACKING.has(kind)).map(part)}
      <Tracks landings={landings} />
      <div className="behind-lines">
        {backing.length > 0 && (
          <Fold title={backing.map(({ kind }) => PROOF[kind]).join(" · ")}>
            {backing.map(part)}
          </Fold>
        )}
        {rest !== undefined && (
          <Fold title={rest.names.length === 0 ? "More" : rest.names.join(" · ")}>
            <Answer text={rest.text} writing={writing} />
          </Fold>
        )}
      </div>
    </div>
  );
}
