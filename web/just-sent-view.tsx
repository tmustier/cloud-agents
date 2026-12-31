import { useState } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import type { SentPart, SentPartAnswer } from "../src/say.ts";
import { go, useAction } from "./hooks.ts";
import { ChevronIcon, CloseIcon, NewIcon } from "./icons.tsx";
import { closeAnswer, sendPartElsewhere } from "./just-sent.ts";
import type { Saying } from "./just-sent.ts";
import { Notice } from "./notice.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";
import type { PickRow } from "./picker.tsx";
import { isStarting } from "./starting.ts";

type Refresh = () => Promise<void>;

/** What they asked about their threads, answered. */
export function Answers({
  saying,
  agents,
  refresh,
}: {
  saying: Saying;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  return saying.parts.map((part, at) =>
    part.state !== "answered" ? null : (
      <Answer
        key={`${saying.key} ${part.words}`}
        saying={saying}
        at={at}
        question={part.words}
        answer={part.answer}
        agents={agents}
        refresh={refresh}
      />
    ),
  );
}

function Answer({
  saying,
  at,
  question,
  answer,
  agents,
  refresh,
}: {
  saying: Saying;
  at: number;
  question: string;
  answer: SentPartAnswer;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const action = useAction();
  return (
    <section className="answer-card" aria-label="Answer">
      <p className="quiet">{question}</p>
      <button type="button" className="icon" aria-label="Close" onClick={() => closeAnswer(at)}>
        <CloseIcon />
      </button>
      <p aria-live="polite">{answer.text}</p>
      <ul>
        {answer.about.flatMap((id) => {
          const agent = agents.find((one) => one.id === id);
          return agent === undefined ? (
            []
          ) : (
            <li key={id}>
              <button type="button" onClick={() => go(`/a/${id}`)}>
                <span className="name">{agent.name}</span>
                <span className="line">{moveLine(moveOf(agent)) ?? agent.activity}</span>
                <ChevronIcon />
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            className="quiet"
            disabled={action.pending}
            onClick={() =>
              void action.run(async () => {
                await sendPartElsewhere(saying, at, undefined, "new");
                void refresh();
              })
            }
          >
            Start a thread with this
          </button>
        </li>
      </ul>
      <Notice problem={action.problem} />
    </section>
  );
}

/** Sends what went to the wrong thread elsewhere, or takes it back. */
export function ChangeSent({
  saying,
  agents,
  refresh,
}: {
  saying: Saying;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const sent = saying.parts.flatMap((part, at) =>
    part.state === "created" || part.state === "existing" ? [{ part, at }] : [],
  );
  return sent.length === 0 ? null : (
    <Picker
      label="Change where it went"
      title="Where should it go?"
      className="sweep"
      opener="Change"
    >
      <Change saying={saying} sent={sent} agents={agents} refresh={refresh} />
    </Picker>
  );
}

type Placed = { part: Extract<SentPart, { state: "created" | "existing" }>; at: number };
type GoalRow = PickRow & { to: string };

const NEW: GoalRow = { key: "new", label: "A new thread", icon: <NewIcon />, to: "new" };
const NONE: GoalRow = { key: "none", label: "Take it back", icon: <CloseIcon />, to: "none" };

function Change({
  saying,
  sent,
  agents,
  refresh,
}: {
  saying: Saying;
  sent: ReadonlyArray<Placed>;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const [picked, setPicked] = useState<Placed | undefined>(sent.length === 1 ? sent[0] : undefined);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<GoalRow>();
  const action = useAction();
  const close = useClosePicker();
  if (picked === undefined) {
    return (
      <ul className="said-parts">
        {sent.map((one) => (
          <li key={one.at}>
            <button type="button" onClick={() => setPicked(one)}>
              <span>{one.part.words}</span>
              <span className="quiet">
                {one.part.state === "created" ? "New thread" : one.part.agent.name}
              </span>
              <ChevronIcon />
            </button>
          </li>
        ))}
      </ul>
    );
  }
  const { part, at } = picked;
  const current = part.state === "created" ? NEW.key : part.agent.id;
  const moving = action.pending ? target : undefined;
  const threads = agents
    .filter(
      ({ id, archivedAt, parentId, access }) =>
        archivedAt === undefined &&
        parentId === undefined &&
        access === undefined &&
        !isStarting(id) &&
        !(part.state === "created" && id === part.agent.id),
    )
    .map(({ id, name, project }): GoalRow => ({
      key: id,
      label: name,
      ...(project !== undefined && { note: project.name }),
      to: id,
    }));
  return (
    <PickList
      search="Search threads"
      query={query}
      onQuery={setQuery}
      value={moving?.key ?? current}
      disabled={action.pending}
      groups={[
        { rows: [NEW, NONE].filter(({ label }) => matches(query, label)) },
        {
          label: "Threads",
          rows: threads.filter(({ label, note }) => matches(query, `${label} ${note ?? ""}`)),
        },
      ]}
      above={
        <>
          <p className="said-part" role="status">
            {moving === undefined
              ? part.words
              : moving.to === "none"
                ? "Taking it back…"
                : `Moving to ${moving.label}…`}
          </p>
          <Notice problem={action.problem} />
        </>
      }
      onPick={(row) => {
        if (action.pending) {
          return;
        }
        if (row.key === current) {
          close();
        } else {
          void action
            .run(async () => {
              setTarget(row);
              await sendPartElsewhere(saying, at, part.agent.id, row.to);
              void refresh();
            })
            .then((done) => done && close());
        }
      }}
      empty="No thread like that."
    />
  );
}
