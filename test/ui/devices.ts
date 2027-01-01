export type Insets = { top: number; right: number; bottom: number; left: number };
export type Device = { name: string; width: number; height: number; insets: Insets; bars?: number };

const inset = (top: number, right: number, bottom: number, left: number): Insets => ({
  top,
  right,
  bottom,
  left,
});

/**
 * How large the page is in an app from the Home Screen, and what `env(safe-area-inset-*)` gives. Measured on simulators
 * with iOS 27 on 31 December 2026, but for the iPad mini, which has the size Apple gives less the bar of an iPad Pro.
 */
export const DEVICES: ReadonlyArray<Device> = [
  { name: "iPhone", width: 402, height: 812, insets: inset(0, 0, 34, 0) },
  { name: "iPhone on its side", width: 874, height: 402, insets: inset(0, 62, 20, 62) },
  { name: "Duo folded", width: 466, height: 657, insets: inset(0, 84, 34, 0) },
  { name: "Duo folded on its side", width: 678, height: 445, insets: inset(0, 0, 34, 84) },
  { name: "Duo open", width: 951, height: 648, insets: inset(0, 84, 34, 0) },
  { name: "Duo open upright", width: 669, height: 930, insets: inset(61, 0, 34, 0) },
  { name: "iPad mini", width: 744, height: 1101, insets: inset(0, 0, 20, 0) },
  { name: "iPad mini on its side", width: 1133, height: 712, insets: inset(0, 0, 20, 0) },
  { name: "iPad Pro", width: 1032, height: 1344, insets: inset(0, 0, 20, 0) },
  { name: "iPad Pro on its side", width: 1376, height: 1000, insets: inset(0, 0, 20, 0) },
];

/**
 * An iPhone on its side in Safari, with one tab and with several: 64 and 110 px of its bars, measured on a simulator on
 * 1 January 2027, and the 292 px that Thomas's iPhone had that day.
 */
export const IN_SAFARI: ReadonlyArray<Device> = [64, 110].map((bars) => ({
  name: `iPhone on its side in Safari, ${402 - bars} px`,
  width: 874,
  height: 402 - bars,
  insets: inset(0, 62, 20, 62),
  bars,
}));
