import { describe, expect, it } from "vite-plus/test";
import { leavesUntouched } from "../src/egress-policy.ts";
import { FRAME_BYTES, WINDOW } from "../src/network.ts";
import { relayTunnel } from "../src/worker-tunnel.ts";

function tunnel(opened: Promise<unknown> = Promise.resolve()) {
  const sent: Array<string | Uint8Array> = [];
  const fromRemote = new TransformStream<Uint8Array, Uint8Array>();
  const written: Array<Uint8Array> = [];
  const ended: Array<[number, number]> = [];
  const closed = { proxy: false, socket: false };
  const { received, stop } = relayTunnel(
    {
      send: (data) => void sent.push(typeof data === "string" ? data : data.slice()),
      close: () => {
        closed.proxy = true;
      },
    },
    {
      opened,
      readable: fromRemote.readable,
      writable: new WritableStream({ write: (chunk) => void written.push(chunk) }),
      close: async () => {
        closed.socket = true;
      },
    },
    (status, bytes) => ended.push([status, bytes]),
  );
  return {
    sent,
    frames: () => sent.filter((data) => typeof data !== "string"),
    says: received,
    leaves: stop,
    remote: fromRemote.writable.getWriter(),
    written,
    ended,
    closed,
  };
}

const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });

describe("a tunnel from the Worker", () => {
  it("carries only the Antigravity CLI's own hosts, on the usual port", () => {
    expect(leavesUntouched("daily-cloudcode-pa.googleapis.com", 443)).toBe(true);
    expect(leavesUntouched("OAuth2.googleapis.com.", 443)).toBe(true);
    expect(leavesUntouched("play.googleapis.com", 443)).toBe(true);
    expect(leavesUntouched("oauth2.googleapis.com", 8443)).toBe(false);
    expect(leavesUntouched("storage.googleapis.com", 443)).toBe(false);
    expect(leavesUntouched("evil-oauth2.googleapis.com", 443)).toBe(false);
  });

  it("sends what the remote says in frames, no more than the proxy gave credit for", async () => {
    const { sent, frames, says, remote, ended, closed } = tunnel();
    await settle();
    expect(sent).toEqual([
      JSON.stringify({ status: 200, window: WINDOW, frameBytes: FRAME_BYTES }),
    ]);
    void remote.write(new Uint8Array(FRAME_BYTES * (WINDOW + 2) + 1));
    await settle();
    expect(frames()).toHaveLength(WINDOW);
    for (let i = 0; i < 3; i++) {
      says("credit");
      await settle();
    }
    expect(frames().map((frame) => frame.length)).toEqual([
      ...Array.from({ length: WINDOW + 2 }, () => FRAME_BYTES),
      1,
    ]);
    await remote.close();
    await settle();
    expect(ended).toEqual([[200, FRAME_BYTES * (WINDOW + 2) + 1]]);
    expect(closed).toEqual({ proxy: true, socket: true });
  });

  it("writes what the proxy sends in order and gives a credit for each frame", async () => {
    const { sent, says, leaves, written, ended, closed } = tunnel();
    await settle();
    says(new Uint8Array([1, 2]).buffer);
    says(new Uint8Array([3]).buffer);
    await settle();
    expect(written.map((chunk) => [...chunk])).toEqual([[1, 2], [3]]);
    expect(sent.slice(1)).toEqual(["credit", "credit"]);
    leaves();
    expect(ended).toEqual([[200, 3]]);
    expect(closed).toEqual({ proxy: false, socket: true });
  });

  it("refuses a proxy when the remote can't be reached, or when it sends before being told to", async () => {
    const unreachable = tunnel(Promise.reject(new Error("refused")));
    await settle();
    expect(unreachable.sent).toEqual([JSON.stringify({ status: 502 })]);
    expect(unreachable.ended).toEqual([[502, 0]]);

    const { promise: never } = Promise.withResolvers();
    const early = tunnel(never);
    early.says(new Uint8Array([1]).buffer);
    expect(early.sent).toEqual([JSON.stringify({ status: 502 })]);
    expect(early.written).toEqual([]);
  });
});
