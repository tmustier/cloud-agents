import { head, onOneLine } from "./clip.ts";
import { withoutMarks } from "./image-marks.ts";

export const NAME_LENGTH = 60;

/** The name an agent has until something better is known. */
export function automaticName(task: string): string {
  const words = withoutMarks(task.replace(/\n\n<user_voice_transcript>[^]*/, ""));
  return head(onOneLine(words), NAME_LENGTH).trimEnd();
}
