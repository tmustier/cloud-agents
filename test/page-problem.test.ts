import { expect, it, vi } from "vite-plus/test";

vi.stubGlobal("navigator", { onLine: true });
const { asSentence, problemOf } = await import("../web/problem.ts");

it("says a request iOS cut off as the page went away is the connection's, in a sentence of its own", () => {
  expect(problemOf(new DOMException("Fetch is aborted", "AbortError"))).toMatchObject({
    text: "The connection was cut off before the server responded.",
    isConnection: true,
  });
  expect(asSentence("Fetch is aborted")).toBe("Fetch is aborted.");
  expect(asSentence("No room.")).toBe("No room.");
});
