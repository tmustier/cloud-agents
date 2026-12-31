import {
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { PIECE_BYTES } from "../src/workspace-pieces.ts";
import { fc } from "./property";
import { hasTools, setUp, tree } from "./sandbox-fixture";

const name = fc.oneof(
  fc.constantFrom(
    "-x",
    "a\nb",
    String.raw`a\b`,
    "a\rb",
    "space ",
    "\t",
    "[?]*",
    "__proto__",
    "🦊",
    "س",
    "é",
    "e\u0301",
    "a".repeat(240),
  ),
  fc
    .string({ unit: "grapheme", minLength: 1, maxLength: 8 })
    .filter(
      (s) =>
        s !== "." &&
        s !== ".." &&
        !s.includes("/") &&
        !s.includes("\0") &&
        Buffer.byteLength(s) <= 255,
    ),
);
const file = fc.record({
  name,
  size: fc.constantFrom(0, 1, PIECE_BYTES - 1, PIECE_BYTES, PIECE_BYTES + 1),
  pattern: fc.uint8Array({ minLength: 1, maxLength: 8 }),
  mode: fc.constantFrom(0o600, 0o644, 0o755, 0o4755),
  seconds: fc.constantFrom(-60, 0, 1_600_000_000),
  kind: fc.constantFrom("file", "file", "copy", "link", "hardlink", "directory"),
  change: fc.constantFrom("delete", "rewrite", "replace", "rename", "leave"),
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it.runIf(hasTools)(
  "restores both trees with the same bytes, names, modes, times and links",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(file, { minLength: 1, maxLength: 40, size: "max" }),
        async (entries) => {
          const root = mkdtempSync(join(tmpdir(), "trees-"));
          try {
            const { state, sandbox } = setUp();
            state.realRoot = root;
            await sandbox.ready();
            const work = join(root, "workspace");
            const paths = entries.map((entry, i) => {
              const dir = join(work, String(i));
              mkdirSync(dir);
              const path = join(dir, entry.name);
              if (entry.kind === "directory") {
                mkdirSync(path);
              } else if (entry.kind === "link") {
                symlinkSync(`../${i + 1}/target`, path);
              } else {
                writeFileSync(path, Buffer.alloc(entry.size, entry.pattern));
                chmodSync(path, entry.mode);
                const at = new Date(entry.seconds * 1000);
                utimesSync(path, at, at);
                const sibling = join(dir, entry.name === "other" ? "copy" : "other");
                if (entry.kind === "copy") {
                  copyFileSync(path, sibling);
                } else if (entry.kind === "hardlink") {
                  linkSync(path, sibling);
                }
              }
              return { path, entry, i };
            });
            const first = tree(work);
            await sandbox.saveWorkspace();
            for (const { path, entry, i } of paths) {
              if (entry.change === "leave") {
                continue;
              }
              if (entry.change === "rename") {
                renameSync(path, join(work, `moved-${i}`));
                continue;
              }
              rmSync(path, { recursive: true });
              if (entry.change === "rewrite") {
                writeFileSync(path, Buffer.alloc(PIECE_BYTES, i));
              } else if (entry.change === "replace") {
                symlinkSync("missing", path);
              }
            }
            const second = tree(work);
            await sandbox.saveWorkspace();
            state.running = false;
            await sandbox.ready();
            expect(tree(work)).toEqual(second);
            if (state.record?.previous !== undefined) {
              state.running = false;
              await sandbox.usePreviousBackup();
              await sandbox.ready();
              expect(tree(work)).toEqual(first);
            } else {
              expect(second).toEqual(first);
            }
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 3 },
    );
  },
  120_000,
);

it.runIf(hasTools)(
  "does not call a split tree whole if a sent or reused file changes before tar",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.constantFrom("rewrite", "move", "delete"),
        async (reuse, change) => {
          const root = mkdtempSync(join(tmpdir(), "moving-"));
          try {
            const { state, sandbox } = setUp();
            state.realRoot = root;
            await sandbox.ready();
            const work = join(root, "workspace");
            const large = join(work, "large");
            const small = join(work, "small");
            writeFileSync(large, Buffer.alloc(PIECE_BYTES, 1));
            writeFileSync(small, "one");
            if (reuse) {
              await sandbox.saveWorkspace();
            }
            writeFileSync(join(work, "new"), Buffer.alloc(PIECE_BYTES, 2));
            state.whileUploading = () => {
              state.whileUploading = () => {};
              if (change === "move") {
                renameSync(large, join(work, "moved"));
              } else if (change === "delete") {
                rmSync(large);
              } else {
                writeFileSync(large, Buffer.alloc(PIECE_BYTES, 3));
              }
              writeFileSync(small, "two");
            };
            const moving = await sandbox.saveWorkspace();
            expect(moving?.changedWhilePacked).toBe(true);
            expect(sandbox.dirty).toBe(true);
            const settled = tree(work);
            expect((await sandbox.saveWorkspace())?.changedWhilePacked).toBeUndefined();
            state.running = false;
            await sandbox.ready();
            expect(tree(work)).toEqual(settled);
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 3 },
    );
  },
  120_000,
);
