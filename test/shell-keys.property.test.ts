import { expect, test } from "vite-plus/test";
import { pasted, typed, wheel, withControl } from "../web/terminal/keys.ts";
import { assert, property, string } from "./made-up.ts";

const key = (
  name: string,
  held: Partial<Record<"ctrlKey" | "altKey" | "metaKey" | "shiftKey", true>> = {},
) =>
  typed(
    { key: name, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...held },
    false,
  );

test("keys type what a terminal expects", () => {
  expect(key("a")).toBe("a");
  expect(key("Enter")).toBe("\r");
  expect(key("c", { ctrlKey: true })).toBe("\u0003");
  expect(key("b", { altKey: true })).toBe("\u001Bb");
  expect(key("Tab", { shiftKey: true })).toBe("\u001B[Z");
  expect(key("ArrowUp")).toBe("\u001B[A");
  expect(
    typed({ key: "ArrowUp", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }, true),
  ).toBe("\u001BOA");
  expect(key("v", { metaKey: true })).toBeUndefined();
  expect(key("Shift")).toBeUndefined();
  expect(withControl("d")).toBe("\u0004");
  expect(withControl("é")).toBe("é");
  expect(wheel(-2, { cols: 80, rows: 24 }, true)).toBe("\u001B[<64;40;12M\u001B[<64;40;12M");
});

test("what is pasted can't end the paste and go on as if typed", async () => {
  await assert(
    property(string(), string(), (one, two) => {
      const text = pasted(`${one}\u001B[201~\n${two}`, true);
      expect(text.startsWith("\u001B[200~")).toBe(true);
      expect(text.indexOf("\u001B[201~")).toBe(text.length - 6);
      expect(text).not.toContain("\n");
    }),
  );
});
