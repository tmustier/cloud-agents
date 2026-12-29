import { expect, it } from "vite-plus/test";
import { rpcMethods } from "../scripts/check-rpc.ts";

it("compares public instance methods by Durable Object, including a method moved between objects", () => {
  const before = rpcMethods(`export class Sessions extends DurableObject<Env> {
    constructor() {super()}
    async query() {}
    private local() {}
    #copy() {}
    static read() {}
  }
  class Other { query() {} }`);
  const after = rpcMethods(`export class Sessions extends DurableObject<Env> {
    async copy() {}
    read() {}
  }
  export class Control extends DurableObject<Env> { query() {} }`);
  expect(before).toEqual(["Sessions.query"]);
  expect(after).toEqual(["Sessions.copy", "Sessions.read", "Control.query"]);
});
