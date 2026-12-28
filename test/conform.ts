import { readFileSync } from "node:fs";
import { join } from "node:path";
import { conform } from "everystate";
import type { Observation } from "everystate";

export function assertConforms(root: string, trace: Array<Observation>) {
  const read = (extension: string) =>
    readFileSync(join(import.meta.dirname, "..", "specs", `${root}.${extension}`), "utf8");
  const result = conform({ root, modules: { [root]: read("tla") }, config: read("cfg"), trace });
  if (result.status !== "conforms" || trace.length === 0 || result.matched !== trace.length) {
    const { status, message, matched, before, failed, nearest } = result;
    throw new Error(
      `${root}: ${message ?? status} after ${matched} of ${trace.length} observations.\n${JSON.stringify({ before, failed, nearest }, null, 2)}`,
    );
  }
}
