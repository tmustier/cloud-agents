import { isSameRepo } from "./secrets";

/** A throwaway copy of this Worker, deployed to try a change with real agents. */
export type TestCopy = { worker: string; token: string };

/** Whether `repo` matches the configured service repository (`SERVICE_REPO`). */
export const isServiceRepo = (repo: string | undefined, serviceRepo: string | undefined): boolean =>
  repo !== undefined &&
  serviceRepo !== undefined &&
  serviceRepo.trim() !== "" &&
  isSameRepo(repo, serviceRepo.trim());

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

export async function putTestLogin(url: URL, token: string, body: string): Promise<Response> {
  // agent-default (not a user rule): 2026-12-29 — new workers.dev routes can take a minute to reach every edge.
  const delays = [2000, 5000, 15_000, 30_000];
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
    });
    const delay = delays[attempt];
    if (delay === undefined || (response.status !== 404 && response.status < 500)) {
      return response;
    }
    await response.body?.cancel();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delay);
    });
  }
}
