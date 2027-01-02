import { commandLine } from "pine-of-glass/dist/pi-traceline/command.js";
import { useMemo } from "react";
import type { ReactNode } from "react";
import { gist, isGoing, scriptTitle } from "../clients/pi-roam/shared/chat-model.ts";
import type { Call } from "../clients/pi-roam/shared/chat-model.ts";
import type { StepOutcome } from "../src/timeline.ts";
import { filesRead, linesRead, pathOf, placeIn } from "./trace.ts";

/** The tool that runs a script, which calls other tools. */
export const SCRIPT = "codemode";

/** What a tool does, while it does it and after. */
const TOOLS = new Map<string, readonly [string, string]>([
  ["read", ["Reading", "Read"]],
  ["edit", ["Editing", "Edited"]],
  ["write", ["Writing", "Wrote"]],
  ["ask_owner", ["Asking you", "Asked you"]],
  ["agent_start", ["Starting", "Started"]],
  ["agent_send", ["Messaging an agent", "Messaged an agent"]],
  ["agent_stop", ["Stopping an agent", "Stopped an agent"]],
  ["agents_list", ["Listing agents", "Listed agents"]],
  ["agent_transcript", ["Reading a transcript", "Read a transcript"]],
  ["sessions_sql", ["Searching transcripts", "Searched transcripts"]],
  ["send_file", ["Sending", "Sent"]],
  ["read_file_ref", ["Opening a file", "Opened a file"]],
  ["tool_search", ["Looking for tools", "Looked for tools"]],
  ["schedule", ["Updating schedules", "Updated schedules"]],
  ["github_watch", ["Updating GitHub watches", "Updated GitHub watches"]],
  ["feedback", ["Sending feedback", "Sent feedback"]],
  ["where_it_stands", ["Updating topics", "Updated topics"]],
  ["alert_owner", ["Sending an alert", "Sent an alert"]],
]);

/** Tools whose name says it all, so that what they were given can stay out of their line. */
const SAYS_ALL = new Set(["ask_owner", "agents_list", "where_it_stands", "schedule", "agent_stop"]);

const sentence = (name: string): string => capital(name.replaceAll(/[_-]+/g, " ").trim());

/** A tool of a connector is named after both, such as `gmail__search_threads`. */
function connectorTool(name: string): { connector: string; tool: string } | undefined {
  const [, connector, tool] = /^(?:mcp__)?(.+?)__(.+)$/.exec(name) ?? [];
  return connector === undefined || tool === undefined
    ? undefined
    : { connector: sentence(connector), tool: tool.replaceAll(/[_-]+/g, " ") };
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** What steps provably did. `leads` when a line begins with it, `linked` when a press on it opens what it names. */
export const Outcomes = ({
  outcomes,
  leads = false,
  linked = false,
}: {
  outcomes: ReadonlyArray<StepOutcome>;
  leads?: boolean;
  linked?: boolean;
}) =>
  outcomes.map(({ verb, data, tone }, index) => (
    <b key={index} className="outcome" data-tone={tone}>
      {index > 0 && "· "}
      {leads && index === 0 ? capital(verb) : verb}{" "}
      {data.map(({ text, href }, at) => (
        <span key={at}>
          {at > 0 && ", "}
          {href === undefined || !linked ? (
            text
          ) : (
            <a href={href} target="_blank" rel="noreferrer">
              {text}
            </a>
          )}
        </span>
      ))}
    </b>
  ));

function Command({ command }: { command: string }) {
  const { text, heads } = useMemo(() => commandLine(command), [command]);
  const pieces: Array<ReactNode> = [];
  let from = 0;
  for (const { start, end } of heads) {
    pieces.push(text.slice(from, start), <b key={start}>{text.slice(start, end)}</b>);
    from = end;
  }
  return (
    <span className="argument command">
      {pieces}
      {text.slice(from)}
    </span>
  );
}

const Place = ({ path, lines = "" }: { path: string; lines?: string }) => {
  const { folder, name } = placeIn(path);
  return (
    <span className="argument place">
      <span className="folder">{folder}</span>
      <b>{name}</b>
      {lines}
    </span>
  );
};

const Changed = ({ added, removed }: { added: number; removed: number }) => (
  <span className="changed">
    {added > 0 && <ins>+{added}</ins>} {removed > 0 && <del>−{removed}</del>}
  </span>
);

function special(call: Call): string | undefined {
  const { name, arguments: args } = call;
  if (name === "plan") {
    return args["steps"] === undefined ? "Completed a step" : "Made a plan";
  }
  if (name === "antigravity") {
    return args["title"] || "Antigravity";
  }
  if (name === "ui") {
    const kind = args["kind"] ?? "view";
    return args["data"] === undefined
      ? `${isGoing(call) ? "Reading" : "Read"} ${kind} UI guide`
      : `${isGoing(call) ? "Showing" : "Showed"} ${kind}`;
  }
  return undefined;
}

/** Several values, such as the recipients of an email, come as a JSON list. */
function unlisted(text: string): string {
  if (!text.startsWith("[")) {
    return text;
  }
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) && list.every((one) => typeof one === "string")
      ? list.join(", ")
      : text;
  } catch {
    return text;
  }
}

