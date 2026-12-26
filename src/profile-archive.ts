// agent-default (not a user rule): 2026-12-26 — authenticate one MiB at a time, not the whole archive in Worker memory.
const CHUNK = 1024 * 1024;
const TAG = 16;
const encoder = new TextEncoder();

export const PROFILES_DISABLED =
  "Chrome profiles are disabled. Set PROFILE_KEY to 32 random bytes in hex.";

export function profilesEnabled(secret: string | undefined): secret is string {
  return secret !== undefined && /^[0-9a-f]{64}$/i.test(secret);
}

export function archiveSize(size: number): number {
  return size + Math.ceil(size / CHUNK) * TAG;
}

/** Each save gets a new AES-GCM key; the nonce is the frame number under that key. */
export async function profileArchive(
  mode: "encrypt" | "decrypt",
  secret: string | undefined,
  owner: string,
  profileId: string,
  salt: string | undefined,
  encryptedSize: number,
  body: ReadableStream<unknown>,
): Promise<ReadableStream<Uint8Array>> {
  if (!profilesEnabled(secret)) {
    throw new Error(PROFILES_DISABLED);
  }
  if (!salt || !Number.isSafeInteger(encryptedSize) || encryptedSize <= TAG) {
    throw new Error("Invalid encrypted profile archive");
  }
  const root = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret.toLowerCase()),
    "HKDF",
    false,
    ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(salt),
      info: encoder.encode("chrome-profile-v1"),
    },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    [mode],
  );
  const additionalData = encoder.encode(JSON.stringify([owner, profileId, encryptedSize]));
  const reader = body.getReader();
  let pending: Uint8Array = new Uint8Array();
  let remaining = encryptedSize;
  let index = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const size = Math.min(remaining, CHUNK + TAG);
        if (size <= TAG) {
          throw new Error("Invalid encrypted profile frame");
        }
        const frame = new Uint8Array(mode === "encrypt" ? size - TAG : size);
        for (let offset = 0; offset < frame.length;) {
          if (!pending.length) {
            const next = await reader.read();
            if (next.done || !ArrayBuffer.isView(next.value)) {
              throw new Error("Incomplete profile archive");
            }
            pending = new Uint8Array(
              next.value.buffer,
              next.value.byteOffset,
              next.value.byteLength,
            );
          }
          const piece = pending.subarray(0, frame.length - offset);
          frame.set(piece, offset);
          pending = pending.subarray(piece.length);
          offset += piece.length;
        }
        const iv = new Uint8Array(12);
        new DataView(iv.buffer).setBigUint64(4, BigInt(index++));
        const result = await crypto.subtle[mode](
          { name: "AES-GCM", iv, additionalData },
          key,
          frame,
        );
        remaining -= size;
        if (!remaining && (pending.length || !(await reader.read()).done)) {
          throw new Error("Unexpected profile archive length");
        }
        controller.enqueue(new Uint8Array(result));
        if (!remaining) {
          controller.close();
        }
      } catch (error) {
        controller.error(error);
        await reader.cancel(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
