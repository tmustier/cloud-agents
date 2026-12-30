import { E2B_SIZES, ensureE2bTemplate } from "../src/e2b-templates.ts";

const key = process.env.E2B_API_KEY;
if (!key) {
  throw new Error("Set E2B_API_KEY for the account that will run the sandboxes");
}

for (const memoryMib of E2B_SIZES) {
  const id = await ensureE2bTemplate(key, memoryMib);
  console.log(`E2B ${memoryMib} MiB ready (${id})`);
}
