import { expect, it, vi } from "vite-plus/test";
import { agentPage, deliverToOwner, slackPerson, tellOwner } from "../src/owner-message.ts";
import type { Delivery, Notified } from "../src/owner-message.ts";
import { slackPostMessage } from "../src/slack.ts";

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

it("writes to a person, never to a channel or someone disabled", async () => {
  expect(slackPerson({ slackUserId: "U1" })).toBe("U1");
  expect(slackPerson({ slackUserId: "U1", disabledAt: 5 })).toBeUndefined();
  expect(slackPerson({ slackUserId: "" })).toBeUndefined();
  expect(slackPerson(undefined)).toBeUndefined();
  const fetched = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetched);
  try {
    const user = slackPerson({ slackUserId: "C0GENERAL" }) ?? "";
    const message = parts(() => slackPostMessage({ botToken: "t", user, text: "private" }));
    expect(await deliverToOwner(message)).toMatchObject({ kind: "unavailable" });
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("tries again after an HTTP error, whatever its body says", async () => {
  for (const [status, kind] of [
    [503, "failed"],
    [429, "failed"],
    [200, "unavailable"],
  ] as const) {
    for (const body of [{ message: "upstream" }, { ok: false, error: "invalid_auth" }]) {
      vi.stubGlobal("fetch", async () => Response.json(body, { status }));
      try {
        const message = parts(() => slackPostMessage({ botToken: "t", user: "U1", text: "hi" }));
        expect(await deliverToOwner(message)).toMatchObject({ kind });
      } finally {
        vi.unstubAllGlobals();
      }
    }
  }
});

it("links to the page only for the owner it can sign in", () => {
  const primary = { domain: "agents.example", isPrimary: true, agentId: "a1" };
  expect(agentPage(primary)).toBe("https://agents.example/a/a1");
  expect(agentPage({ ...primary, isPrimary: false })).toBeUndefined();
  expect(agentPage({ ...primary, domain: "" })).toBeUndefined();
});

const told = async (notified: Notified, inSlack: Delivery) => {
  let asked = 0;
  const result = await tellOwner({
    notify: async () => notified,
    slack: async () => {
      asked += 1;
      return inSlack;
    },
  });
  return { ...result, asked };
};
const delivered: Delivery = { kind: "delivered" };
const missing: Delivery = { kind: "unavailable", why: "No Slack" };
const lost: Delivery = { kind: "failed", why: "Slack did not answer" };

it("leaves Slack quiet when a signed-in device took all of it", async () => {
  expect(await told({ kind: "delivered", inFull: true }, delivered)).toEqual({
    delivery: delivered,
    inSlack: false,
    asked: 0,
  });
});

it("tells Slack too when only a device whose sign-in ended took the hint", async () => {
  expect(await told({ kind: "delivered", inFull: false }, delivered)).toEqual({
    delivery: delivered,
    inSlack: true,
    asked: 1,
  });
  expect(await told({ kind: "delivered", inFull: false }, lost)).toMatchObject({
    delivery: delivered,
    inSlack: false,
  });
});

it("falls back on Slack when no device took it, and says which failure is worth another try", async () => {
  const none: Notified = { kind: "unavailable", why: "No device", inFull: false };
  const down: Notified = { kind: "failed", why: "No answer", inFull: false };
  expect(await told(none, delivered)).toMatchObject({ delivery: delivered, inSlack: true });
  expect(await told(down, missing)).toMatchObject({ delivery: { kind: "failed" } });
  expect(await told(none, lost)).toMatchObject({
    delivery: { kind: "failed", why: "Slack did not answer; No device" },
    inSlack: false,
  });
  expect(await told(none, missing)).toMatchObject({
    delivery: { kind: "unavailable", why: "No Slack; No device" },
  });
});
