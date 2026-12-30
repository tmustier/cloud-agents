import { expect, it, vi } from "vite-plus/test";
import { EntryView } from "../src/entry-view";

it("reads once per transcript revision, including overlapping readers and changes during reads", async () => {
  const stale = Promise.withResolvers<number>();
  const read = vi.fn(async () => 2).mockReturnValueOnce(stale.promise);
  const view = new EntryView(read);
  const first = view.get();
  expect(view.get()).toBe(first);
  view.clear();
  expect(await view.get()).toBe(2);
  stale.reject(new Error("Harness closed"));
  await expect(first).rejects.toThrow("Harness closed");
  expect(await view.get()).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);
  view.clear();
  read.mockRejectedValueOnce(new Error("Not available"));
  await expect(view.get()).rejects.toThrow("Not available");
  expect(await view.get()).toBe(2);
  expect(read).toHaveBeenCalledTimes(4);
});
