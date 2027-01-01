import type { api } from "./api.ts";

export type StartBody = Parameters<typeof api.start>[0];

/**
 * `body` with the files it brings. What is sent from the box has a request ID over the task and all its settings, so
 * that the same task tried again starts one agent, and a changed one another.
 */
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
