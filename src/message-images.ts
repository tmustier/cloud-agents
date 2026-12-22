import type { ImageContent } from "@earendil-works/pi-ai";
import { imageDimensions } from "pi-durable-image";
import type { FileRef } from "./protocol";

const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// Anthropic refuses an image over 5 MB of base64, or over 2000 pixels a side in a request with many images.
const MAX_BYTES = 3_700_000;
const MAX_SIDE = 2000;

/** `file` as an image a model takes; undefined for any other file, which the agent can still read with its tools. */
export async function imageBlock(
  file: Pick<FileRef, "contentType" | "size">,
  read: () => Promise<ArrayBuffer | undefined>,
): Promise<ImageContent | undefined> {
  if (!TYPES.has(file.contentType) || file.size > MAX_BYTES) {
    return undefined;
  }
  const data = await read();
  if (data === undefined) {
    return undefined;
  }
  const bytes = new Uint8Array(data);
  const size = imageDimensions(bytes, file.contentType);
  return size === undefined || size.width > MAX_SIDE || size.height > MAX_SIDE
    ? undefined
    : { type: "image", mimeType: file.contentType, data: Buffer.from(bytes).toString("base64") };
}
