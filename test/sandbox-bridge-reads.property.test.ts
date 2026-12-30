import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Connection } from "@earendil-works/pi-env";
import { expect, it, vi } from "vite-plus/test";
import { runnerReads } from "../src/runner-reads.ts";
import { fc } from "./property.ts";

const text = fc.string({ unit: "grapheme" });
const result = fc.oneof(
  text.map((text) => ({
    header: { text, diagnostics: [] },
    data: Buffer.alloc(0),
    expected: text,
  })),
  text.map((error) => ({ header: { error }, data: Buffer.alloc(0), expected: { error } })),
  fc.uint8Array({ minLength: 1 }).map((bytes) => ({
    header: { size: bytes.length, mimeType: "image/png", diagnostics: [] },
    data: Buffer.from(bytes),
    expected: {
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(bytes).toString("base64"),
    },
  })),
);

function stub<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the process output and current model are supplied by the fixture.
  return parts as T;
}

it("runner reads preserve complete text, error and binary replies and retry only the unfinished suffix at any byte cut", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.array(result, { minLength: 1 }),
        fc.array(fc.nat(64)),
        fc.option(fc.nat()),
        async (items, sizes, cut) => {
          const encoded = items.map(({ header, data }) =>
            Buffer.concat([Buffer.from(JSON.stringify(header) + "\n"), data]),
          );
          const wire = Buffer.concat(encoded);
          const received = wire.subarray(0, cut === null ? wire.length : cut % (wire.length + 1));
          const connection = stub<Connection>({
            info: async () => ({ features: ["process"] }),
            request: async (
              _op: string,
              _args: unknown,
              options: {
                onEvent: (event: { kind: "output"; stream: "stdout" }, bytes: Uint8Array) => void;
              },
            ) => {
              let offset = 0;
              for (const size of [...sizes, received.length]) {
                options.onEvent(
                  { kind: "output", stream: "stdout" },
                  received.subarray(offset, offset + size),
                );
                offset += size;
              }
              if (received.length < wire.length) {
                throw new Error("disconnected");
              }
            },
          });
          const read = runnerReads(() => connection);
          const api = stub<ToolExecutionApi>({ agent: async () => ({}) });
          const replies = Promise.all(
            items.map((_, i) =>
              read({ path: `file${i}` }, api, BACKGROUND_CONTEXT).then(
                (reply) => reply?.structuredOutput,
                (error: unknown) => ({ error: error instanceof Error ? error.message : error }),
              ),
            ),
          );
          await vi.runAllTimersAsync();
          let end = 0;
          expect(await replies).toEqual(
            encoded.map((bytes, i) => {
              end += bytes.length;
              return end <= received.length ? items[i]?.expected : undefined;
            }),
          );
        },
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});
