import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { copyChanges, copyIn, copyNow, otherNamesForAThread } from "../scripts/copy.ts";

function copyOf(source: string): Array<string> {
  const path = join(mkdtempSync(join(tmpdir(), "copy-")), "page.tsx");
  writeFileSync(path, source);
  return copyIn(path);
}

describe("the copy that docs/copy.txt shows", () => {
  it("takes what a person reads, with a mark where a value goes, and leaves out code", () => {
    const copy = copyOf(`
      import { thing } from "./a thing.ts";
      const query = "SELECT id FROM agents WHERE owner = ?";
      export const Note = ({ name }: { name: string }) => (
        <p className="quiet note" title="Saved just now">
          Your reply to {name} wasn’t sent. <b>Try again</b> later.
        </p>
      );
      const error = new Error(\`Google didn’t return a code for \${name}\`);
    `);
    expect(copy).toEqual([
      "Google didn’t return a code for …",
      "Saved just now",
      "Your reply to … wasn’t sent. Try again later.",
    ]);
  });

  it("says which lines came and went, file by file", () => {
    const before = "head\n\n## web/a.tsx\n\nNothing was heard.\nTurn on\n";
    const after = "head\n\n## web/a.tsx\n\nNo speech detected.\nTurn on\n";
    expect(copyChanges(before, after)).toBe(
      "web/a.tsx\n  - Nothing was heard.\n  + No speech detected.",
    );
  });

  it("calls what people open a thread, and lets agents do the work in it", () => {
    const copy = copyOf(`
      const tab = { label: "Chat" };
      const Menu = () => <><b>New agent</b><b>Ask an agent about this</b><b>OpenAI Chat Completions</b></>;
      const rows = ["Compact the conversation", "New agents can use it.", "Open thread"];
    `);
    expect(otherNamesForAThread(`## web/a.tsx\n\n${copy.join("\n")}\n`)).toEqual([
      "web/a.tsx: Chat",
      "web/a.tsx: Compact the conversation",
      "web/a.tsx: New agent",
    ]);
    expect(otherNamesForAThread(copyNow())).toEqual([]);
  });
});
