import { useSyncExternalStore } from "react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { api, fileUrl } from "./api.ts";
import { fileChipsOf, isFileSending, placeFile } from "./draft.ts";
import type { FileChip, Message } from "./draft.ts";
import { isLost, nextChance, NO_CONNECTION, waitTimes } from "./connection.ts";
import type { HearWaits } from "./connection.ts";
import { checkOwner, onDeparture, session } from "./owner.ts";
import { dropFile, fileAt, keepFile } from "./outbox-store.ts";
import { keepUpload } from "./media.ts";

// Models refuse larger pictures (`src/message-images.ts`), and a phone's camera takes them.
const MAX_SIDE = 2000;
const MAX_BYTES = 3_700_000;
const SENT_AS_IS = new Set(["image/png", "image/jpeg", "image/webp"]);

type Upload = { url: string | undefined } & (
  | { state: "going"; share: number | undefined; waits?: string }
  | { state: "failed"; problem: Problem }
);
type Uploads = ReadonlyMap<string, Upload>;

export type UploadPhase =
  | {
      readonly state: "going";
      readonly id: string;
      readonly source: File;
      readonly draft: string;
      readonly to: string | undefined;
      readonly url: string | undefined;
      readonly share: number | undefined;
      /** Why it is not on its way. */
      readonly waits?: string;
      readonly way: AbortController;
      readonly done: Promise<TimelineFile>;
    }
  | {
      readonly state: "failed";
      readonly id: string;
      readonly source: File;
      readonly draft: string;
      readonly to: string | undefined;
      readonly url: string | undefined;
      readonly problem: Problem;
    }
  | {
      readonly state: "removed";
      readonly id: string;
      readonly source: File;
      readonly draft: string;
      readonly to: string | undefined;
      readonly problem: Problem;
    }
  | {
      readonly state: "uploaded";
      readonly id: string;
      readonly file: TimelineFile;
    };

// React keeps earlier useSyncExternalStore snapshots, so `uploads` exposes only `going` and `failed` summaries.
const records = new Map<string, UploadPhase>();
let uploads: Uploads = new Map();
const changes = new EventTarget();

function publish(): void {
  const next = new Map<string, Upload>();
  for (const [id, record] of records) {
    if (record.state === "going") {
      next.set(id, {
        state: "going",
        url: record.url,
        share: record.share,
        ...(record.waits !== undefined && { waits: record.waits }),
      });
    } else if (record.state === "failed") {
      next.set(id, { state: "failed", url: record.url, problem: record.problem });
    }
  }
  uploads = next;
  changes.dispatchEvent(new Event("change"));
}

const listen = (notify: () => void) => {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
};

/** The uploads still running or waiting to be tried again, including those in other chats. */
export const useUploads = (): Uploads => useSyncExternalStore(listen, () => uploads);

/** The full lifecycle record for an upload by its stable chip id. */
export const uploadPhaseOf = (id: string): UploadPhase | undefined => records.get(id);

const preview = (source: File) =>
  source.type.startsWith("image/") ? URL.createObjectURL(source) : undefined;

function releaseUrl(url: string | undefined): void {
  if (url !== undefined) {
    URL.revokeObjectURL(url);
  }
}

onDeparture(() => {
  const previous = [...records.values()];
  records.clear();
  publish();
  for (const one of previous) {
    if (one.state === "going" || one.state === "failed") {
      releaseUrl(one.url);
    }
    if (one.state === "going") {
      one.way.abort();
    }
  }
});

/** Where to read a file while it is being sent, then where the Worker has it. */
export const attachmentUrl = (file: TimelineFile, to?: string): string =>
  uploads.get(file.id)?.url ?? fileUrl(file.id, to);

/** The file for a chip, including the copy the editor kept before the upload finished. */
export function uploadedFile(chip: FileChip, _from: Uploads = uploads): TimelineFile | undefined {
  if (chip.file !== undefined) {
    return chip.file;
  }
  const record = records.get(chip.id);
  return record?.state === "uploaded" ? record.file : undefined;
}

