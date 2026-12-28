/**
 * Web Push: a message only one browser can read (RFC 8291), from a sender its push service can tell from others
 * (RFC 8292).
 */

import type { JsonObject } from "@earendil-works/pi-durable";

/** What a browser gives the page when it subscribes. */
export type PushDevice = { endpoint: string; p256dh: string; auth: string };

/** `publicKey` is what browsers subscribe with; `privateKey` signs what is sent to them. */
export type PushKeys = { publicKey: string; privateKey: JsonWebKey };

/** How a push service took a message; `gone` when the browser no longer subscribes. */
export type Pushed = "delivered" | "gone" | "refused" | "failed";

/** The push services of Chrome, Safari, Firefox and Edge. Anything else is not a browser's subscription. */
const SERVICES = [
  /^fcm\.googleapis\.com$/,
  /^[\w-]+\.push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[\w-]+\.notify\.windows\.com$/,
];

const CURVE = { name: "ECDH", namedCurve: "P-256" };
const SIGNING = { name: "ECDSA", namedCurve: "P-256" };
// agent-default (not a user rule): 2026-12-26 — how long a push service keeps a message for a phone that is off.
const KEPT_SECONDS = 86_400;
// agent-default (not a user rule): 2026-12-26 — RFC 8292 allows a day at most.
const SIGNED_SECONDS = 12 * 3600;
/** RFC 8188's record size, which one message stays under. */
const RECORD = 4096;
// agent-default (not a user rule): 2026-12-26 — keeps a message well inside one record, whatever its letters.
export const MOST_PUSHED = 900;

const utf8 = (text: string) => new TextEncoder().encode(text);

function joined(...parts: Array<Uint8Array>): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const text = String.fromCodePoint(...new Uint8Array(bytes));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Undefined for what is not base64url. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[\w-]*$/.test(text)) {
    return undefined;
  }
  try {
    const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(plain, (letter) => letter.codePointAt(0) ?? 0);
  } catch {
    return undefined;
  }
}

async function pairOf(algorithm: typeof CURVE, uses: Array<string>): Promise<CryptoKeyPair> {
  const made = await crypto.subtle.generateKey(algorithm, true, uses);
  if (!("privateKey" in made)) {
    throw new Error("Expected a pair of keys");
  }
  return made;
}

async function pointOf(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  const raw = await crypto.subtle.exportKey("raw", key);
  if (!("byteLength" in raw)) {
    throw new Error("Expected the key's bytes");
  }
  return new Uint8Array(raw);
}

/** A browser's subscription as the page sent it, if it is one at a known push service. */
export function parsePushDevice(body: JsonObject): PushDevice | undefined {
  const { endpoint, p256dh, auth } = body;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") {
    return undefined;
  }
  if (!URL.canParse(endpoint)) {
    return undefined;
  }
  const { protocol, hostname, port } = new URL(endpoint);
  const point = fromBase64Url(p256dh);
  return protocol === "https:" &&
    port === "" &&
    SERVICES.some((service) => service.test(hostname)) &&
    point?.length === 65 &&
    point[0] === 4 &&
    fromBase64Url(auth)?.length === 16
    ? { endpoint, p256dh, auth }
    : undefined;
}

export async function makePushKeys(): Promise<PushKeys> {
  const pair = await pairOf(SIGNING, ["sign", "verify"]);
  const privateKey = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (!("kty" in privateKey)) {
    throw new Error("Expected a key in JSON");
  }
  return { publicKey: toBase64Url(await pointOf(pair.publicKey)), privateKey };
}

async function derived(
  from: ArrayBuffer | Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", from, "HKDF", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8);
}

/** `text` as only `device` can read it. `using` fixes what is otherwise made anew for each message. */
export async function sealed(
  text: string,
  device: PushDevice,
  using?: { salt: Uint8Array<ArrayBuffer>; keys: CryptoKeyPair },
): Promise<Uint8Array<ArrayBuffer>> {
  const theirs = fromBase64Url(device.p256dh);
  const secret = fromBase64Url(device.auth);
  if (theirs === undefined || secret === undefined) {
    throw new Error("Not a browser's subscription");
  }
  const salt = using?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const keys = using?.keys ?? (await pairOf(CURVE, ["deriveBits"]));
  const ours = await pointOf(keys.publicKey);
  // Workers' types call this field `$public`; the runtime and every browser take `public`.
  const exchange = {
    name: "ECDH",
    public: await crypto.subtle.importKey("raw", theirs, CURVE, false, []),
  };
  const shared = await crypto.subtle.deriveBits(exchange, keys.privateKey, 256);
  const input = await derived(shared, secret, joined(utf8("WebPush: info\0"), theirs, ours), 32);
  const key = await derived(input, salt, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await derived(input, salt, utf8("Content-Encoding: nonce\0"), 12);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
    joined(utf8(text), Uint8Array.of(2)),
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD);
  return joined(salt, size, Uint8Array.of(ours.length), ours, new Uint8Array(cipher));
}

/** Tells `endpoint`'s push service who sends: `subject` is where it can reach them, a `mailto:` or `https:` address. */
export async function signedBy(
  keys: PushKeys,
  endpoint: string,
  subject: string,
  now: number,
): Promise<string> {
  const part = (value: JsonObject) => toBase64Url(utf8(JSON.stringify(value)));
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + SIGNED_SECONDS,
    sub: subject,
  };
  const said = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateKey, SIGNING, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(said));
  return `vapid t=${said}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

/** The request that has `device`'s push service hand it `text`. */
export async function pushRequest(
  device: PushDevice,
  text: string,
  keys: PushKeys,
  subject: string,
  now: number,
): Promise<Request> {
  return new Request(device.endpoint, {
    method: "POST",
    headers: {
      authorization: await signedBy(keys, device.endpoint, subject, now),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(KEPT_SECONDS),
      urgency: "high",
    },
    body: await sealed(text, device),
  });
}

/** What a push service's answer means for the message and for the subscription. */
export function pushedBy(status: number): Pushed {
  if (status >= 200 && status < 300) {
    return "delivered";
  }
  if (status === 404 || status === 410) {
    return "gone";
  }
  return status === 429 || status >= 500 ? "failed" : "refused";
}

/** A question usually ends the answer. Direct alerts lead with the main point; failures include the reason below it. */
export function pushedWords(text: string, kind: "outcome" | "message" = "outcome"): string {
  const parts = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const headline = /^\*\*(.+)\*\*$/s.exec(parts[0] ?? "")?.[1];
  const words = (kind === "message" ? parts.join(" ") : (headline ?? parts.at(-1) ?? ""))
    .replaceAll(/\*\*|`/g, "")
    .replaceAll(/\s+/g, " ");
  return words.length > MOST_PUSHED ? `${words.slice(0, MOST_PUSHED - 1)}…` : words;
}
