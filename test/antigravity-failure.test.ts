import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { explained, limitText, turnFailureIn } from "../src/antigravity/failure.ts";

const of = (given: JsonObject, model?: string) => {
  const failure = turnFailureIn(given);
  if (failure === undefined) {
    throw new Error("no failure");
  }
  return explained(failure, model);
};

describe("why a turn of the Antigravity CLI failed", () => {
  it("names the limit that is used up, of the two a plan has", () => {
    const shown = { message: "Individual quota reached. Resets in 5m0s.", http: 429, resetsAt: 7 };
    expect(of(shown, "claude-opus-5-5")).toEqual({
      kind: "limit",
      of: "your Antigravity limit for Claude and GPT models is used up for now.",
      resetsAt: 7,
    });
    expect(of(shown)).toMatchObject({ of: "your Antigravity limit is used up for now." });
  });

  it("gives Google's words for a brief limit", () => {
    const brief = of({ message: "Too many requests.", status: "RESOURCE_EXHAUSTED" });
    expect(brief).toEqual({ kind: "limit", of: "Too many requests." });
    expect(limitText("Too many requests.", undefined, 0)).toBe("Rate limited: Too many requests.");
    expect(limitText("Too many requests.", 120_000, 0)).toBe(
      "Rate limited: Too many requests. It resets in about 2 minutes.",
    );
  });

  it("tells what passes from what doesn't", () => {
    expect(of({ message: "No capacity available.", http: 503 }).kind).toBe("passing");
    expect(of({ message: "Internal error.", http: 500 }).kind).toBe("passing");
    expect(of({ message: "Not found.", http: 404, reached: true }).kind).toBe("passing");
    expect(of({ message: "Not found.", http: 404 }).kind).toBe("final");
    const blocked =
      "agent executor error: generating and executing: A response attempt was blocked by content safety filters";
    expect(of({ message: blocked })).toEqual({
      kind: "final",
      why: "The Antigravity CLI ended its turn: A response attempt was blocked by content safety filters",
    });
  });

  it("links only to Google's own page to verify an account", () => {
    const given = { message: "Verify.", http: 403, reason: "VALIDATION_REQUIRED" };
    for (const verifyAt of ["https://accounts.google.com.example.com/x", "javascript:alert(1)"]) {
      const { why } = { why: "", ...of({ ...given, verifyAt }) };
      expect(why).toContain("Open Antigravity on your computer");
      expect(why).not.toContain(verifyAt);
    }
  });
});
