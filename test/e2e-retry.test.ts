import { expect, it } from "vite-plus/test";
import { retryPlatformError } from "./e2e-retry.ts";

it("retries a Cloudflare failure configuring a named job, not starting a run or an application error", () => {
  const path = "/jobs/retry-mya410m9";
  const error = "internal error; reference = 32i6ru5e8lou1889tqagvpeh";
  expect(retryPlatformError("PUT", path, false, 500, error)).toBe(true);
  expect(retryPlatformError("POST", `${path}/run`, false, 500, error)).toBe(false);
  expect(retryPlatformError("PUT", path, false, 500, "configuration failed")).toBe(false);
});
