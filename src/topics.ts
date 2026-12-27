import { isJsonObject } from "./parse.ts";

/** Whose move a topic is: its owner's, nobody's yet, put off by its owner, or over. */
export type TopicState = "yours" | "open" | "later" | "done";

/** One of the things a conversation is about, and where it stands. */
export type Topic = { title: string; state: TopicState; note?: string };

export type Topics = { list: Array<Topic>; at: number };

const STATES: ReadonlyArray<TopicState> = ["yours", "open", "later", "done"];

// agent-default (not a user rule): 2026-12-27 — sizes that a person takes in at a glance on a phone.
const MOST = { topics: 20, title: 60, note: 160 };

const isState = (value: unknown): value is TopicState => STATES.some((state) => state === value);

function readTopic(value: unknown): Topic | Error {
  const { title, state, note } = isJsonObject(value) ? value : {};
  if (typeof title !== "string" || title.trim() === "" || title.trim().length > MOST.title) {
    return new Error(`A title is missing or longer than ${MOST.title} characters`);
  }
  if (!isState(state)) {
    return new Error(`The state of "${title}" is none of ${STATES.join(", ")}`);
  }
  const said = typeof note === "string" ? note.trim() : "";
  return said.length > MOST.note
    ? new Error(`The note on "${title}" is longer than ${MOST.note} characters`)
    : { title: title.trim(), state, ...(said !== "" && { note: said }) };
}

/** Reads the arguments of `where_it_stands`: all topics from now on. Undefined when it only asks for them. */
export function readTopics(args: unknown): Array<Topic> | Error | undefined {
  const given = isJsonObject(args) ? args["topics"] : undefined;
  if (given === undefined) {
    return undefined;
  }
  if (!Array.isArray(given) || given.length > MOST.topics) {
    return new Error(`topics is a list of at most ${MOST.topics}`);
  }
  const topics: Array<Topic> = [];
  for (const value of given) {
    const topic = readTopic(value);
    if (topic instanceof Error) {
      return topic;
    }
    if (topics.some(({ title }) => title === topic.title)) {
      return new Error(`"${topic.title}" is there twice`);
    }
    topics.push(topic);
  }
  return topics;
}

export function topicsText(topics: ReadonlyArray<Topic>): string {
  return topics.length === 0
    ? "Your owner sees no topics."
    : `Your owner sees:\n${topics
        .map(
          ({ title, state, note }) =>
            `- ${state}: ${title}${note === undefined ? "" : ` (${note})`}`,
        )
        .join("\n")}`;
}
