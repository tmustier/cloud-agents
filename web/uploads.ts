import { useSyncExternalStore } from "react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { MOST_UPLOADED, tooLargeToSend } from "../src/upload-limit.ts";
import { api, fileUrl } from "./api.ts";
import { fileChipsOf, isFileSending, placeFile } from "./draft.ts";
import type { FileChip, Message } from "./draft.ts";
import { checkOwner } from "./owner.ts";
import { onForget } from "./kept.ts";
import { keepUpload } from "./media.ts";

// Models refuse larger pictures (`src/message-images.ts`), and a phone's camera takes them.
const MAX_SIDE = 2000;
const MAX_BYTES = 3_700_000;
const SENT_AS_IS = new Set(["image/png", "image/jpeg", "image/webp"]);

type Picked = { source: File; draft: string; to: string | undefined };
type Work = { way: AbortController; done: Promise<TimelineFile> };
type Receipt = { file?: TimelineFile };
type Upload = { url: string | undefined; receipt: Receipt } & (
  | { state: "going"; share: number | undefined }
  | { state: "failed"; problem: Problem }
);
type Uploads = ReadonlyMap<string, Upload>;

// React keeps earlier useSyncExternalStore snapshots, so those have no source files or requests.
const picked = new Map<string, Picked & { work?: Work }>();
let uploads: Uploads = new Map();
let receipts = new WeakMap<FileChip | TimelineFile, Receipt>();
let removed = new WeakMap<FileChip, Picked & { problem: Problem }>();
const changes = new EventTarget();

function tell(id: string, one: Upload | undefined): void {
  const next = new Map(uploads);
  if (one === undefined) {
    picked.delete(id);
    next.delete(id);
  } else {
    next.set(id, one);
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

const preview = (source: File) =>
  source.type.startsWith("image/") ? URL.createObjectURL(source) : undefined;

function release({ url }: Upload): void {
  if (url !== undefined) {
    URL.revokeObjectURL(url);
  }
}

onForget(() => {
  const previous = uploads;
  const unfinished = [...picked.values()];
  picked.clear();
  uploads = new Map();
  receipts = new WeakMap();
  removed = new WeakMap();
  for (const one of previous.values()) {
    release(one);
  }
  for (const { work } of unfinished) {
    work?.way.abort();
  }
  changes.dispatchEvent(new Event("change"));
});

/** Where to read a file while it is being sent, then where the Worker has it. */
export const attachmentUrl = (file: TimelineFile, to?: string): string =>
  uploads.get(file.id)?.url ?? fileUrl(file.id, to);

/** The file for a chip, including the copy the editor kept before the upload finished. */
export function uploadedFile(chip: FileChip, from: Uploads = uploads): TimelineFile | undefined {
  if (chip.file !== undefined) {
    return chip.file;
  }
  const pending = from.get(chip.id);
  if (pending !== undefined) {
    receipts.set(chip, pending.receipt);
  }
  return receipts.get(chip)?.file;
}

/** A provisional file for a message sent before the upload finished. */
export function shownFile(chip: FileChip): TimelineFile {
  const arrived = uploadedFile(chip);
  if (arrived !== undefined) {
    return arrived;
  }
  const pending = uploads.get(chip.id);
  const file = {
    id: chip.id,
    name: chip.label,
    contentType: chip.type ?? "",
    size: picked.get(chip.id)?.source.size ?? 0,
  };
  if (pending !== undefined) {
    receipts.set(file, pending.receipt);
  }
  return file;
}

/** The Worker's file for one that was still uploading when the message was sent. */
export const arrivedFile = (file: TimelineFile): TimelineFile => receipts.get(file)?.file ?? file;

/** Sends `source` to the server for `chip` in the box for `draft`. */
export async function startUpload(
  chip: FileChip,
  source: File,
  { draft, to }: { draft: string; to: string | undefined },
): Promise<TimelineFile> {
  checkOwner();
  const { id } = chip;
  const way = new AbortController();
  const previous = uploads.get(id);
  const receipt = previous?.receipt ?? {};
  receipts.set(chip, receipt);
  const url = previous?.url ?? preview(source);
  const isLatest = () => picked.get(id)?.work?.way === way;
  const send = async (): Promise<TimelineFile> => {
    try {
      way.signal.throwIfAborted();
      const fitted = await fitting(source, way.signal);
      way.signal.throwIfAborted();
      if (fitted.size > MOST_UPLOADED) {
        throw new Error(`${tooLargeToSend(source.name)}, the most that can be sent.`);
      }
      const file = await api.upload(
        fitted,
        way.signal,
        (sent) => {
          const share = Math.round(sent * 100) / 100;
          const now = uploads.get(id);
          if (isLatest() && now?.state === "going" && now.share !== share) {
            tell(id, { ...now, share });
          }
        },
        to,
      );
      way.signal.throwIfAborted();
      if (!isLatest()) {
        throw new DOMException("The upload was stopped.", "AbortError");
      }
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
        );
      }
      receipt.file = file;
      tell(id, undefined);
      return file;
    } catch (error) {
      if (isLatest()) {
        const { text, signedOut } = problemOf(error);
        const problem = {
          text: text.includes(source.name) ? text : `${source.name}: ${text}`,
          signedOut,
        };
        picked.set(id, { source, draft, to });
        tell(id, { url, receipt, state: "failed", problem });
      }
      throw error;
    }
  };
  const done = Promise.resolve().then(send);
  done.catch(() => {});
  picked.set(id, { source, draft, to, work: { way, done } });
  tell(id, { url, receipt, state: "going", share: undefined });
  return done;
}

