import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlobStore, Log } from "./ports.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (of: ReadableStream<Uint8Array>) => new Response(of).text();
const here = `test/${Date.now()}`;

/** What any provider has to hold, run against a real one: STATE=<address> node --test hosts/node/ports.test.ts */
export function conforms(name: string, log: Log | undefined, blobs: BlobStore): void {
  if (log !== undefined) {
    test(`${name}: of many writers of one entry, one wins and its entry stays`, async () => {
      const wrote = await Promise.all(Array.from({ length: 20 }, (_, at) => log.append(`${here}/race`, 1, bytes(String(at)))));
      assert.equal(wrote.filter(Boolean).length, 1);
      const [only] = (await log.read(`${here}/race`)).entries;
      assert.deepEqual(only && { at: only.at, entry: [...only.entry] }, { at: 1, entry: [...bytes(String(wrote.indexOf(true)))] });
    });
    test(`${name}: a base takes the place of the entries up to it`, async () => {
      for (const at of [1, 2, 3]) {
        assert.equal(await log.append(`${here}/base`, at, bytes(`e${at}`)), true);
      }
      await log.rebase(`${here}/base`, 2, bytes("one and two"));
      const { base, entries } = await log.read(`${here}/base`);
      assert.deepEqual(base && { at: base.at, text: Buffer.from(base.bytes).toString() }, { at: 2, text: "one and two" });
      assert.deepEqual(entries.map(({ at, entry }) => [at, Buffer.from(entry).toString()]), [[3, "e3"]]);
      assert.deepEqual((await log.read(`${here}/none`)).entries, []);
      assert.equal(await log.append(`${here}/base`, 4, bytes("e4")), true);
      const since = await log.read(`${here}/base`, 3);
      assert.deepEqual([since.base, since.entries.map(({ at }) => at)], [undefined, [4]]);
      assert.equal((await log.read(`${here}/base`, 1)).base?.at, 2);
    });
    test(`${name}: a reader finds no gap while another appends and rebases`, async () => {
      const of = `${here}/gap`;
      let isWriting = true;
      const writer = (async () => {
        for (let at = 1; at <= 240; at++) {
          assert.equal(await log.append(of, at, bytes(String(at))), true);
          if (at % 7 === 0) {
            await log.rebase(of, at - 2, bytes(String(at - 2)));
          }
        }
        isWriting = false;
      })();
      const reader = async (keepsUp: boolean) => {
        let seen = 0;
        let looks = 0;
        while (isWriting) {
          const { base, entries } = await log.read(of, keepsUp ? seen : undefined);
          looks++;
          assert.equal(base && Number(Buffer.from(base.bytes).toString()), base?.at);
          let last = base?.at ?? (keepsUp ? seen : 0);
          for (const { at, entry } of entries) {
            assert.equal(at, last + 1, `entry ${last + 1} is missing after ${base === undefined ? "entry" : "base"} ${last}`);
            assert.equal(Buffer.from(entry).toString(), String(at));
            last = at;
          }
          assert.ok(last >= seen, `a look found less (${last}) than the one before (${seen})`);
          seen = last;
        }
        return looks;
      };
      const looks = await Promise.all([reader(false), reader(false), reader(true), reader(true), writer]);
      assert.ok(Number(looks[0]) > 5 && Number(looks[2]) > 5, "the readers looked too seldom to meet a rebase");
    });
  }
  test(`${name}: keeps blobs with what is said about them`, async () => {
    const key = (of: string) => `${here}/${of}`;
    const http = { contentType: "text/plain" };
    await blobs.write(key("ü 1/é?&+%"), bytes("hello"), { http, custom: { who: "né" } });
    await blobs.write(key("streamed"), new Blob(["a stream"]).stream(), { http: {}, custom: {} });
    await blobs.write(key("empty"), new Uint8Array(), { http: {}, custom: {} });
    const { size, http: type, custom } = (await blobs.head(key("ü 1/é?&+%")))!;
    assert.deepEqual({ size, type, custom }, { size: 5, type: http, custom: { who: "né" } });
    assert.equal(await text(blobs.read(key("ü 1/é?&+%"))), "hello");
    assert.equal(await text(blobs.read(key("ü 1/é?&+%"), { offset: 1, length: 3 })), "ell");
    assert.equal(await text(blobs.read(key("streamed"))), "a stream");
    assert.equal((await blobs.head(key("empty")))?.size, 0);
    assert.equal(await blobs.head(key("none")), undefined);
    assert.deepEqual(await blobs.keys(key("")), [key("empty"), key("streamed"), key("ü 1/é?&+%")]);
    await blobs.delete([key("streamed"), key("none")]);
    assert.deepEqual(await blobs.keys(key("s")), []);
  });
}

const { remoteState } = await import("./place.ts");
const { diskBlobs } = await import("./disk.ts");
const state = process.env["STATE"];
if (state) {
  const { log, blobs } = await remoteState(state, process.env);
  conforms(new URL(state).host, log, blobs);
} else {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  conforms("disk", undefined, diskBlobs(mkdtempSync(join(tmpdir(), "blobs-"))));
}
