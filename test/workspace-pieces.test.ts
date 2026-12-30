import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import workspaceFiles from "../src/workspace-files.py?raw";
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vite-plus/test";
import { PART_BYTES } from "../src/workspace-upload";
import {
  parseFound,
  parsePieceList,
  piecesStream,
  planPieces,
  restoreOrder,
  storePieces,
} from "../src/workspace-pieces";
import type { PieceList } from "../src/workspace-pieces";

import { chunked, found, frames, memory, piece, sha, wholeStream } from "./sandbox-piece-fixture";

describe("larger files kept apart", () => {
  it("keeps what an earlier backup has, and sends again what sits in a pack that is mostly gone", () => {
    const [a, b, c, d] = [
      found("./a", 100),
      found("./b", 100),
      found("./c", 100),
      found("./d", 100),
    ];
    const latest: PieceList = {
      packs: { one: 300, two: 1000 },
      files: [piece(a, "one", 0), piece(b, "one", 100), piece(c, "two", 0)],
    };
    const earlier: PieceList = {
      packs: { one: 300, two: 1000, three: 100 },
      files: [piece(a, "three", 0), piece(d, "two", 100)],
    };
    const plan = planPieces([a, b, c, d, found("./e", 100)], [latest, earlier]);
    expect(plan.kept).toEqual([piece(a, "one", 0), piece(b, "one", 100)]);
    expect(plan.send.map(([path]) => path)).toEqual(["./c", "./d", "./e"]);
    expect(plan.packs).toEqual({ one: 300 });
  });

  it("keeps a copy in the pack of the file it copies, under its own name", () => {
    const a = found("./a", 100, "same");
    const copy = found("./copy", 100, "same");
    const plan = planPieces([a, copy], [{ packs: { p: 100 }, files: [piece(a, "p", 0)] }]);
    expect(plan.kept).toEqual([piece(a, "p", 0), piece(copy, "p", 0)]);
  });

  it("refuses lists that point outside their packs or name files outside the workspace", () => {
    const a = found("./a", 10);
    expect(() =>
      parsePieceList(JSON.stringify({ packs: { p: 5 }, files: [piece(a, "p", 0)] })),
    ).toThrow("outside its pack");
    expect(() =>
      parsePieceList(
        JSON.stringify({ packs: { p: 10 }, files: [piece(found("/etc/a", 10), "p", 0)] }),
      ),
    ).toThrow();
    expect(() => parseFound(JSON.stringify({ files: [[...a.slice(0, 6), 17]] }))).toThrow();
    expect(parsePieceList(JSON.stringify({ packs: { p: 10 }, files: [piece(a, "p", 0)] }))).toEqual(
      {
        packs: { p: 10 },
        files: [piece(a, "p", 0)],
      },
    );
  });

  it("reads lists from before files were deflated as lists of files kept as they are", () => {
    const a = found("./a", 10);
    expect(
      parsePieceList(JSON.stringify({ packs: { p: 10 }, files: [[...a, "p", 0]] })).files,
    ).toEqual([[...a, "p", 0, 10, 0]]);
  });

  it.each([
    ["in pieces of any size", (data: Uint8Array) => chunked(data, 4093)],
    ["straight into whole parts", wholeStream],
  ])(
    "stores what the machine sends %s, across parts, and leaves out a file gone meanwhile",
    async (_, stream) => {
      const big = new Uint8Array(PART_BYTES + 1000).fill(3);
      const small = new TextEncoder().encode("small file");
      const { objects, calls, files } = memory();
      const notes: Array<[string, string | undefined]> = [];
      const wanted = [
        found("./big", big.length),
        found("./gone", 9),
        found("./small", small.length),
      ];
      const stored = await storePieces({
        files,
        folder: "f",
        metadata: {},
        stream: stream(frames([big], [new Uint8Array(), 2], [small, 1])),
        exit: Promise.resolve(0),
        wanted,
        name: () => "p1",
        note: (key, uploadId) => void notes.push([key, uploadId]),
      });
      expect(calls).toEqual(["create f/pieces/p1"]);
      expect(notes).toEqual([
        ["f/pieces/p1", undefined],
        ["f/pieces/p1", "u1"],
      ]);
      expect(stored.changed).toBe(true);
      expect(stored.packs).toEqual({ p1: big.length + small.length });
      expect(
        stored.pieces.map(([path, size, hash, , , , , pack, offset]) => [
          path,
          size,
          hash,
          pack,
          offset,
        ]),
      ).toEqual([
        ["./big", big.length, createHash("sha256").update(big).digest("hex"), "p1", 0],
        ["./small", small.length, sha("small file"), "p1", big.length],
      ]);
      expect(objects.get("f/pieces/p1")?.subarray(big.length)).toEqual(small);

      const list = { packs: stored.packs, files: stored.pieces };
      const { stream: back, sent } = piecesStream(files, "f", list);
      const read = new Uint8Array(await new Response(back).arrayBuffer());
      await sent;
      const length = Number(Buffer.from(read.subarray(0, 8)).readBigUInt64BE());
      const header: unknown = JSON.parse(new TextDecoder().decode(read.subarray(8, 8 + length)));
      expect(header).toEqual(
        restoreOrder(list).map((file) => [...file.slice(0, 7), ...file.slice(9)]),
      );
      expect(read.subarray(8 + length)).toEqual(new Uint8Array(Buffer.concat([big, small])));
    },
  );

  it("aborts the pack when the machine sends more than was asked for, or fails", async () => {
    const { calls, files } = memory();
    const options = {
      files,
      folder: "f",
      metadata: {},
      wanted: [found("./a", 1)],
      name: () => "p",
      note: () => {},
    };
    const extra = new Uint8Array([...frames([new Uint8Array([1])]), 9]);
    await expect(
      storePieces({ ...options, stream: chunked(extra, 3), exit: Promise.resolve(0) }),
    ).rejects.toThrow("more than was asked for");
    await expect(
      storePieces({
        ...options,
        stream: chunked(frames([new Uint8Array([1])]), 3),
        exit: Promise.resolve(1),
      }),
    ).rejects.toThrow("exit 1");
    await expect(
      storePieces({
        ...options,
        stream: chunked(frames([new Uint8Array([1])]).subarray(0, 16), 3),
        exit: Promise.resolve(0),
      }),
    ).rejects.toThrow("ended early");
    expect(calls).toEqual([]);
  });

  it("reads adjacent pieces of a pack at once, and stops when the machine stops reading", async () => {
    const { objects, files } = memory();
    objects.set("f/pieces/p", new TextEncoder().encode("aaabbbccc"));
    const get = vi.spyOn(files, "get");
    const a = piece(found("./a", 3), "p", 0);
    const b = piece(found("./b", 3), "p", 3);
    const again = piece(found("./again", 3), "p", 0);
    const list = { packs: { p: 9 }, files: [b, again, a] };
    const whole = piecesStream(files, "f", list);
    const text = await new Response(whole.stream).text();
    await whole.sent;
    expect(text.endsWith("aaaaaabbb")).toBe(true);
    expect(get.mock.calls.map(([, options]) => options)).toEqual([
      { range: { offset: 0, length: 3 } },
      { range: { offset: 0, length: 6 } },
    ]);

    const stopped = piecesStream(files, "f", list);
    stopped.stop();
    await expect(stopped.sent).rejects.toThrow();
  });

  it.runIf(process.platform === "linux")(
    "has the machine send a file's bytes and hash, mark one gone, and refuse to write back what was changed",
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "pieces-"));
      try {
        writeFileSync(join(cwd, "a"), "hello");
        const python = (args: Array<string>, input: Uint8Array | string) =>
          execFileSync("python3", ["-I", "-c", workspaceFiles, ...args], { cwd, input });
        const sent = python(["send", "cache.json"], "./a\n./missing\n");
        expect(new Uint8Array(sent)).toEqual(
          new Uint8Array([
            ...frames([new TextEncoder().encode("hello")]),
            ...new Uint8Array(13),
            ...new Uint8Array(32),
            2,
          ]),
        );
        const list = new TextEncoder().encode(
          JSON.stringify([[...found("./b", 5, "hello"), 5, 0]]),
        );
        const header = Buffer.alloc(8);
        header.writeBigUInt64BE(BigInt(list.length));
        expect(() =>
          python(
            ["write", "cache.json"],
            new Uint8Array(Buffer.concat([header, list, Buffer.from("HELLO")])),
          ),
        ).toThrow("does not have the contents it was saved with");
        python(
          ["write", "cache.json"],
          new Uint8Array(Buffer.concat([header, list, Buffer.from("hello")])),
        );
        expect(execFileSync("cat", ["b"], { cwd, encoding: "utf8" })).toBe("hello");

        const text = "word ".repeat(40_000);
        writeFileSync(join(cwd, "text"), text);
        const deflated = new Uint8Array(python(["send", "cache.json"], "./text\n"));
        expect(deflated[8]).toBe(1);
        expect(deflated.length).toBeLessThan(text.length / 10);
        const stored = deflateSync(text, { level: 1 });
        const back = new TextEncoder().encode(
          JSON.stringify([[...found("./again", text.length, text), stored.length, 1]]),
        );
        const sized = Buffer.alloc(8);
        sized.writeBigUInt64BE(BigInt(back.length));
        python(["write", "cache.json"], new Uint8Array(Buffer.concat([sized, back, stored])));
        expect(execFileSync("cat", ["again"], { cwd, encoding: "utf8" })).toBe(text);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
});
