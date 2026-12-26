import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vite-plus/test";
import { claudeLimits, limitsLeft, providerWithHeaders } from "../src/claude-limits.ts";

it("reads the limits a subscription's answers carry, and nothing from others", () => {
  const headers = {
    "anthropic-ratelimit-unified-status": "allowed",
    "anthropic-ratelimit-unified-5h-utilization": "0.42",
    "anthropic-ratelimit-unified-5h-reset": "1798300800",
    "anthropic-ratelimit-unified-7d-utilization": "0.07",
    "anthropic-ratelimit-unified-7d-reset": "1798700000",
  };
  expect(claudeLimits(headers, 5)).toEqual({
    at: 5,
    windows: [
      { hours: 5, used: 0.42, resetsAt: 1_798_300_800_000 },
      { hours: 168, used: 0.07, resetsAt: 1_798_700_000_000 },
    ],
  });
  const { "anthropic-ratelimit-unified-5h-reset": _reset, ...weekly } = headers;
  expect(claudeLimits(weekly, 5)?.windows.map(({ hours }) => hours)).toEqual([168]);
  expect(claudeLimits({ "anthropic-ratelimit-requests-remaining": "50" }, 5)).toBeUndefined();
});

it("says nothing of a window that has ended", () => {
  const five = { hours: 5, used: 0.9, resetsAt: 100 };
  const week = { hours: 168, used: 0.2, resetsAt: 900 };
  expect(limitsLeft({ at: 1, windows: [five, week] }, 99)?.windows).toEqual([five, week]);
  expect(limitsLeft({ at: 1, windows: [five, week] }, 100)).toEqual({ at: 1, windows: [week] });
  expect(limitsLeft({ at: 1, windows: [five, week] }, 900)).toBeUndefined();
  expect(limitsLeft(undefined, 1)).toBeUndefined();
});

it("still tells whoever else listens to answers", async () => {
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage("hello")]);
  const models = createModels();
  const tell = vi.fn<() => void>();
  models.setProvider(providerWithHeaders(faux.provider, tell));
  const heard = vi.fn<() => void>();
  const answer = await models
    .streamSimple(
      faux.getModel(),
      { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
      { onResponse: heard },
    )
    .result();
  expect(answer.stopReason).toBe("stop");
  expect(heard).toHaveBeenCalledOnce();
  expect(tell).toHaveBeenCalledOnce();
});
