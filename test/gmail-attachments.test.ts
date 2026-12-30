import { expect, it } from "vite-plus/test";
import { agentCatalog, parseAddedConnector } from "../src/connector-policy.ts";
import type { CatalogTool } from "../src/connector-policy.ts";
import { fileBytes, filesIn, namesOnDisk } from "../src/gmail-attachments.ts";

const read = async (pieces: ReadonlyArray<string>) => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(new TextEncoder().encode(piece));
      }
      controller.close();
    },
  });
  return new Uint8Array(await new Response(stream.pipeThrough(fileBytes())).arrayBuffer());
};

it("reads a file out of Google's answer wherever that is cut", async () => {
  for (const length of [1, 2, 3, 4, 255]) {
    const bytes = Uint8Array.from({ length }, (_, at) => 255 - at);
    const data = Buffer.from(bytes).toString("base64url");
    for (const answer of [
      `{\n  "data": "${data}"\n}\n`,
      `{"data":"${data.replaceAll("=", String.raw`\u003d`)}"}`,
    ]) {
      expect(await read([answer])).toEqual(bytes);
      expect(await read(Array.from(answer))).toEqual(bytes);
    }
  }
  expect(await read(["{}"])).toHaveLength(0);
  await expect(read(['{"data": "AAAA'])).rejects.toThrow("cut off");
});

it("finds files at any depth and leaves out the text of the email", () => {
  const files = filesIn({
    partId: "",
    parts: [
      { partId: "0", filename: "", body: { data: "aGk", size: 2 } },
      {
        partId: "1",
        filename: "",
        mimeType: "message/rfc822",
        body: { attachmentId: "a", size: 9 },
        parts: [{ partId: "1.1", filename: "in.pdf", body: { attachmentId: "b", size: 5 } }],
      },
      { partId: "2", filename: "empty.txt", body: { size: 0 } },
    ],
  });
  expect(files.map(({ partId }) => partId)).toEqual(["1", "1.1", "2"]);
});

it("keeps names inside the folder and apart from each other", () => {
  const names = ["../a.pdf", "..", "", "Scan.pdf", "scan.pdf"];
  expect(namesOnDisk(names.map((name, at) => ({ name, partId: String(at) })))).toEqual([
    "..-a.pdf",
    "part-1",
    "part-2",
    "3-Scan.pdf",
    "4-scan.pdf",
  ]);
});

it("offers the tool on every connection to Gmail that opens emails, with any access", () => {
  const tool: CatalogTool = {
    connector: "work",
    name: "get_message",
    description: "Opens an email.\n\nMore.",
    inputSchemaJson: "{}",
    gate: "run",
    read: true,
  };
  const work = parseAddedConnector("work", { service: "gmail", access: "read" });
  expect(agentCatalog([tool], [work])).toMatchObject([
    {
      name: "get_message",
      description: expect.stringMatching(/^Opens an email\. work__save_attachments .*\n\nMore\.$/),
    },
    { connector: "work", name: "save_attachments", gate: "run", read: true, isOwn: true },
  ]);
  const other = parseAddedConnector("work", { url: "https://mail.example.com/mcp" });
  expect(agentCatalog([tool], [other])).toEqual([tool]);
});
