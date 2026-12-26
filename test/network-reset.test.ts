import { expect, it, vi } from "vite-plus/test";
import { networkReset, resetConnections } from "../src/network-reset";

const home = {
  id: "home",
  owner: "me",
  name: "Home",
  online: true,
  capabilities: ["connect"],
  createdAt: 1,
};

it("resets the browser despite a runner failure and retries the pending reset on the same setting", async () => {
  const resetBrowser = vi.fn(async () => {});
  const close = vi.fn(async (_runner: string) => {}).mockRejectedValueOnce(new Error("RPC failed"));
  const confirm = vi.fn(async (_id: string) => {});
  const pending = networkReset("on", "off", undefined, [home]);
  await expect(resetConnections(pending, resetBrowser, close, confirm)).rejects.toThrow(
    "RPC failed",
  );
  expect(resetBrowser).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
  const retry = networkReset("off", "off", pending, []);
  await resetConnections(retry, resetBrowser, close, confirm);
  expect(close.mock.calls).toEqual([["home"], ["home"]]);
  expect(resetBrowser).toHaveBeenCalledTimes(2);
  expect(confirm.mock.calls).toEqual([[pending?.id]]);
});

it("leaves pooled connections alone when reapplying a settled route", async () => {
  const resetBrowser = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const confirm = vi.fn(async () => {});
  for (const route of ["off", "on", "runner:home"] as const) {
    await resetConnections(
      networkReset(route, route, undefined, [home]),
      resetBrowser,
      close,
      confirm,
    );
  }
  expect(resetBrowser).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it("keeps unfinished runner cleanup across a newer route change", () => {
  const first = networkReset("on", "off", undefined, [home]);
  const next = networkReset("off", "runner:home", first, []);
  expect(next?.id).not.toBe(first?.id);
  expect(next?.runners).toEqual(["home"]);
});
