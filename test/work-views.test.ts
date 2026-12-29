import { describe, expect, it } from "vite-plus/test";
import type { WorkspaceChanges } from "../src/changes";
import {
  changedAt,
  DESKTOP_VIEW_TYPE,
  excerptOf,
  parseDesktopView,
  parseFileView,
  readFileRequest,
  shownPath,
} from "../src/work-views";
import { newestDesktop } from "../web/live-desktop";

const bytes = (text: string) => new TextEncoder().encode(text);

const CHANGES: WorkspaceChanges = {
  more: 0,
  capturedAt: 1,
  repos: [
    {
      path: "app",
      files: [
        { path: "src/a.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@" },
        { path: "big.json", status: "added", additions: 9, deletions: 0, omitted: true },
      ],
    },
    {
      path: "",
      files: [{ path: "notes.md", status: "added", additions: 1, deletions: 0, patch: "+Hi" }],
    },
  ],
};

const made = (...ids: Array<string>) => ({
  kind: "made" as const,
  files: ids.map((id) => ({
    id,
    contentType: id.startsWith("d") ? DESKTOP_VIEW_TYPE : "image/png",
  })),
});

describe("what an agent shows of its machine", () => {
  it("reads which file, which lines of it and why", () => {
    expect(readFileRequest({ path: " a.ts ", lines: "4-8", note: "Look here." })).toEqual({
      path: "a.ts",
      changes: false,
      lines: { from: 4, to: 8 },
      note: "Look here.",
    });
    expect(readFileRequest({ path: "a.ts", lines: "7" })).toMatchObject({
      lines: { from: 7, to: 7 },
    });
    expect(readFileRequest({})).toHaveProperty("error");
    expect(readFileRequest({ path: "a.ts", lines: "8-4" })).toHaveProperty("error");
    expect(readFileRequest({ path: "a.ts", lines: 4 })).toHaveProperty("error");
  });

  it("takes the lines that were asked for, and says how many there are", () => {
    const file = bytes("one\ntwo\nthree\n");
    expect(excerptOf(file, undefined)).toEqual({
      text: "one\ntwo\nthree",
      from: 1,
      lines: 3,
      isCut: false,
    });
    expect(excerptOf(file, { from: 2, to: 9 })).toMatchObject({ text: "two\nthree", from: 2 });
    expect(excerptOf(file, { from: 4, to: 9 })).toEqual({ error: "It has only 3 lines." });
    expect(excerptOf(new Uint8Array([0xff, 0xfe, 0]), undefined)).toHaveProperty("error");
    const long = excerptOf(bytes("a line of text\n".repeat(9000)), undefined);
    expect(long).toMatchObject({ isCut: true, lines: 9000 });
    expect("text" in long && long.text.endsWith("a line of text")).toBe(true);
  });

  it("finds what changed in a file by any path to it", () => {
    for (const path of ["app/src/a.ts", "./app/../app/src/a.ts", "/workspace/app/src/a.ts"]) {
      expect(changedAt(CHANGES, "/workspace", path)).toMatchObject({ patch: "@@ -1 +1 @@" });
    }
    expect(changedAt(CHANGES, "/workspace", "notes.md")).toMatchObject({ patch: "+Hi" });
    expect(changedAt(CHANGES, "/workspace", "src/a.ts")).toHaveProperty("error");
    expect(changedAt(CHANGES, "/workspace", "app/big.json")).toHaveProperty("error");
  });

  it("names a file from the agent's folder, or in full outside it", () => {
    expect(shownPath("/workspace", "/workspace/app/a.ts")).toBe("app/a.ts");
    expect(shownPath("/workspace", "./a.ts")).toBe("a.ts");
    expect(shownPath("/workspace", "/workspace-2/a.ts")).toBe("/workspace-2/a.ts");
  });

  it("reads back what it kept, and nothing else", () => {
    const text = { path: "a.ts", at: 1, kind: "text", text: "x", from: 1, lines: 1 };
    expect(parseFileView(text)).toEqual(text);
    expect(parseFileView({ ...text, lines: "1" })).toBeUndefined();
    expect(parseDesktopView({ picture: "p", at: 1, note: "Sign in" })).toEqual({
      picture: "p",
      at: 1,
      note: "Sign in",
    });
    expect(parseDesktopView({ at: 1 })).toBeUndefined();
  });

  it("finds the newest picture of the desktop, also in a finished turn", () => {
    expect(newestDesktop([made("d1"), { kind: "answer" }, made("d2", "d3", "p")])).toBe("d3");
    expect(newestDesktop([made("d1"), { kind: "turn", rows: [made("d2")] }, made("p")])).toBe("d2");
    expect(newestDesktop([made("p")])).toBeUndefined();
  });
});
