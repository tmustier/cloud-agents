import type { TimelineFile } from "../src/timeline.ts";
import { api } from "./api.ts";

// Models refuse larger pictures (`src/message-images.ts`), and a phone's camera takes them.
const MAX_SIDE = 2000;
const MAX_BYTES = 3_700_000;
const SENT_AS_IS = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Sends `file` to the server, a picture first made one a model takes; `to` is another member's agent it is for. */
export async function upload(file: File, signal: AbortSignal, to?: string): Promise<TimelineFile> {
  return api.upload(await fitting(file), signal, to);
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
