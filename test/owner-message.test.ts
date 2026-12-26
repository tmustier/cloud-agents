import { expect, it, vi } from "vite-plus/test";
import { deliverToOwner } from "../src/owner-message.ts";

const SENT = { ok: true, channel: "D1", ts: "1.2" };

function parts(post: Parameters<typeof deliverToOwner>[0]["post"]) {
  return { post: vi.fn(post), keep: vi.fn(), register: vi.fn(async () => {}) };
}

it("tries again what Slack refuses for now, and nothing it refuses for good", async () => {
  const outcomes = {
    ratelimited: "failed",
    internal_error: "failed",
    "HTTP 503": "failed",
    invalid_auth: "unavailable",
    channel_not_found: "unavailable",
  };
  for (const [error, kind] of Object.entries(outcomes)) {
    const message = parts(async () => ({ ok: false, error }));
    expect(await deliverToOwner(message)).toMatchObject({ kind });
    expect(message.keep).not.toHaveBeenCalled();
  }
  const lost = parts(() => Promise.reject(new Error("connection lost")));
  expect(await deliverToOwner(lost)).toMatchObject({ kind: "failed" });
  const missing = parts(async () => undefined);
  expect(await deliverToOwner(missing)).toMatchObject({ kind: "unavailable" });
});

it("keeps a message that was sent, also when registering its thread fails, and sends it once", async () => {
  const message = parts(async () => SENT);
  message.register.mockRejectedValue(new Error("directory is away"));
  expect(await deliverToOwner(message)).toEqual({ kind: "delivered" });
  expect(message.post).toHaveBeenCalledTimes(1);
  expect(message.keep).toHaveBeenCalledExactlyOnceWith(SENT);
  expect(message.register.mock.calls.length).toBeGreaterThan(1);
});
