/** The page's own script in `html`: its name changes with its content, so a release that leaves the page alone keeps it. */
export const scriptIn = (html: string): string | undefined =>
  /<script[^>]*\ssrc="(\/assets\/[^"]+)"/.exec(html)?.[1];
