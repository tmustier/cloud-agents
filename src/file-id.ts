/** An id that the same file of the same agent always has, in the form of a random one. */
export async function sameFileId(
  agent: string,
  { name, bytes }: { name: string; bytes: Uint8Array },
): Promise<string> {
  const named = new TextEncoder().encode(`${JSON.stringify([agent, name])}\n`);
  const whole = new Uint8Array(named.length + bytes.length);
  whole.set(named);
  whole.set(bytes, named.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", whole));
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
