import { relayEnds } from "../clients/pi-roam/cloud/test/relay-ends.ts";
import { expect, it } from "vite-plus/test";
import { configurePi, context, piHost } from "../clients/pi-roam/cloud/test/property-host.ts";
import { relay } from "../clients/pi-roam/cloud/socket-relay.ts";
import { fc } from "./property.ts";

const packet = fc.record({
  data: fc.oneof(fc.string({ unit: "grapheme" }), fc.constant("\uFEFFhello"), fc.uint8Array()),
  split: fc.option(fc.nat(10)),
});
const frames = fc.array(packet, { maxLength: 3 });
const exchange = fc.record({
  agent: fc.uuid(),
  channel: fc.constantFrom("stream", "control"),
  viewer: fc.boolean(),
  early: frames,
  connecting: frames,
  live: frames,
  close: fc.oneof(fc.constantFrom(1000, 1005, 1006, 1015), fc.integer({ min: 3000, max: 4999 })),
});

function ends() {
  const ends = relayEnds();
  function forward(packets: Array<{ data: string | Uint8Array; split: number | null }>) {
    for (const { data, split } of packets) {
      const bytes = Buffer.from(typeof data === "string" ? new TextEncoder().encode(data) : data);
      ends.page.emit(
        "message",
        split === null
          ? Uint8Array.from(bytes).buffer
          : split === 0
            ? bytes
            : [bytes.subarray(0, split), bytes.subarray(split)],
        typeof data !== "string",
      );
    }
  }
  return { ...ends, forward };
}

it("Pi forwards desktop frames once in order, including fragments queued before open, only for users with access", async () => {
  const pi = await piHost(async () => Response.json({ agents: [], approvals: [] }));
  try {
    const { admin, connection } = await configurePi(pi);
    const reader = await pi.person("Lee");
    await pi.role(pi.pi, connection, { kind: "person", person: reader.person }, "viewer");
    await fc.assert(
      fc.asyncProperty(
        exchange,
        async ({ agent, channel, viewer, early, connecting, live, close }) => {
          const { page, upstream, asked, connect, forward } = ends();
          await pi.host.root(
            async (ctx) => {
              const pending = relay(
                page,
                { params: { workspace: pi.pi, connection, agent, channel } },
                ctx,
                connect,
              );
              forward(early);
              await pending;
              if (viewer) {
                expect(page.closed).toBe(4403);
                expect(asked).toEqual([]);
                return;
              }
              expect(asked).toEqual([
                `wss://worker.example/agents/${agent}/desktop/${channel}?resume=1 test-token`,
              ]);
              forward(connecting);
              expect(upstream.sent).toEqual([]);
              upstream.readyState = 1;
              upstream.dispatchEvent(new Event("open"));
              forward(live);
              expect(upstream.sent).toEqual(
                [...early, ...connecting, ...live].map((frame) => frame.data),
              );
              const replies = live.map(({ data }) =>
                typeof data === "string" ? data : data.buffer,
              );
              for (const data of replies) {
                upstream.dispatchEvent(new MessageEvent("message", { data }));
              }
              upstream.dispatchEvent(new CloseEvent("close", { code: close }));
              upstream.dispatchEvent(new MessageEvent("message", { data: "late" }));
              expect(page.sent).toEqual(replies);
              expect(upstream.closed).toBe(true);
              expect(page.closed).toBe(close < 3000 ? 1012 : close);
            },
            context,
            { principal: viewer ? reader : admin },
          );
        },
      ),
    );
  } finally {
    await pi.close();
  }
});
