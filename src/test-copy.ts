export const TEST_FILES = "cloud-agents-test-files";
export const TEST_KB = "cloud-agents-test-kb";

/** A throwaway copy of this Worker, deployed to try a change with real agents. */
export type TestCopy = { worker: string; token: string };

export type LendResult = { ok: true; expires: number } | { ok: false; error: string };

const COPY_NAME = /^cloud-agents-test-[a-z0-9][a-z0-9-]{0,30}$/;

export function isTestCopyName(name: unknown): name is string {
  return typeof name === "string" && COPY_NAME.test(name);
}

export function parseTestCopy(worker: string, body: unknown): TestCopy | undefined {
  if (!COPY_NAME.test(worker) || typeof body !== "object" || body === null) {
    return undefined;
  }
  const token = "token" in body ? body.token : undefined;
  return typeof token === "string" && token !== "" ? { worker, token } : undefined;
}
