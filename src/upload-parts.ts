/**
 * How much of a file goes in one request; a larger file goes in parts. Cloudflare takes at most 100 MB in one on this
 * plan, and a phone that loses its connection has only the part under way to send again.
 * https://developers.cloudflare.com/workers/platform/limits/#request-limits
 */
// agent-default (not a user rule): 2026-12-30
export const PART_SIZE = 16 * 1024 * 1024;
/** https://developers.cloudflare.com/r2/platform/limits/ */
export const MOST_PARTS = 10_000;

// R2 requires all parts but the last to have the same size.
export const partSizeFor = (size: number): number =>
  Math.max(PART_SIZE, Math.ceil(size / MOST_PARTS));

export const FILE_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

export type BegunUpload = { id: string; upload: string; partSize: number };
export type UploadedPart = { part: number; etag: string };
