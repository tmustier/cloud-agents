import type { PatchRow } from "../clients/pi-roam/shared/patch-model.ts";

export type LineComment = { row: PatchRow; text: string; isStale: boolean };

export type Picked = { row: PatchRow; among: ReadonlyArray<PatchRow> };

export function placeOf(rows: ReadonlyArray<PatchRow>, { row, among }: Picked): number | undefined {
  const same = rows.indexOf(row);
  if (same !== -1) {
    return same;
  }
  const before = only(among, row);
  const now = only(rows, row);
  if (before === undefined || now === undefined) {
    return undefined;
  }
  const hasNeighbour = [-1, 1].some((step) => {
    const old = among[before + step];
    const next = rows[now + step];
    return (
      old !== undefined &&
      old.kind !== "hunk" &&
      old.text.trim() !== "" &&
      old.kind === next?.kind &&
      old.text === next.text
    );
  });
  return hasNeighbour ? now : undefined;
}

function only(rows: ReadonlyArray<PatchRow>, row: PatchRow): number | undefined {
  const alike = rows.flatMap((one, index) =>
    one.kind === row.kind && one.text === row.text ? [index] : [],
  );
  return alike.length === 1 ? alike[0] : undefined;
}

export function lineWords(path: string, { row, isStale }: Omit<LineComment, "text">): string {
  const isGone = row.kind === "remove";
  const when = isStale ? ", which has changed since" : isGone ? " before the change" : "";
  return `\`${path}\` line ${isGone ? row.old : row.new}${when}`;
}
