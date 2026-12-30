import { afterEach, expect, it, vi } from "vite-plus/test";
import { followFrames, onReaderInput } from "./frames.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps a menu leaving and returning in frame order even when observer delivery is late", () => {
  const frames: Array<FrameRequestCallback> = [];
  vi.stubGlobal("window", {
    requestAnimationFrame: (frame: FrameRequestCallback) => frames.push(frame),
    document: { querySelectorAll: () => ["menu"] },
  });
  const records: Array<{ boundingClientRect: { x: number } }> = [];
  let deliver: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(report: (entries: typeof records) => void) {
        deliver = () => report(this.takeRecords());
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        return records.splice(0);
      }
    },
  );
  const positions: Array<Array<number>> = [];
  followFrames(window, "button", (entries, at) => {
    for (const entry of entries) {
      positions.push([at, entry.boundingClientRect.x]);
    }
  });
  const draw = (at: number, x: number) => {
    frames.shift()?.(at);
    records.push({ boundingClientRect: { x } });
  };
  draw(10, -61);
  draw(20, -64);
  draw(30, -6);
  deliver?.();
  draw(40, 8);
  deliver?.();
  expect(positions).toEqual([
    [10, -61],
    [20, -64],
    [30, -6],
    [40, 8],
  ]);
});

it("separates the Scheduled header's return and exit at notification taps, not background messages", () => {
  const serviceWorker = new EventTarget();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { navigator: { serviceWorker } }));
  const paths = [[0, -14, 0]];
  onReaderInput(window, () => paths.push([]));
  const message = (data: { open: string } | { updated: boolean }) =>
    serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
  message({ open: "/a/pushed" });
  paths.at(-1)?.push(0, -11);
  message({ open: "/a/other" });
  paths.at(-1)?.push(0, -11, 0);
  message({ updated: true });
  paths.at(-1)?.push(-11, 0);
  expect(paths).toEqual([
    [0, -14, 0],
    [0, -11],
    [0, -11, 0, -11, 0],
  ]);
});
