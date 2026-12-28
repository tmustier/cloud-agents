import { expect, it } from "vite-plus/test";
import { byAge } from "../web/model-families.ts";

const parted = (...names: Array<string>) => byAge(names, (name) => name);

it("parts the newest model of each family from the older ones", () => {
  expect(
    parted(
      "Claude Opus 4.5 (latest)",
      "Claude Opus 5",
      "Claude Opus 5.6",
      "Claude Sonnet 5.6",
      "GPT-5.6 Sol",
      "GPT-6 Sol",
      "GPT-6.3 Astra",
    ),
  ).toEqual({
    newest: ["Claude Opus 5.6", "Claude Sonnet 5.6", "GPT-6 Sol", "GPT-6.3 Astra"],
    older: ["Claude Opus 5", "Claude Opus 4.5 (latest)", "GPT-5.6 Sol"],
  });
});

it("reads versions as numbers and a family however it is written", () => {
  expect(parted("MiniMax-M3", "MiniMax M10", "MiniMax M9.2", "MiniMax M3.1 Flash")).toEqual({
    newest: ["MiniMax M10", "MiniMax M3.1 Flash"],
    older: ["MiniMax M9.2", "MiniMax-M3"],
  });
});

it("keeps a model without a version", () => {
  expect(parted("Antigravity's own choice", "Beam Contributor")).toEqual({
    newest: ["Antigravity's own choice", "Beam Contributor"],
    older: [],
  });
});
