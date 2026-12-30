import { expect, it } from "vite-plus/test";
import { aheadOf, stillUrl } from "../web/media.ts";

const file = (id: string, contentType: string, size = 1000) => ({ id, contentType, size });

it("reads what is seen first ahead: pictures and stills, then small recordings", () => {
  expect(
    aheadOf(
      [
        file("film", "video/mp4"),
        file("photo", "image/png"),
        file("long-film", "video/mp4", 50_000_000),
        file("large-photo", "image/png", 50_000_000),
        file("notes", "text/plain"),
      ],
      "agent",
    ),
  ).toEqual([
    "/api/files/film?agent=agent&as=still",
    "/api/files/photo?agent=agent",
    "/api/files/long-film?agent=agent&as=still",
    "/api/files/film?agent=agent",
  ]);
});

it("asks for no still of a recording that was only just picked on this device", () => {
  expect(stillUrl("/api/files/film")).toBe("/api/files/film?as=still");
  expect(stillUrl("blob:https://agents.example/1")).toBeUndefined();
});