/** A provisional file for a message sent before the upload finished. */
export function shownFile(chip: FileChip): TimelineFile {
  const arrived = uploadedFile(chip);
  if (arrived !== undefined) {
    return arrived;
  }
  const record = records.get(chip.id);
  const size = record !== undefined && record.state !== "uploaded" ? record.source.size : 0;
  return {
    id: chip.id,
    name: chip.label,
    contentType: chip.type ?? "",
    size,
  };
}

/** The Worker's file for one that was still uploading when the message was sent. */
export const arrivedFile = (file: TimelineFile): TimelineFile => {
  const record = records.get(file.id);
  return record?.state === "uploaded" ? record.file : file;
};

/** Sends `source` to the server for `chip` in the box for `draft`. */
export async function startUpload(
  chip: FileChip,
  source: File,
  { draft, to }: { draft: string; to: string | undefined },
): Promise<TimelineFile> {
  checkOwner();
  const { id } = chip;
  const way = new AbortController();
  const previous = records.get(id);
  const url =
    previous !== undefined && (previous.state === "going" || previous.state === "failed")
      ? previous.url
      : preview(source);
  const isLatest = () => {
    const current = records.get(id);
    return current?.state === "going" && current.way === way;
  };
  const progress = (share: number | undefined, waits?: string) => {
    const now = records.get(id);
    if (now?.state === "going" && now.way === way && (now.share !== share || now.waits !== waits)) {
      const { waits: _, ...rest } = now;
      records.set(id, { ...rest, share, ...(waits !== undefined && { waits }) });
      publish();
    }
  };
  const owner = session?.owner;
  const post = async (fitted: File): Promise<TimelineFile> => {
    for (const wait of waitTimes()) {
      try {
        return await api.upload(
          fitted,
          way.signal,
          (sent) => progress(Math.round(sent * 100) / 100),
          to,
        );
      } catch (error) {
        if (way.signal.aborted || !isLost(error)) {
          throw error;
        }
      }
      progress(undefined, NO_CONNECTION);
      await nextChance(wait, way.signal);
      way.signal.throwIfAborted();
    }
    throw new Error("The upload ended.");
  };
  const send = async (): Promise<TimelineFile> => {
    try {
      way.signal.throwIfAborted();
      if (owner !== undefined) {
        void keepFile(id, { file: source, draft, to, owner, at: Date.now() });
      }
      const fitted = await fitting(source, way.signal);
      way.signal.throwIfAborted();
      const file = await post(fitted);
      way.signal.throwIfAborted();
      if (!isLatest()) {
        throw new DOMException("The upload was stopped.", "AbortError");
      }
      checkOwner();
      placeFile(draft, id, file);
      if (url !== undefined) {
        if (source !== fitted) {
          URL.revokeObjectURL(url);
        }
        keepUpload(
          fileUrl(file.id, to),
          source === fitted ? url : URL.createObjectURL(fitted),
          fitted.size,
          file,
          fitted,
        );
      }
      records.set(id, { state: "uploaded", id, file });
      publish();
      void dropFile(id);
      return file;
    } catch (error) {
      if (isLatest()) {
        const { text, signedOut } = problemOf(error);
        const problem = {
          text: text.includes(source.name) ? text : `${source.name}: ${text}`,
          signedOut,
        };
        records.set(id, { state: "failed", id, source, draft, to, url, problem });
        publish();
      }
      throw error;
    }
  };
  const done = Promise.resolve().then(send);
  done.catch(() => {});
  records.set(id, { state: "going", id, source, draft, to, url, share: undefined, way, done });
  publish();
  return done;
}

export function retryUpload(chip: FileChip): void {
  const one = records.get(chip.id);
  if (one?.state === "failed") {
    void startUpload(chip, one.source, { draft: one.draft, to: one.to }).catch(() => {});
  }
}

/** Stops a removed chip unless a sent message still needs it. Undo keeps the source for Retry. */
export function stopUpload(chip: FileChip): void {
  const one = records.get(chip.id);
  if (
    one === undefined ||
    (one.state !== "going" && one.state !== "failed") ||
    isFileSending(one.draft, chip.id)
  ) {
    return;
  }
  const { source, draft, to, url } = one;
  const way = one.state === "going" ? one.way : undefined;
  const problem =
    one.state === "failed"
      ? one.problem
      : { text: `${source.name}: The upload was stopped.`, signedOut: false };
  records.set(chip.id, { state: "removed", id: chip.id, source, draft, to, problem });
  publish();
  void dropFile(chip.id);
  releaseUrl(url);
  way?.abort();
}

