import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createLocalJWKSet, jwtVerify } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { webRefusal, webRequest } from "../src/web.ts";
import {
  fromBase64Url,
  makePushKeys,
  parsePushDevice,
  pushedBy,
  pushedWords,
  pushRequest,
  sealed,
  signedBy,
  toBase64Url,
} from "../src/web-push.ts";

/** RFC 8291, section 5 and appendix A. */
const RFC = {
  text: "When I grow up, I want to be a watermelon",
  ours: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ourScalar: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  theirs: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  shared: "BTBZMqHH6r4Tts7J_aSIgg",
  header:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  cipher: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

const bytes = (text: string) => fromBase64Url(text) ?? new Uint8Array();

const device = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: RFC.theirs,
  auth: RFC.shared,
};

describe("a push message", () => {
  it("is sealed as RFC 8291's example is", async () => {
    const point = bytes(RFC.ours);
    const jwk = {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(point.slice(1, 33)),
      y: toBase64Url(point.slice(33)),
    };
    const curve = { name: "ECDH", namedCurve: "P-256" };
    const keys = {
      publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: RFC.ourScalar }, curve, true, [
        "deriveBits",
      ]),
    };
    const made = await sealed(RFC.text, device, { salt: bytes(RFC.salt), keys });
    const header = bytes(RFC.header).length;
    expect(toBase64Url(made.slice(0, header))).toBe(RFC.header);
    expect(toBase64Url(made.slice(header))).toBe(RFC.cipher);
  });

  it("differs each time, and says who sends it in a way the push service can check", async () => {
    const keys = await makePushKeys();
    const now = Date.parse("2026-12-26T12:00:00Z");
    const request = await pushRequest(device, "Hello", keys, "https://agents.example", now);
    const again = await pushRequest(device, "Hello", keys, "https://agents.example", now);
    expect(toBase64Url(await request.arrayBuffer())).not.toBe(
      toBase64Url(await again.arrayBuffer()),
    );
    expect(request.headers.get("content-encoding")).toBe("aes128gcm");
    expect(Number(request.headers.get("ttl"))).toBeGreaterThan(0);

    const said = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(request.headers.get("authorization") ?? "");
    expect(said?.[2]).toBe(keys.publicKey);
    const point = bytes(keys.publicKey);
    const known = createLocalJWKSet({
      keys: [
        {
          kty: "EC",
          crv: "P-256",
          alg: "ES256",
          x: toBase64Url(point.slice(1, 33)),
          y: toBase64Url(point.slice(33)),
        },
      ],
    });
    const { payload } = await jwtVerify(said?.[1] ?? "", known, {
      audience: "https://fcm.googleapis.com",
      currentDate: new Date(now),
    });
    expect(payload.sub).toBe("https://agents.example");
    expect((payload.exp ?? 0) - now / 1000).toBeLessThanOrEqual(86_400);
    expect(await signedBy(keys, device.endpoint, "https://agents.example", now)).toContain(
      "vapid t=",
    );
  });
});

describe("a browser's subscription", () => {
  it("is taken only at a push service, with a key and a secret of the right size", () => {
    expect(parsePushDevice(device)).toEqual(device);
    expect(
      parsePushDevice({ ...device, endpoint: "https://web.push.apple.com/QGu" })?.endpoint,
    ).toContain("apple");
    for (const endpoint of [
      "https://example.com/fcm.googleapis.com",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://push.apple.com.example.org/x",
      "not an address",
    ]) {
      expect(parsePushDevice({ ...device, endpoint })).toBeUndefined();
    }
    expect(parsePushDevice({ ...device, p256dh: RFC.shared })).toBeUndefined();
    expect(parsePushDevice({ ...device, auth: "c2hvcnQ" })).toBeUndefined();
    expect(parsePushDevice({ endpoint: device.endpoint })).toBeUndefined();
  });

  it("is dropped when its push service says it is gone, and tried again after a passing error", () => {
    expect(pushedBy(201)).toBe("delivered");
    expect(pushedBy(410)).toBe("gone");
    expect(pushedBy(404)).toBe("gone");
    expect(pushedBy(429)).toBe("failed");
    expect(pushedBy(503)).toBe("failed");
    expect(pushedBy(403)).toBe("refused");
  });
});

