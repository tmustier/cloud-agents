import { setImmediate } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { FRAME_BYTES, WINDOW } from "../src/network.ts";
import { fixture, ready, start, frame } from "./guest-tunnel-fixture.ts";
import { tunnel } from "./worker-tunnel-fixture.ts";
import { fc } from "./property.ts";

const chunks = fc.array(fc.uint8Array({ minLength: 1 }), { minLength: 1, maxLength: WINDOW });

it("a Worker tunnel carries ordered bytes, gives credit once and ignores late proxy frames after the first stop", async () => {
  await fc.assert(
    fc.asyncProperty(
      chunks,
      chunks,
      fc.boolean(),
      fc.boolean(),
      async (up, down, invalid, remoteFirst) => {
        const io = tunnel();
        await setImmediate();
        for (const bytes of up) {
          io.says(bytes.slice().buffer);
        }
        for (const bytes of down) {
          await io.remote.write(bytes);
        }
        await setImmediate();
        expect(io.frames()).toEqual(down);
        expect(io.sent.filter((data) => data === "credit")).toHaveLength(up.length);
        if (remoteFirst) {
          await io.remote.close();
        } else if (invalid) {
          io.says(new ArrayBuffer(FRAME_BYTES + 1));
        } else {
          io.leaves();
        }
        await setImmediate();
        io.leaves();
        for (const bytes of up) {
          io.says(bytes.slice().buffer);
        }
        await setImmediate();
        expect(io.written).toEqual(up);
        expect(io.ended).toEqual([[200, Buffer.concat([...up, ...down]).length]]);
      },
    ),
  );
});

it("guest requests keep their own uploads and replies across any wire splits, interleaving and sibling cancellation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(fc.integer({ min: 1, max: 0xff_ff_ff_ff }), { minLength: 2, maxLength: 5 }),
      fc.array(fc.tuple(fc.nat(4), fc.uint8Array())),
      fc.array(fc.integer({ min: 1, max: 80 })),
      fc.boolean(),
      async (ids, parts, sizes, cancel) => {
        const io = fixture(
          async (request) =>
            new Response(
              Buffer.concat([
                Buffer.from(new URL(request.url).pathname),
                Buffer.from(await request.arrayBuffer()),
              ]),
            ),
        );
        const wire = [ready, ...ids.map((id) => start(id, { method: "POST", body: true }))];
        const bodies = new Map(ids.map((id) => [id, [Buffer.from(`/${id}`)]]));
        for (const [index, bytes] of parts) {
          const id = ids[index % ids.length];
          if (id === undefined) {
            throw new Error("Missing id");
          }
          const data = Buffer.from(bytes);
          wire.push(frame(id, "D", data));
          bodies.get(id)?.push(data);
        }
        const cancelled = cancel ? ids[0] : undefined;
        for (const id of ids) {
          wire.push(frame(id, id === cancelled ? "X" : "E"));
        }
        const raw = Buffer.concat(wire);
        let offset = 0;
        for (const size of sizes) {
          await io.guest.write(raw.subarray(offset, offset + size));
          offset += size;
        }
        await io.guest.write(raw.subarray(offset));
        await io.ready;
        for (const id of ids) {
          if (id !== cancelled) {
            await io.wait(id, "E");
          }
        }
        await io.close();
        for (const [id, body] of bodies) {
          const replies = io.messages.filter((m) => m.id === id);
          if (id === cancelled) {
            expect(replies).toEqual([]);
          } else {
            expect(replies.map((m) => m.type)).toEqual(["H", "D", "E"]);
            expect(replies[1]?.data).toEqual(Buffer.concat(body));
          }
        }
      },
    ),
  );
});
