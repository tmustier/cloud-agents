export function head(text: string, max: number): string {
  if (max >= text.length) {
    return text;
  }
  if (max <= 0) {
    return "";
  }
  return text.slice(0, (text.codePointAt(max - 1) ?? 0) > 0xff_ff ? max - 1 : max);
}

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

export const shortened = (text: string, max: number): string =>
  text.length <= max ? text : `${head(text, max - 1)}…`;

export const onOneLine = (text: string): string => text.replaceAll(/\s+/g, " ").trim();