export function CallWords({ call, linked = false }: { call: Call; linked?: boolean }) {
  const { name, arguments: args, facts } = call;
  if (name === "bash") {
    const command = args["command"] ?? "";
    const { doing } = args;
    return (
      <>
        {facts?.outcomes !== undefined && (
          <Outcomes outcomes={facts.outcomes} leads linked={linked} />
        )}
        {doing !== undefined && doing !== "" && <b className="doing">{doing}</b>}
        {command !== "" && <Command command={command} />}
      </>
    );
  }
  if (name === SCRIPT) {
    const count = facts?.calls ?? call.calls?.length ?? 0;
    return (
      <>
        <b className="doing">
          {scriptTitle(args["code"] ?? "") ?? (isGoing(call) ? "Running a script" : "Ran a script")}
        </b>
        {count > 0 && <span className="quiet">{count === 1 ? "1 call" : `${count} calls`}</span>}
      </>
    );
  }
  const whole = special(call);
  if (whole !== undefined) {
    return <b className="doing">{whole}</b>;
  }
  const verb = TOOLS.get(name)?.[isGoing(call) ? 0 : 1];
  const path = pathOf(call);
  const from = connectorTool(name);
  const about = unlisted(
    name === "agent_start" || name === "send_file" ? args["name"] || gist(args) : gist(args),
  );
  return (
    <>
      <b>
        {verb ??
          (from === undefined ? (
            sentence(name)
          ) : (
            <>
              <span className="connector">{from.connector}</span> {from.tool}
            </>
          ))}
      </b>
      {path !== undefined && name !== "send_file" ? (
        <Place path={path} lines={name === "read" ? linesRead(call) : ""} />
      ) : (
        !SAYS_ALL.has(name) && about !== "" && <span className="argument command">{about}</span>
      )}
      {facts?.diff !== undefined && <Changed {...facts.diff} />}
    </>
  );
}

export function ReadsWords({ calls }: { calls: ReadonlyArray<Call> }) {
  const [first] = calls;
  const files = filesRead(calls);
  const [only] = files;
  if (first === undefined || only === undefined) {
    return null;
  }
  const path = pathOf(first) ?? "";
  return files.length === 1 ? (
    <>
      <b>Read</b> <Place path={path} lines={only.lines} />
    </>
  ) : (
    <>
      <b>Read</b>
      <span className="argument places">
        <span>{placeIn(path).folder}</span>
        {files.map(({ name, lines }, index) => (
          <span key={name}>
            <b>{name}</b>
            {lines}
            {index < files.length - 1 && ","}
          </span>
        ))}
      </span>
    </>
  );
}
