import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vite-plus/test";
import { labelsIn, minutesIn, noneLeft, pageAt } from "../scripts/phone.ts";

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

it("reads what is left for all agents, and at none names what to do instead", () => {
  const plan = {
    period_end: "2027-01-31T06:49:54Z",
    payg_enrolled: false,
    free_minutes: { ios_left: 0, ios_total: 1200 },
  };
  expect(minutesIn(JSON.stringify(plan))).toEqual({ left: 0, from: "2027-01-31", isPaid: false });
  expect(minutesIn("Not signed in")).toBeUndefined();
  const message = noneLeft("4180", "2027-01-31");
  expect(message).toContain("until 2027-01-31");
  expect(message).toContain("PREVIEW_IPHONE=1 node scripts/preview-page.mjs 4180");
});

it("finds where to press something that iOS names, however deep it is", () => {
  const share = {
    AXLabel: "Share",
    frame: { x: 118, y: 330, width: 180, height: 42 },
    children: [],
  };
  const tree = [
    {
      AXLabel: "Safari",
      frame: { x: 0, y: 0, width: 402, height: 874 },
      children: [{ AXLabel: null, frame: null, children: [share] }],
    },
  ];
  expect(labelsIn(JSON.stringify(tree))).toEqual([
    { label: "Safari", x: 201, y: 437 },
    { label: "Share", x: 208, y: 351 },
  ]);
});
