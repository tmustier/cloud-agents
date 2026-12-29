import { createContext } from "react";
import { DESKTOP_VIEW_TYPE } from "../src/work-views.ts";

/** The view of the desktop that shows it live: the newest in the conversation, while its agent works. */
export const LiveDesktopContext = createContext<string | undefined>(undefined);

type Rows = ReadonlyArray<
  | { readonly kind: "made"; readonly files: ReadonlyArray<{ id: string; contentType: string }> }
  | { readonly kind: "turn"; readonly rows: Rows }
  | { readonly kind: string }
>;

/** The newest view of the desktop among `rows`. */
export function newestDesktop(rows: Rows): string | undefined {
  for (const row of rows.toReversed()) {
    const found =
      row.kind === "made" && "files" in row
        ? row.files.findLast(({ contentType }) => contentType === DESKTOP_VIEW_TYPE)?.id
        : row.kind === "turn" && "rows" in row
          ? newestDesktop(row.rows)
          : undefined;
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}
