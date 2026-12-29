import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { useRetained } from "../web/retained.ts";

const Line = ({ value }: { value: string }) => useRetained(value, false);

it("shows a value that is there though nothing keeps it, without rendering forever", () => {
  expect(renderToStaticMarkup(createElement(Line, { value: "Working" }))).toBe("Working");
});
