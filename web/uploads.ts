import { useSyncExternalStore } from "react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { api } from "./api.ts";
import { fileChipsOf, placeFile } from "./draft.ts";
import type { Message } from "./draft.ts";

// Models refuse larger pictures (`src/message-images.ts`), and a phone's camera takes them.
const MAX_SIDE = 2000;
const MAX_BYTES = 3_700_000;
const SENT_AS_IS = new Set(["image/png", "image/jpeg", "image/webp"]);

/** How far a file has come. `share` is how much of it has left, 0 to 1; undefined until that is known. */
export type Upload =
  | { readonly state: "going"; readonly share: number | undefined }
  | { readonly state: "failed"; readonly problem: Problem }
  | { readonly state: "done"; readonly file: TimelineFile };

type Uploads = ReadonlyMap<string, Upload>;

type Picked = {
  readonly source: File;
  /** The message box it was picked in. */
  readonly draft: string;
  /** Another member's agent it is for. */
  readonly to: string | undefined;
  readonly way: AbortController;
  readonly done: Promise<TimelineFile>;
};

let uploads: Uploads = new Map();
const picked = new Map<string, Picked>();
/** Pictures picked here, by their chip and by the file the server made of them. */
const urls = new Map<string, string>();
const changes = new EventTarget();

function tell(id: string, upload: Upload): void {
  uploads = new Map(uploads).set(id, upload);
  changes.dispatchEvent(new Event("change"));
}

const listen = (notify: () => void) => {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
};

/** Every file picked since the page opened, by the id of its chip. They go on when the chat they are for is left. */
export const useUploads = (): Uploads => useSyncExternalStore(listen, () => uploads);

/** Where this device has the picture that a chip or a file's id names. */
export const localUrl = (id: string): string | undefined => urls.get(id);

/** How large the file of the chip `id` is, before the server has said. */
export const sizeOf = (id: string): number => picked.get(id)?.source.size ?? 0;

/** Sends `source` to the server for the chip `id` in the box for `draft`. */
export function startUpload(
  id: string,
  source: File,
  { draft, to }: { draft: string; to: string | undefined },
): Promise<TimelineFile> {
  const way = new AbortController();
  const isLatest = () => picked.get(id)?.way === way;
  if (source.type.startsWith("image/") && !urls.has(id)) {
    urls.set(id, URL.createObjectURL(source));
  }
  const send = async (): Promise<TimelineFile> => {
    try {
      const file = await api.upload(
        await fitting(source),
        way.signal,
        (sent) => {
          const share = Math.round(sent * 100) / 100;
          const now = uploads.get(id);
          if (isLatest() && now?.state === "going" && now.share !== share) {
            tell(id, { state: "going", share });
          }
        },
        to,
      );
      const url = urls.get(id);
      if (url !== undefined) {
        urls.set(file.id, url);
      }
      tell(id, { state: "done", file });
      placeFile(draft, id, file);
      return file;
    } catch (error) {
      if (isLatest()) {
        const { text, signedOut } = problemOf(error);
        const says = way.signal.aborted ? "The upload was stopped." : text;
        tell(id, {
          state: "failed",
          problem: {
            text: says.includes(source.name) ? says : `${source.name}: ${says}`,
            signedOut,
          },
        });
      }
      throw error;
    }
  };
  tell(id, { state: "going", share: undefined });
  const done = Promise.resolve().then(send);
  done.catch(() => {});
  picked.set(id, { source, draft, to, way, done });
  return done;
}

export function retryUpload(id: string): void {
  const one = picked.get(id);
  if (one !== undefined) {
    void startUpload(id, one.source, one).catch(() => {});
  }
}

/** Stops it if it still goes. Its chip can come back with an undo, and then be tried again. */
export function stopUpload(id: string): void {
  if (uploads.get(id)?.state === "going") {
    picked.get(id)?.way.abort();
  }
}

/** `message` with the files that have arrived. */
export function withArrived(message: Message, from: Uploads = uploads): Message {
  const arrivedFor = (part: Message[number]) => {
    if (typeof part === "string" || part.kind !== "file" || part.file !== undefined) {
      return undefined;
    }
    const upload = from.get(part.id);
    return upload?.state === "done"
      ? { ...part, label: upload.file.name, file: upload.file }
      : undefined;
  };
  return message.some((part) => arrivedFor(part) !== undefined)
    ? message.map((part) => arrivedFor(part) ?? part)
    : message;
}

/** The ids of the files in `message`, once the server has them all. */
export async function arrivedIds(message: Message): Promise<Array<string>> {
  const files = await Promise.all(
    fileChipsOf(message).map(async ({ id, label, file }) => {
      const one = file ?? (await picked.get(id)?.done);
      if (one === undefined) {
        throw new Error(`${label} didn’t upload. Remove it, or add it again.`);
      }
      return one;
    }),
  );
  return files.map(({ id }) => id);
}

async function fitting(file: File): Promise<File> {
  if (
    !file.type.startsWith("image/") ||
    file.type === "image/gif" ||
    file.type === "image/svg+xml"
  ) {
    return file;
  }
  // A picture this browser can't open goes as a plain file, for the agent's own tools.
  const picture = await createImageBitmap(file).catch(() => undefined);
  if (picture === undefined) {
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
