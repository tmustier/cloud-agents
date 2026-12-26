import { describe, expect, it } from "vite-plus/test";
import { fileAnswer, ifChanged, pictureAnswer } from "../src/downloads";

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
    const file = { id: "f", name: "Übersicht – 'final'.html", contentType: "text/html" };
    const answers = [
      pictureAnswer("<html>", "image/png", "4-0"),
      pictureAnswer("<svg/>", "image/svg+xml", "4-0"),
      fileAnswer("<html>", file),
      fileAnswer("<svg/>", { ...file, contentType: "image/svg+xml" }),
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
});