export function retryUpload(chip: FileChip): void {
  const one = picked.get(chip.id);
  if (one !== undefined && one.work === undefined) {
    void startUpload(chip, one.source, one).catch(() => {});
  }
}

/** Stops a removed chip unless a sent message still needs it. Undo keeps the source for Retry. */
export function stopUpload(chip: FileChip): void {
  const one = picked.get(chip.id);
  const upload = uploads.get(chip.id);
  if (one === undefined || upload === undefined || isFileSending(one.draft, chip.id)) {
    return;
  }
  const { source, draft, to } = one;
  const problem =
    upload.state === "failed"
      ? upload.problem
      : { text: `${source.name}: The upload was stopped.`, signedOut: false };
  removed.set(chip, { source, draft, to, problem });
  tell(chip.id, undefined);
  release(upload);
  one.work?.way.abort();
}

/** Restores a removed file when its chip comes back, so Retry works across changes of chat too. */
export function restoreUploads(message: Message): void {
  for (const chip of message) {
    if (typeof chip === "string" || chip.kind !== "file") {
      continue;
    }
    const one = removed.get(chip);
    if (one !== undefined && !uploads.has(chip.id)) {
      removed.delete(chip);
      picked.set(chip.id, one);
      tell(chip.id, {
        url: preview(one.source),
        receipt: {},
        state: "failed",
        problem: one.problem,
      });
    }
  }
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

/** The ids of the files in `message`, once the server has them all. */
export async function arrivedIds(message: Message): Promise<Array<string>> {
  return Promise.all(
    fileChipsOf(message).map(async (chip) => {
      const file = uploadedFile(chip);
      if (file !== undefined) {
        return file.id;
      }
      const work = picked.get(chip.id)?.work;
      if (work !== undefined) {
        return (await work.done).id;
      }
      const upload = uploads.get(chip.id);
      throw new Error(
        upload?.state === "failed"
          ? upload.problem.text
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
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas.getContext("2d")?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const jpeg = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/jpeg", 0.85);
  });
  return jpeg === null
    ? file
    : new File([jpeg], file.name.replace(/\.\w+$|$/, ".jpg"), { type: "image/jpeg" });
}
