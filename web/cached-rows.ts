import type { JsonObject } from "@earendil-works/pi-durable";
import type {
  AgentRow,
  AgentAsk,
  AskedField,
  AskedSecretUse,
  ShownFile,
} from "../clients/pi-roam/shared/agent-row.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import { isAskView } from "../src/ask-view.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";

type Check<T> = (value: unknown) => value is T;
const text = (value: unknown): value is string => typeof value === "string";
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const instant = (value: unknown): value is number =>
  number(value) && Number.isFinite(new Date(value).getTime());
const flag = (value: unknown): value is boolean => typeof value === "boolean";
const record = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf =
  <const T extends string>(...values: Array<T>): Check<T> =>
  (value): value is T =>
    values.some((one) => one === value);
const maybe =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || check(value);
const list =
  <T>(check: Check<T>): Check<Array<T>> =>
  (value): value is Array<T> =>
    Array.isArray(value) && value.every(check);

function fields<T>(shape: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (value): value is T => {
    if (!record(value)) {
      return false;
    }
    for (const key in shape) {
      if (!shape[key](value[key])) {
        return false;
      }
    }
    return true;
  };
}

const shown = fields<ShownFile>({
  id: text,
  name: text,
  contentType: text,
  size: number,
  width: maybe(number),
  height: maybe(number),
});
const use: Check<AskedSecretUse> = (value): value is AskedSecretUse =>
  record(value) &&
  (value["kind"] === "env" ||
    (value["kind"] === "proxy" &&
      list(text)(value["hosts"]) &&
      (text(value["header"]) || text(value["basicUser"]))) ||
    (value["kind"] === "typed" &&
      (value["form"] === "text" || (value["form"] === "card" && text(value["card"])))));
type FieldOf<Kind extends AskedField["kind"]> = Extract<AskedField, { kind: Kind }>;
const hidden = fields<FieldOf<"password" | "code">>({
  label: text,
  kind: oneOf("password", "code"),
});
const fieldOf: Record<AskedField["kind"], Check<AskedField>> = {
  password: hidden,
  code: hidden,
  text: fields<FieldOf<"text">>({ label: text, kind: oneOf("text"), value: maybe(text) }),
  select: fields<FieldOf<"select">>({
    label: text,
    kind: oneOf("select"),
    options: list(text),
    other: maybe(flag),
    value: maybe(text),
  }),
  multi_select: fields<FieldOf<"multi_select">>({
    label: text,
    kind: oneOf("multi_select"),
    options: list(text),
    other: maybe(flag),
    values: maybe(list(text)),
  }),
};
const askedField: Check<AskedField> = (value): value is AskedField =>
  Object.values(fieldOf).some((check) => check(value));
const question = fields<AgentAsk>({
  id: text,
  question: text,
  why: maybe(text),
  pick: maybe(text),
  multiple: maybe(flag),
  picks: maybe(list(text)),
  shows: maybe(shown),
  options: list(
    fields({
      label: text,
      about: maybe(text),
      against: maybe(text),
      effect: maybe(text),
      shows: maybe(shown),
    }),
  ),
  secret: maybe(fields({ name: text, use, link: maybe(text) })),
  connect: maybe(
    fields({
      connector: text,
      purpose: oneOf("agents", "send"),
      service: maybe(text),
      serviceId: maybe(text),
      client: maybe(text),
    }),
  ),
  fill: maybe(
    fields({
      site: text,
      fields: list(askedField),
    }),
  ),
});
const days = list(number);
const schedule = fields<ScheduleRow>({
  id: text,
  name: maybe(text),
  message: text,
  script: maybe(text),
  nextAt: instant,
  startedAt: maybe(instant),
  maxMinutes: maybe(number),
  isPaused: maybe(flag),
  isCommand: maybe(flag),
  doing: maybe(text),
  time: (value): value is ScheduleRow["time"] =>
    record(value) &&
    ("once" in value
      ? instant(value["once"])
      : "everyMinutes" in value
        ? number(value["everyMinutes"])
        : text(value["at"]) &&
          text(value["timeZone"]) &&
          (value["days"] === undefined || days(value["days"]))),
  last: maybe(fields({ at: instant, result: text, why: maybe(text) })),
  runs: maybe(fields({ all: number, woke: number })),
});
const isRow = fields<AgentRow>({
  id: text,
  owner: maybe(text),
  name: text,
  task: text,
  taskVersion: maybe(number),
  model: text,
  status: text,
  activity: maybe(text),
  parentId: maybe(text),
  requestId: maybe(text),
  startedIn: maybe(oneOf("page")),
  target: maybe(text),
  watches: maybe(list(text)),
  schedules: maybe(list(schedule)),
  portals: maybe(list(fields({ port: number, title: text }))),
  pendingApprovals: number,
  usageCost: number,
  createdAt: instant,
  updatedAt: instant,
  archivedAt: maybe(instant),
  repo: maybe(text),
  project: maybe(fields({ id: text, name: text })),
  unread: maybe(flag),
  askedAt: maybe(instant),
  saidThrough: maybe(number),
  needsYou: maybe(oneOf("approval", "question", "failure")),
  replies: maybe(list(text)),
  asks: maybe(list(question)),
  topics: maybe(
    fields({
      list: list(
        fields({ title: text, state: oneOf("yours", "open", "later", "done"), note: maybe(text) }),
      ),
      at: instant,
    }),
  ),
  plan: maybe(fields({ steps: list(text), done: number })),
  retry: maybe(fields({ at: instant, why: text })),
  pinned: maybe(flag),
  pinOrder: maybe(number),
  later: maybe(fields({ at: instant, until: maybe(instant), pin: maybe(flag) })),
  needsAt: maybe(instant),
  saidAt: maybe(instant),
  seenAt: maybe(instant),
  landings: maybe(
    list(
      fields({
        repo: text,
        branch: text,
        stage: oneOf("unpushed", "pushed", "open", "closed", "merged", "released"),
        pull: maybe(number),
        over: flag,
      }),
    ),
  ),
  sharing: maybe(oneOf("private", "view", "prompt")),
  access: maybe(oneOf("view", "prompt")),
});
const isApproval = fields<Approval>({
  key: text,
  agentId: text,
  taskId: text,
  tool: text,
  arguments: record,
  draft: maybe(record),
  view: maybe(isAskView),
  until: instant,
  prompts: maybe(list(fields({ author: text, entry: number }))),
});
function valid<T>(rows: ReadonlyArray<unknown>, check: Check<T>, keyOf: (row: T) => string) {
  const seen = new Set<string>();
  return rows.filter((row): row is T => {
    if (!check(row)) {
      return false;
    }
    const key = keyOf(row);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
export const cachedAgents = (rows: ReadonlyArray<unknown>) => valid(rows, isRow, (row) => row.id);
export const cachedApprovals = (rows: ReadonlyArray<unknown>) => valid(rows, isApproval, callOf);
