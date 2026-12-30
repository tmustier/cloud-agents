import { expect, it } from "vite-plus/test";
import { isJsonObject, isJsonValue, tryParseJsonObject } from "../src/parse.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const sql = nodeSql();

it("the object reader accepts nested JSON only as deep as the storage engine can read it", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.integer({ min: 995, max: 1005 }),
        fc.integer({ min: 5000, max: 10_000 }),
        fc.nat({ max: 40 }),
      ),
      fc.boolean(),
      (depth, array) => {
        const text = `{"value":${(array ? "[" : '{"x":').repeat(depth)}0${(array ? "]" : "}").repeat(depth)}}`;
        const parsed: unknown = JSON.parse(text);
        const valid =
          sql.exec<{ ok: number }>("SELECT json_valid(?) AS ok", text).toArray()[0]?.ok === 1;
        expect(isJsonValue(parsed)).toBe(valid);
        expect(isJsonObject(parsed)).toBe(valid);
        expect(tryParseJsonObject(text) !== undefined).toBe(valid);
      },
    ),
  );
});

it("a number that would turn into null in storage is not accepted", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 290, max: 400 }), fc.boolean(), (power, minus) => {
      const text = `{"data":[${minus ? "-" : ""}1e${power}]}`;
      const result = tryParseJsonObject(text);
      if (power > 308) {
        expect(result).toBeUndefined();
      } else {
        expect(result).toEqual({ data: [(minus ? -1 : 1) * Number(`1e${power}`)] });
      }
    }),
  );
});
