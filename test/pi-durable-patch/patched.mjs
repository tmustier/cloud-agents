// `node --import ./patched.mjs`: loads pi-durable with the patch in patches/pi-durable-narrow-upsert.ts, as the Worker's build does.
import { registerHooks } from "node:module";
import process from "node:process";
import { PATCHED_MODULE, patchCommit } from "../../patches/pi-durable-narrow-upsert.ts";

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!PATCHED_MODULE.test(url)) {
      return loaded;
    }
    process.stderr.write("pi-durable patched\n");
    return { ...loaded, source: patchCommit(String(loaded.source)) };
  },
});
