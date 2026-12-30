// RFC 6455 §§5.5 and 5.5.1: a 125-byte control frame includes a two-byte close code.
const CLOSE_REASON_BYTES = 123;

export function closeReason(text: string): string {
  const bytes = new TextEncoder().encode(text).subarray(0, CLOSE_REASON_BYTES);
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes, {
    stream: true,
  });
}
