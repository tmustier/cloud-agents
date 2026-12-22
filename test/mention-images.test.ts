import { expect, it } from "vitest";
import { withFittingImages } from "../src/pi-session/mention-images";

const LIMITS = { maxWidth: 2000, maxHeight: 2000, maxBytes: 1000 };

function png(width: number, height: number, size = 64) {
  const bytes = Buffer.alloc(size);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/png" };
}

function mentioned(image: ReturnType<typeof png>) {
  const open = { type: "text" as const, text: "<mention>" };
  return [{ mention: "a.png", content: [open, image] }];
}

it("keeps an attached image the model can take", async () => {
  const mentions = mentioned(png(1200, 800));
  expect(await withFittingImages(mentions, LIMITS)).toEqual(mentions);
});

it("replaces an attached image the model can't take with a note", async () => {
  for (const [image, why] of [
    [png(4032, 3024), "4032x3024, larger than 2000x2000"],
    [png(100, 100, 5000), "too large to send"],
  ] as const) {
    const [read] = await withFittingImages(mentioned(image), LIMITS);
    expect(read?.content).toEqual([
      { type: "text", text: "<mention>" },
      { type: "text", text: expect.stringContaining(why) },
    ]);
  }
});
