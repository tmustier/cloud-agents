import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made, Shown, Turn } from "../clients/pi-roam/shared/chat-model.ts";
import { answeredIn } from "./answered.ts";
import type { Answered } from "./answered.ts";
import type { MapPlace } from "./map-view.ts";
import { withoutPictureMarks } from "./marked-words.ts";
import type { FileRecord } from "./protocol.ts";
import { withSpokenQuote } from "./spoken-quote.ts";
import { IDLE } from "./timeline.ts";
import type { TimelineEntry, TimelineFile, TimelinePart } from "./timeline.ts";
import { uiViewKind } from "./ui-views.ts";

/** A picture that is part of an entry itself and no file: its entry and its place among that entry's pictures. */
export type EntryPicture = { entry: number; index: number };

export type SharedPart =
  | {
      kind: "said";
      text: string;
      from?: string;
      answered: Array<Answered>;
      files: Array<TimelineFile>;
      pictures: Array<EntryPicture>;
    }
  | { kind: "answer"; text: string }
  | { kind: "worked"; ms: number }
  | { kind: "change"; what: string; before: TimelineFile; after: TimelineFile }
  | { kind: "file"; file: TimelineFile }
  | { kind: "picture"; picture: EntryPicture }
  | { kind: "map"; id: string };

export type SharedMap = { title: string; subtitle?: string; places: Array<MapPlace> };

export type KeptFile = Pick<FileRecord, "id" | "name" | "contentType" | "size" | "r2Key">;

/** What an address shows: a copy of what was said and shown in a chat up to `at`, and the only files it gives out. */
export type SharedChat = {
  owner: string;
  agent: string;
  title: string;
  at: number;
  parts: Array<SharedPart>;
  files: Record<string, KeptFile>;
  maps: Record<string, SharedMap>;
};

const SHOWS = new Set(["send_file", "ui", "show_map", "show_change"]);

/** An entry without what the agent thought, ran and read. A chat can hold megabytes of that, and none of it is shared. */
export function withoutWork(entry: TimelineEntry): TimelineEntry {
  const parts = entry.parts.flatMap((part): Array<TimelinePart> => {
    const isShown = "name" in part && SHOWS.has(part.name);
    if (part.type === "tool_call") {
      const { type, callId, name } = part;
      const note = isShown ? part.arguments["note"] : undefined;
      return [{ type, callId, name, arguments: note === undefined ? {} : { note } }];
    }
    if (part.type === "tool_result") {
      const { type, callId, name, isError, text } = part;
      return [{ type, callId, name, isError, text: isShown && !isError ? text : "" }];
    }
    return part.type === "thinking" ? [] : [part];
  });
  const { error, ...rest } = entry;
  return { ...rest, parts, ...(error !== undefined && { error: "" }) };
}

function madeParts(made: Made): Array<SharedPart> {
  return [
    ...made.changes.map(({ what, before, after }): SharedPart => ({
      kind: "change",
      what,
      before,
      after,
    })),
    ...made.files.flatMap((file): Array<SharedPart> => {
      const view = uiViewKind(file.contentType);
      return view === undefined
        ? [{ kind: "file", file }]
        : view === "map"
          ? [{ kind: "map", id: file.id }]
          : [];
    }),
  ];
}

function partsOf(row: Shown | Turn): Array<SharedPart> {
  switch (row.kind) {
    case "message": {
      if (row.agent !== undefined || row.from?.startsWith("Withdrawn · ") === true) {
        return [];
      }
      const { answered, rest } = answeredIn(row.text);
      return [
        {
          kind: "said",
          text: withSpokenQuote(row.images > 0 ? withoutPictureMarks(rest) : rest),
          ...(row.from !== undefined && { from: row.from }),
          answered,
          files: [...row.files],
          pictures: Array.from({ length: row.images }, (_, index) => ({ entry: row.entry, index })),
        },
      ];
    }
    case "answer":
      return row.to === undefined ? [{ kind: "answer", text: row.text }] : [];
    case "turn":
      return row.ms !== undefined && row.ms >= 1000 ? [{ kind: "worked", ms: row.ms }] : [];
    case "image":
      return [{ kind: "picture", picture: { entry: row.entry, index: row.index } }];
    case "made":
      return madeParts(row);
    default:
      return [];
  }
}

/** What people and the agent said to each other and what was shown, in the order of the chat. */
export function sharedParts(
  entries: ReadonlyArray<TimelineEntry>,
  names: ReadonlyMap<string, string>,
): Array<SharedPart> {
  const said = entries.filter(({ source }) => source !== "withdrawn");
  const parts = withTurns(rowsOf(said, IDLE, names), false).flatMap(partsOf);
  return parts.filter((part, index) => {
    const next = parts[index + 1];
    return part.kind !== "worked" || (next !== undefined && next.kind !== "said");
  });
}

export const filesOf = (parts: ReadonlyArray<SharedPart>): Array<string> => [
  ...new Set(
    parts.flatMap((part) => {
      switch (part.kind) {
        case "said":
          return part.files.map(({ id }) => id);
        case "change":
          return [part.before.id, part.after.id];
        case "file":
          return [part.file.id];
        case "map":
          return [part.id];
        default:
          return [];
      }
    }),
  ),
];

export const hasPicture = ({ parts }: SharedChat, { entry, index }: EntryPicture): boolean =>
  parts.some((part) =>
    (part.kind === "said" ? part.pictures : part.kind === "picture" ? [part.picture] : []).some(
      (one) => one.entry === entry && one.index === index,
    ),
  );

export type SharedCounts = { messages: number; files: number };

export const countsOf = (parts: ReadonlyArray<SharedPart>): SharedCounts => ({
  messages: parts.filter(({ kind }) => kind === "said" || kind === "answer").length,
  files:
    filesOf(parts).length +
    parts.reduce(
      (sum, part) =>
        sum + (part.kind === "said" ? part.pictures.length : part.kind === "picture" ? 1 : 0),
      0,
    ),
});
