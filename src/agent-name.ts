import { head, onOneLine } from "./clip.ts";
import { withoutMarks } from "./image-marks.ts";

export const NAME_LENGTH = 60;

export function automaticName(task: string): string {
  const words = withoutMarks(task.replace(/\n\n<user_voice_transcript>[^]*/, ""));
  return head(onOneLine(words), NAME_LENGTH).trimEnd();
}
