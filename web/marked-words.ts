import { fileMark, imageMark } from "../src/image-marks.ts";
import type { TimelineFile } from "../src/timeline.ts";

export type FileMarks = ReadonlyMap<string, ReadonlyArray<TimelineFile>>;

export function marksOf(files: ReadonlyArray<TimelineFile>): FileMarks {
  let pictures = 0;
  return Map.groupBy(files, (file) => {
    if (file.contentType.startsWith("image/")) {
      pictures += 1;
      return imageMark(pictures);
    }
    return fileMark(file.name);
  });
}

export function withoutLoneMarks(text: string, marks: FileMarks): string {
  const isLone = piecesOf(text, marks).every(
    (piece) => typeof piece !== "string" || piece.trim() === "",
  );
  return isLone ? "" : text;
}

export function piecesOf(
  words: string,
  marks: FileMarks,
  seen = new Map<string, number>(),
): Array<string | TimelineFile> {
  const pieces: Array<string | TimelineFile> = [];
  let rest = words;
  while (rest !== "") {
    let next: { mark: string; file: TimelineFile; at: number } | undefined;
    for (const [mark, files] of marks) {
      const at = rest.indexOf(mark);
      if (
        at === -1 ||
        (next !== undefined &&
          (at > next.at || (at === next.at && mark.length <= next.mark.length)))
      ) {
        continue;
      }
      const file = files[seen.get(mark) ?? 0] ?? files.at(-1);
      if (file !== undefined) {
        next = { mark, file, at };
      }
    }
    if (next === undefined) {
      return [...pieces, rest];
    }
    seen.set(next.mark, (seen.get(next.mark) ?? 0) + 1);
    pieces.push(...(next.at === 0 ? [] : [rest.slice(0, next.at)]), next.file);
    rest = rest.slice(next.at + next.mark.length);
  }
  return pieces;
}
