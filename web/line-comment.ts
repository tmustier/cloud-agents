import type { PatchRow } from "../clients/pi-roam/patch-model.ts";

/** `isStale`: the file changed since, and the line is no longer in its patch or not the only one like it. */
export type LineComment = { row: PatchRow; text: string; isStale: boolean };

/** Where `row`, picked in this patch or an earlier one of the file, is now; undefined when that isn't certain. */
export function placeOf(rows: ReadonlyArray<PatchRow>, row: PatchRow): number | undefined {
  const same = rows.indexOf(row);
  if (same !== -1) {
    return same;
  }
  const alike = rows.flatMap((one, index) =>
    one.kind === row.kind && one.text === row.text ? [index] : [],
  );
  return alike.length === 1 ? alike[0] : undefined;
}

/** The line a comment is about, in words for the agent. */
export function lineWords(path: string, { row, isStale }: Omit<LineComment, "text">): string {
  const isGone = row.kind === "remove";
  const when = isStale ? ", which has changed since" : isGone ? " before the change" : "";
  return `\`${path}\` line ${isGone ? row.old : row.new}${when}`;
}
