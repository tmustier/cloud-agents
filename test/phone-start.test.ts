import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vite-plus/test";
import { creditsIn, noneLeft, pageAt } from "../scripts/phone.ts";

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function serve(headers: Record<string, string>): Promise<string> {
  const server = createServer((_, answer) => answer.writeHead(200, headers).end("page"));
  servers.push(server.listen(0, "127.0.0.1"));
  await once(server, "listening");
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" ? address?.port : ""}/`;
}

it("says which build the page is, when the page does", async () => {
  expect(await pageAt(await serve({ "x-preview-build": "3f2a" }))).toBe("3f2a");
  expect(await pageAt(await serve({}))).toBeUndefined();
});

it("tells a port that browsers refuse from one where nothing answers", async () => {
  await expect(pageAt("http://localhost:4190/")).rejects.toThrow("Browsers refuse the port");
  const gone = await serve({});
  servers.splice(0).forEach((server) => server.close());
  await expect(pageAt(gone)).rejects.toThrow("Nothing answers");
});

it("reads the shared balance, and at none names what to do instead", () => {
  expect(creditsIn("# TYPE limrun_credit_balance gauge\nlimrun_credit_balance 0\n")).toBe(0);
  expect(creditsIn("limrun_instances 1\n")).toBeUndefined();
  expect(noneLeft("4180")).toContain("PREVIEW_IPHONE=1 node scripts/preview-page.mjs 4180");
});
