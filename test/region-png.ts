import { crc32, deflateSync } from "node:zlib";

function chunk(name: string, bytes: Buffer) {
  const data = Buffer.concat([Buffer.from(name), bytes]);
  const word = Buffer.alloc(4);
  word.writeUInt32BE(bytes.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data));
  return Buffer.concat([word, data, crc]);
}

/** A black RGB image with one red pixel, second from the right on the last row. */
export function markedPng(width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const data = Buffer.alloc((1 + width * 3) * height);
  data[data.length - 6] = 255;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(data)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
