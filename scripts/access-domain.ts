/** Strips an accidental scheme or trailing slash from an Access team domain. */
export function normalizeAccessTeamDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}
