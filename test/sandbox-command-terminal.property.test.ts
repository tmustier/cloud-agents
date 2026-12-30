import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vite-plus/test";
import { SandboxTerminal, TERMINAL_CLOSED } from "../src/terminal.ts";
import type { ShellDeadline, ShellProcess } from "../src/terminal.ts";
import { fc } from "./property.ts";

const size = { cols: 80, rows: 24 };
const idle = async () => {};
function socket() {
  const sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
  const closed: Array<number | undefined> = [];
  return {
    sent,
    closed,
    send(data: string | ArrayBuffer | ArrayBufferView) {
      sent.push(data);
    },
    close(code?: number) {
      closed.push(code);
    },
  };
}

it("keeps the recovered deadline through overlapping failed reconnects, even if viewers gave up first", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 60_000 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        async (grace, leaves) => {
          const opening = Promise.withResolvers<ShellProcess>();
          const until = Date.now() + grace;
          let deadline: ShellDeadline;
          let expired = 0;
          const terminal = new SandboxTerminal({
            open: () => opening.promise,
            kept: {
              remember(next) {
                deadline = next;
              },
              async expire() {
                expired++;
              },
            },
            onInput() {},
            onQuiet: idle,
            keepAlive: idle,
          });
          terminal.recover(until);
          const attempts = leaves.map((leave) => {
            const attached = terminal.attach(socket(), size);
            if (leave) {
              attached.leave();
            }
            return attached.shown;
          });
          await vi.advanceTimersByTimeAsync(grace - 1);
          opening.reject(new Error("lost connection"));
          await Promise.all(attempts);
          expect(deadline).toBe(until);
          expect(expired).toBe(0);
          await vi.advanceTimersByTimeAsync(1);
          expect(expired).toBe(1);
          expect(deadline).toBeUndefined();
        },
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("delivers live and missed bytes once and only accepts input from the current viewer", async () => {
  const action = fc.record({
    kind: fc.constantFrom("open", "leave", "type", "output"),
    index: fc.nat(8),
    bytes: fc.uint8Array({ maxLength: 32 }),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(action, { maxLength: 30 }),
      fc.array(fc.uint8Array({ maxLength: 32 })),
      async (actions, replay) => {
        const output = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
        const stdout = new ReadableStream<Uint8Array>({ start: (c) => output.resolve(c) });
        const sink = await output.promise;
        const exit = Promise.withResolvers<number>();
        const typed: Array<Uint8Array> = [];
        let opens = 0;
        const terminal = new SandboxTerminal({
          async open() {
            opens++;
            return {
              stdout,
              replay,
              exitCode: exit.promise,
              write(data) {
                typed.push(data);
              },
              resize() {},
              close() {
                sink.close();
                exit.resolve(0);
              },
            };
          },
          kept: { remember() {}, expire: idle },
          onInput() {},
          onQuiet: idle,
          keepAlive: idle,
        });
        const history = [...replay];
        const expectedInput: Array<Uint8Array> = [];
        const attach = async () => {
          const viewer = socket();
          const attachment = terminal.attach(viewer, size);
          await attachment.shown;
          const expected: Array<string | Uint8Array> = [
            '{"type":"attached"}',
            ...history,
            '{"type":"live"}',
          ];
          return { viewer, attachment, expected, replaced: false };
        };
        const viewers = [await attach()];
        let active = viewers.at(-1);
        try {
          for (const { kind, index, bytes } of actions) {
            const target = viewers[index % viewers.length];
            if (kind === "open") {
              if (active) {
                active.replaced = true;
                active.expected.push('{"type":"elsewhere"}');
              }
              active = await attach();
              viewers.push(active);
            } else if (kind === "leave") {
              target?.attachment.leave();
              if (target === active) {
                active = undefined;
              }
            } else if (kind === "type") {
              target?.attachment.receive(bytes.slice().buffer);
              if (target === active) {
                expectedInput.push(bytes);
              }
            } else {
              sink.enqueue(bytes);
              history.push(bytes);
              active?.expected.push(bytes);
              await setImmediate();
            }
          }
          expect(opens).toBe(1);
          expect(typed).toEqual(expectedInput);
          for (const { viewer, expected, replaced } of viewers) {
            expect(viewer.sent).toEqual(expected);
            expect(viewer.closed).toEqual(replaced ? [TERMINAL_CLOSED.elsewhere] : []);
          }
        } finally {
          terminal.end();
          await setImmediate();
        }
      },
    ),
  );
});
