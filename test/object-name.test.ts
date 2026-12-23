import { expect, it } from "vite-plus/test";
import { objectName } from "../src/object-name.ts";

function objectWith(kept: Map<string, string>, name: string | undefined) {
  return {
    id: { name },
    storage: {
      kv: {
        get: (key: string) => kept.get(key),
        put: (key: string, value: string) => {
          kept.set(key, value);
        },
      },
    },
  };
}

it("keeps the name an object was given for when it starts without one", () => {
  const kept = new Map<string, string>();
  expect(objectName(objectWith(kept, undefined))).toBeUndefined();
  expect(objectName(objectWith(kept, "owner:ada"))).toBe("owner:ada");
  expect(objectName(objectWith(kept, undefined))).toBe("owner:ada");
});
