import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createReadTool } from "@earendil-works/pi-durable/tools";

const env = new NodeExecutionEnv({ cwd: process.cwd() });
const tool = createReadTool();

function write(data) {
  return new Promise((resolve, reject) => {
    process.stdout.write(data, (error) => (error ? reject(error) : resolve()));
  });
}

for (const { args, model } of JSON.parse(process.argv[1])) {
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
