import type { api } from "./api.ts";

export type StartBody = Parameters<typeof api.start>[0];

export async function startWith(
  { requestId: _, draftRevision, ...settings }: StartBody,
  key: string,
  files: Array<string>,
): Promise<StartBody> {
  const input = { ...settings, files };
  if (!settings.sendsDraft) {
    return { ...input, requestId: key };
  }
  const bytes = new TextEncoder().encode(JSON.stringify(input));
  const signature = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join(".");
  return {
    ...input,
    requestId: `new:${key}:${signature}`,
    ...(draftRevision !== undefined && { draftRevision }),
  };
}
