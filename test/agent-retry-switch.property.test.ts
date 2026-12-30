import { expect, it } from "vite-plus/test";
import { selectModel } from "../src/models.ts";
import type { SelectedModel } from "../src/models.ts";
import { fc } from "./property.ts";

const change = fc.record(
  {
    provider: fc.constantFrom("grove", "vale"),
    modelId: fc.constantFrom("pine", "fir"),
    speed: fc.constantFrom("fast", "ultrafast", "standard"),
    thinking: fc.constantFrom("medium", "persistent", "off"),
  },
  { requiredKeys: ["provider", "modelId"] },
);

it("keeps only the latest speed and effort chosen since the last provider or model switch", async () => {
  await fc.assert(
    fc.property(fc.array(change, { minLength: 2, maxLength: 30 }), (updates) => {
      let previous: SelectedModel | undefined;
      for (const [index, { provider, modelId, ...modes }] of updates.entries()) {
        const model = { provider, modelId };
        const selected = selectModel(model, modes, previous);
        const history = updates.slice(0, index + 1);
        const here = history.slice(
          1 + history.findLastIndex((one) => one.provider !== provider || one.modelId !== modelId),
        );
        const speed = here.findLast((one) => one.speed !== undefined)?.speed;
        const effort = here.findLast((one) => one.thinking !== undefined)?.thinking;
        expect(selected).toEqual({
          ...model,
          ...(speed && speed !== "standard" && { speed }),
          ...(effort === "persistent" && { persistent: true }),
        });
        expect(selectModel(model, modes, selected)).toEqual(selected);
        previous = selected;
      }
    }),
  );
});
