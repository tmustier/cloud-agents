import { describe, expect, it } from "vite-plus/test";
import { fileAnswer, ifChanged, noSuchPart, partOf, pictureAnswer } from "../src/downloads";

const kept = (tag: string) =>
  new Request("https://agents.example/", { headers: { "if-none-match": tag } });

const answer = () => pictureAnswer("x", "image/png", "4-0");

describe("what agents and connectors made", () => {
  it("draws the picture types a browser cannot run", () => {
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      const { headers } = pictureAnswer("x", type, "4-0");
      expect([headers.get("content-type"), headers.get("content-disposition")]).toEqual([
        type,
        "inline",
      ]);
    }
  });

  it("makes a plain download of anything else that calls itself a picture", () => {
    const types = [
      "text/html",
      "image/svg+xml",
      "IMAGE/SVG+XML",
      "image/png; x=text/html",
      "image/png,text/html",
      "application/xhtml+xml",
      "",
    ];
    for (const type of types) {
      const { headers } = pictureAnswer("<script>1</script>", type, "4-0");
      expect([headers.get("content-type"), headers.get("content-disposition")]).toEqual([
        "application/octet-stream",
        "attachment",
      ]);
    }
  });

  it("never lets a browser guess a type, run it or use its copy without asking", () => {
    const file = { id: "f", name: "Übersicht – 'final'.html", contentType: "text/html", size: 6 };
    const answers = [
      pictureAnswer("<html>", "image/png", "4-0"),
      pictureAnswer("<svg/>", "image/svg+xml", "4-0"),
      fileAnswer("<html>", file),
      fileAnswer("<svg/>", { ...file, contentType: "image/svg+xml" }),
      fileAnswer("ht", file, { offset: 1, length: 2 }),
    ];
    for (const { headers } of answers) {
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(headers.get("cache-control")).toBe("private, no-cache");
    }
    expect(answers[2]?.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''%C3%9Cbersicht%20%E2%80%93%20%27final%27.html",
    );
  });

  it("answers that a copy still holds only for the same thing", async () => {
    for (const tag of ['"4-0"', 'W/"4-0"']) {
      const same = await ifChanged(kept(tag), answer());
      expect([same.status, same.body, same.headers.get("cache-control")]).toEqual([
        304,
        null,
        "private, no-cache",
      ]);
    }
    expect((await ifChanged(kept('"4-1"'), answer())).status).toBe(200);
    const missing = Response.json({ error: "no such image" }, { status: 404 });
    expect((await ifChanged(kept('"4-0"'), missing)).status).toBe(404);
  });

  it("finds the part of a file that a browser asks for to play a recording", () => {
    expect(partOf(null, 100)).toBeUndefined();
    expect(partOf("bytes=0-", 100)).toEqual({ offset: 0, length: 100 });
    expect(partOf("bytes=0-1", 100)).toEqual({ offset: 0, length: 2 });
    expect(partOf("bytes=40-59", 100)).toEqual({ offset: 40, length: 20 });
    expect(partOf("bytes=90-500", 100)).toEqual({ offset: 90, length: 10 });
    expect(partOf(" bytes=-30 ", 100)).toEqual({ offset: 70, length: 30 });
    expect(partOf("bytes=-500", 100)).toEqual({ offset: 0, length: 100 });
    for (const outside of ["bytes=100-", "bytes=250-300", "bytes=-0"]) {
      expect(partOf(outside, 100)).toBe("none");
    }
    expect(partOf("bytes=0-", 0)).toBe("none");
    for (const whole of ["bytes=-", "bytes=5-2", "bytes=0-1,5-6", "items=0-1", "bytes=a-b", ""]) {
      expect(partOf(whole, 100)).toBeUndefined();
    }
  });

  it("says which part of a file it answers with, and that there is none outside it", async () => {
    const file = { id: "f", name: "walk.mp4", contentType: "video/mp4", size: 100 };
    const whole = fileAnswer("x", file);
    expect([whole.status, whole.headers.get("accept-ranges")]).toEqual([200, "bytes"]);
    expect(whole.headers.has("content-range")).toBe(false);
    const part = fileAnswer("x", file, { offset: 40, length: 20 });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([
      206,
      "bytes 40-59/100",
      "x",
    ]);
    expect(part.headers.get("content-type")).toBe("video/mp4");
    const none = noSuchPart(100);
    expect([none.status, none.headers.get("content-range")]).toEqual([416, "bytes */100"]);
  });
});
