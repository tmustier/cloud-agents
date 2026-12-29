import { fileMark, imageMark } from "../src/image-marks.ts";
import type { TimelineFile } from "../src/timeline.ts";

export type FileMarks = ReadonlyMap<string, TimelineFile>;

/** The marks that `toSend` left in a message's text for the files it brought. */
export function marksOf(files: ReadonlyArray<TimelineFile>): FileMarks {
  let pictures = 0;
  return new Map(
    files.map((file) => {
      if (file.contentType.startsWith("image/")) {
        pictures += 1;
        return [imageMark(pictures), file];
      }
      return [fileMark(file.name), file];
    }),
  );
}

/** `text`, or none when it is only marks: their files show above it. */
export function withoutLoneMarks(text: string, marks: FileMarks): string {
  const isLone = piecesOf(text, marks).every(
    (piece) => typeof piece !== "string" || piece.trim() === "",
  );
  return isLone ? "" : text;
}

/** `words` in turns of text and the files that stand in it. */
export function piecesOf(words: string, marks: FileMarks): Array<string | TimelineFile> {
  const pieces: Array<string | TimelineFile> = [];
  let rest = words;
  while (rest !== "") {
    const [next] = [...marks]
      .flatMap(([mark, file]) => {
        const at = rest.indexOf(mark);
        return at === -1 ? [] : [{ mark, file, at }];
      })
      .toSorted((one, other) => one.at - other.at);
    if (next === undefined) {
      return [...pieces, rest];
    }
    pieces.push(...(next.at === 0 ? [] : [rest.slice(0, next.at)]), next.file);
    rest = rest.slice(next.at + next.mark.length);
  }
  return pieces;
}