describe("what a notification says", () => {
  it("keeps the main point of an alert and the reason for a failure", () => {
    expect(pushedWords("Flights cancelled.\n\nChecking alternatives.", "message")).toBe(
      "Flights cancelled. Checking alternatives.",
    );
    expect(pushedWords("**Stopped**\n\nNo quota left", "message")).toBe("Stopped No quota left");
  });
  it("is the headline, or else the end of the message", () => {
    expect(pushedWords("**Asks whether to merge**\n\nA long answer.\n\nShall I merge?")).toBe(
      "Asks whether to merge",
    );
    expect(pushedWords("All done.\n\nShall I merge `main`?")).toBe("Shall I merge main?");
    expect(pushedWords("x".repeat(2000))).toHaveLength(900);
    expect(pushedWords("")).toBe("");
  });
});

const pageAsks = (method: string, path: string) =>
  webRefusal(
    new Request(`https://agents.example/api${path}`, {
      method,
      headers: { origin: "https://agents.example" },
    }),
    new URL(`https://agents.example${path}`),
  );

describe("the page's login", () => {
  it("may turn notifications on and off for a browser, and loads their service worker", () => {
    expect(webRequest(new URL("https://agents.example/notifications.js"))).toEqual({
      kind: "file",
    });
    expect(pageAsks("GET", "/push")).toBeUndefined();
    expect(pageAsks("POST", "/push")).toBeUndefined();
    expect(pageAsks("POST", "/push/remove")).toBeUndefined();
    expect(pageAsks("POST", "/push/keys")).toBe("not available here");
  });
});

type Said = { title: string; needing?: number };
type SetBadge = (count: number) => Promise<void>;
type PushEvent = { data: { json: () => Said }; waitUntil: (work: Promise<unknown>) => void };

const SERVICE_WORKER = readFileSync(
  join(import.meta.dirname, "../web/public/notifications.js"),
  "utf8",
);

/** The titles that a push with `said` shows in a browser with this `setAppBadge`, if it has one. */
async function pushed(said: Said, setAppBadge?: SetBadge): Promise<Array<string>> {
  const heard = new Map<string, (event: PushEvent) => void>();
  const shown: Array<string> = [];
  runInNewContext(SERVICE_WORKER, {
    self: {
      addEventListener: (kind: string, on: (event: PushEvent) => void) => heard.set(kind, on),
      navigator: setAppBadge === undefined ? {} : { setAppBadge },
      registration: {
        showNotification: async (title: string) => {
          shown.push(title);
        },
      },
    },
  });
  let done: Promise<unknown> | undefined;
  heard.get("push")?.({
    data: { json: () => said },
    waitUntil: (work) => {
      done = work;
    },
  });
  await done;
  return shown;
}

const refuseBadge: SetBadge = () => Promise.reject(new Error("not installed"));

describe("the page's service worker", () => {
  it("puts how many agents need their owner on the icon, and leaves it when a push doesn't say", async () => {
    const counts: Array<number> = [];
    const keep: SetBadge = async (count) => {
      counts.push(count);
    };
    await pushed({ title: "Ada", needing: 3 }, keep);
    await pushed({ title: "Ada", needing: 0 }, keep);
    await pushed({ title: "Agents" }, keep);
    expect(counts).toEqual([3, 0]);
  });

  it("notifies also where the icon takes no number", async () => {
    expect(await pushed({ title: "Ada", needing: 3 })).toEqual(["Ada"]);
    expect(await pushed({ title: "Ada", needing: 3 }, refuseBadge)).toEqual(["Ada"]);
  });
});
