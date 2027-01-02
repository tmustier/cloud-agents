import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { ExpandedMention } from "@earendil-works/pi-roam/v1/harness";
import { fitImages } from "@earendil-works/pi-roam/v1/worker";
import { imageDimensions } from "pi-durable-image";

type Read<Mention> = { mention: Mention; content: ExpandedMention["content"] };
type Limits = Parameters<ImageProcessor["prepare"]>[2];

const CROP = "Read it from its path in parts, cropped with your tools.";

// Decoding an image to shrink it takes more memory than a Durable Object has.
const asItIs: ImageProcessor = {
  prepare: async (bytes, mimeType, { maxBytes, maxWidth, maxHeight }) => {
    const size = imageDimensions(bytes, mimeType);
    if (size === undefined) {
      return undefined;
    }
    const data = Buffer.from(bytes).toString("base64");
    if (size.width > maxWidth || size.height > maxHeight) {
      throw new Error(
        `it is ${size.width}x${size.height}, larger than ${maxWidth}x${maxHeight}. ${CROP}`,
      );
    }
    if (data.length > maxBytes) {
      throw new Error(`it is too large to send. ${CROP}`);
    }
    return { data, mimeType };
  },
};

// Providers reject every later request of a conversation that holds an image the model can't take.
export async function withFittingImages<Mention>(
  mentions: ReadonlyArray<Read<Mention>>,
  limits: Limits,
): Promise<Array<Read<Mention>>> {
  const result: Array<Read<Mention>> = [];
  for (const { mention, content } of mentions) {
    const blocks: ExpandedMention["content"] = [];
    for (const block of content) {
      const fitted = await fitImages([block], limits, asItIs);
      if (fitted.kind === "unchanged") {
        blocks.push(block);
      } else {
        blocks.push(...fitted.content, { type: "text", text: fitted.notes.join(" ") });
      }
    }
    result.push({ mention, content: blocks });
  }
  return result;
}
