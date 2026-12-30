/** The longest prefix within `max` UTF-16 units that doesn't split a code point. */
export function head(text: string, max: number): string {
  if (max >= text.length) {
    return text;
  }
  if (max <= 0) {
    return "";
  }
  return text.slice(0, (text.codePointAt(max - 1) ?? 0) > 0xff_ff ? max - 1 : max);
}

/** The longest suffix within `max` UTF-16 units that doesn't split a code point. */
export function tail(text: string, max: number): string {
  if (max >= text.length) {
    return text;
  }
  if (max <= 0) {
    return "";
  }
  const start = text.length - max;
  return text.slice((text.codePointAt(start - 1) ?? 0) > 0xff_ff ? start + 1 : start);
}

/** `head` with room for an ellipsis when `text` doesn't fit in `max` positive UTF-16 units. */
export const shortened = (text: string, max: number): string =>
  text.length <= max ? text : `${head(text, max - 1)}…`;

/** Without line breaks or runs of spaces, as a browser reads a page's title back. */
export const onOneLine = (text: string): string => text.replaceAll(/\s+/g, " ").trim();
