import { imageDimensions } from "pi-durable-image";

export type PictureSize = { width: number; height: number };

/** How large a picture or an MP4 recording is, in pixels, read from its header; undefined for anything else. */
export function pictureSize(bytes: Uint8Array, contentType: string): PictureSize | undefined {
  return contentType === "video/mp4"
    ? mp4Size(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    : contentType.startsWith("image/")
      ? imageDimensions(bytes, contentType)
      : undefined;
}

type Box = { type: string; from: number; to: number };

/** The boxes between two offsets, as ISO/IEC 14496-12 lays them out. */
function* boxesIn(view: DataView, from: number, to: number): Generator<Box> {
  let at = from;
  while (at + 8 <= to) {
    const short = view.getUint32(at);
    const isLong = short === 1 && at + 16 <= to;
    const length = short === 0 ? to - at : isLong ? Number(view.getBigUint64(at + 8)) : short;
    const head = isLong ? 16 : 8;
    if (length < head || at + length > to) {
      return;
    }
    const letters = [0, 1, 2, 3].map((index) => view.getUint8(at + 4 + index));
    yield { type: String.fromCharCode(...letters), from: at + head, to: at + length };
    at += length;
  }
}

function mp4Size(view: DataView): PictureSize | undefined {
  for (const movie of boxesIn(view, 0, view.byteLength)) {
    if (movie.type !== "moov") {
      continue;
    }
    for (const track of boxesIn(view, movie.from, movie.to)) {
      if (track.type !== "trak") {
        continue;
      }
      for (const { type, from, to } of boxesIn(view, track.from, track.to)) {
        // A track header ends with its matrix, nine numbers of four bytes, and its width and height in 16.16.
        if (type === "tkhd" && to - from >= 44 + 8) {
          const width = view.getUint16(to - 8);
          const height = view.getUint16(to - 4);
          const isOnItsSide = view.getInt32(to - 44) === 0 && view.getInt32(to - 40) !== 0;
          if (width > 0 && height > 0) {
            return isOnItsSide ? { width: height, height: width } : { width, height };
          }
        }
      }
    }
  }
  return undefined;
}
