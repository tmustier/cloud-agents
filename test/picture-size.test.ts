import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { pictureSize } from "../src/picture-size.ts";

const film = readFileSync("scripts/preview-films/after.mp4");
const still = readFileSync("scripts/preview-films/after.jpg");

it("reads how large a recording or a picture is", () => {
  expect(pictureSize(film, "video/mp4")).toEqual({ width: 402, height: 874 });
  expect(pictureSize(still, "image/jpeg")).toEqual({ width: 402, height: 874 });
});

it("turns the size of a recording that was made with the phone on its side", () => {
  const turned = Buffer.from(film);
  const header = turned.indexOf("tkhd");
  const end = header - 4 + turned.readUInt32BE(header - 4);
  turned.writeInt32BE(0, end - 44);
  turned.writeInt32BE(65_536, end - 40);
  expect(pictureSize(turned, "video/mp4")).toEqual({ width: 874, height: 402 });
});

it("says nothing of a file that is cut off, or of another kind", () => {
  for (const length of [0, 7, 40, 300]) {
    expect(pictureSize(film.subarray(0, length), "video/mp4")).toBeUndefined();
  }
  expect(pictureSize(new TextEncoder().encode("GIF"), "text/plain")).toBeUndefined();
});