/** Restores a removed file when its chip comes back, so Retry works across changes of chat too. */
export function restoreUploads(message: Message): void {
  let changed = false;
  for (const chip of message) {
    if (typeof chip === "string" || chip.kind !== "file") {
      continue;
    }
    const one = records.get(chip.id);
    if (one?.state === "removed") {
      records.set(chip.id, {
        state: "failed",
        id: chip.id,
        source: one.source,
        draft: one.draft,
        to: one.to,
        url: preview(one.source),
        problem: one.problem,
      });
      changed = true;
    }
  }
  if (changed) {
    publish();
  }
}

const isUnknown = (chip: FileChip) => chip.file === undefined && !records.has(chip.id);

/** The chips of `message` whose files this page knows nothing of, as when it was closed before they were uploaded. */
export const unknownFiles = (message: Message): Array<string> =>
  fileChipsOf(message)
    .filter(isUnknown)
    .map(({ id }) => id);

/** Goes on with the files of `message` that the device still has from an earlier page. */
export async function resumeUploads(message: Message, draft: string): Promise<void> {
  const owner = session?.owner;
  if (owner === undefined) {
    return;
  }
  await Promise.all(
    fileChipsOf(message)
      .filter(isUnknown)
      .map(async (chip) => {
        const stored = await fileAt(chip.id, owner);
        if (stored !== undefined && isUnknown(chip) && session?.owner === owner) {
          startUpload(chip, stored.file, { draft, to: stored.to }).catch(() => {});
        }
      }),
  );
}

/** `message` with the files that have arrived, including chips restored while the upload was running. */
export function withArrived(message: Message, from: Uploads = uploads): Message {
  const arrivedFor = (part: Message[number]) => {
    if (typeof part === "string" || part.kind !== "file" || part.file !== undefined) {
      return undefined;
    }
    const file = uploadedFile(part, from);
    return file === undefined ? undefined : { ...part, label: file.name, file };
  };
  return message.some((part) => arrivedFor(part) !== undefined)
    ? message.map((part) => arrivedFor(part) ?? part)
    : message;
}

/** The ids of the files in `message`, once the server has them all. `waits` hears while one can't get there. */
export async function arrivedIds(message: Message, waits?: HearWaits): Promise<Array<string>> {
  let why: string | undefined;
  const tell = () => {
    const [now] = fileChipsOf(message)
      .flatMap(({ id }) => uploads.get(id) ?? [])
      .flatMap((one) => (one.state === "going" && one.waits !== undefined ? [one.waits] : []));
    if (now !== why) {
      why = now;
      waits?.(now);
    }
  };
  tell();
  const stop = listen(tell);
  try {
    return await arrivals(message);
  } finally {
    stop();
  }
}

function arrivals(message: Message): Promise<Array<string>> {
  return Promise.all(
    fileChipsOf(message).map(async (chip) => {
      const file = uploadedFile(chip);
      if (file !== undefined) {
        return file.id;
      }
      const record = records.get(chip.id);
      if (record?.state === "going") {
        return (await record.done).id;
      }
      throw new Error(
        record?.state === "failed"
          ? record.problem.text
          : `${chip.label} didn’t upload. Remove it, or add it again.`,
      );
    }),
  );
}

async function fitting(file: File, signal: AbortSignal): Promise<File> {
  if (
    !file.type.startsWith("image/") ||
    file.type === "image/gif" ||
    file.type === "image/svg+xml"
  ) {
    return file;
  }
  // A picture this browser can't open goes as a plain file, for the agent's own tools.
  const picture = await createImageBitmap(file).catch(() => undefined);
  if (picture === undefined || signal.aborted) {
    picture?.close();
    return file;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
  if (scale === 1 && file.size <= MAX_BYTES && SENT_AS_IS.has(file.type)) {
    picture.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  try {
    const context = canvas.getContext("2d");
    if (context === null) {
      return file;
    }
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  } finally {
    picture.close();
  }
  const jpeg = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/jpeg", 0.85);
  });
  return jpeg === null
    ? file
    : new File([jpeg], file.name.replace(/\.\w+$|$/, ".jpg"), { type: "image/jpeg" });
}
