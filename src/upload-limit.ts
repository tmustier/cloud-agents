/**
 * The largest file a message may bring, which is the most that Cloudflare takes in one request on this plan.
 * https://developers.cloudflare.com/workers/platform/limits/#request-limits
 */
export const MOST_UPLOADED = 100_000_000;

export const tooLargeToSend = (name: string): string =>
  `${name} is larger than ${MOST_UPLOADED / 1_000_000} MB`;
