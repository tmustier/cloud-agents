export type PatchKind = "file" | "hunk" | "add" | "remove" | "same" | "note";

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/** What each line of a patch is, also of one over several files, where `--- a/file` isn't a line that was removed. */
export function patchKinds(lines: ReadonlyArray<string>): Array<PatchKind> {
  let old = 0;
  let next = 0;
  return lines.map((line) => {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      old = Number(hunk[1] ?? 1);
      next = Number(hunk[2] ?? 1);
      return "hunk";
    }
    if (old > 0 && line.startsWith("-")) {
      old -= 1;
      return "remove";
    }
    if (next > 0 && line.startsWith("+")) {
      next -= 1;
      return "add";
    }
    if (old > 0 && next > 0 && !line.startsWith("\\")) {
      old -= 1;
      next -= 1;
      return "same";
    }
    return line.startsWith("diff ") ? "file" : "note";
  });
}
