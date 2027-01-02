export const scriptIn = (html: string): string | undefined =>
  /<script[^>]*\ssrc="(\/assets\/[^"]+)"/.exec(html)?.[1];
