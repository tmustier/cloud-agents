import { afterEach, expect, it, vi } from "vite-plus/test";
import { followFrames } from "./frames.ts";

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
