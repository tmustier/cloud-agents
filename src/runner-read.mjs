import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createReadTool } from "@earendil-works/pi-durable/tools";

const env = new NodeExecutionEnv({ cwd: process.cwd() });
const tool = createReadTool();
// agent-default (not a user rule): 2027-01-01 — exit an idle persistent read worker after 5 minutes.
const IDLE_MS = 5 * 60 * 1000;

function write(data) {
  return new Promise((resolve, reject) => {
    process.stdout.write(data, (error) => (error ? reject(error) : resolve()));
  });
}

async function handleBatch(batch) {
  for (const { args, model } of batch) {
    const api = { env, agent: async () => ({ model }), models: { getModel: () => model } };
    let result;
    try {
      result = await tool.execute(args, api, BACKGROUND_CONTEXT);
    } catch (error) {
      await write(JSON.stringify({ error: error.message }) + "\n");
      continue;
    }
    const { diagnostics, details, isError, structuredOutput } = result;
    const image = structuredOutput?.type === "image" ? structuredOutput : undefined;
    const bytes = image && Buffer.from(image.data, "base64");
    const text = typeof structuredOutput === "string" ? structuredOutput : undefined;
    await write(
      JSON.stringify({
        diagnostics,
        details,
        isError,
        text,
        mimeType: image?.mimeType,
        size: bytes?.length,
      }) + "\n",
    );
    if (bytes) {
      await write(bytes);
    }
  }
}

const serve = process.argv.includes("--serve");
if (process.argv[1] && process.argv[1] !== "--serve") {
  await handleBatch(JSON.parse(process.argv[1]));
}

if (serve) {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  let timer;
  const armIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => process.exit(0), IDLE_MS);
  };
  armIdle();
  try {
    for await (const chunk of process.stdin) {
      clearTimeout(timer);
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          await handleBatch(JSON.parse(line));
        }
        newline = buffer.indexOf("\n");
      }
      armIdle();
    }
    if (buffer.length > 0) {
      await handleBatch(JSON.parse(buffer));
    }
  } finally {
    clearTimeout(timer);
  }
}
