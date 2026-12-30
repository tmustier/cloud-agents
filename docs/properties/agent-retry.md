# Asking a model again

[`agent-retry.property.test.ts`](../../test/agent-retry.property.test.ts) mixes throttling, overloads and ordinary errors. After any restart the ordinary errors have the same retry budget as if the refusals had not happened. The first refusal starts the clock, and Pi's actual delay for a refusal agrees with the policy even after many attempts.

`Retry-After` as an HTTP date and as seconds should give the same wait and the same decision to give up, even across midnight and when the answer takes time to arrive. A summary, a late response and the previous attempt cannot set this attempt's wait. Before the fix, a three-second date gave two seconds; a three-second header followed by a new request without headers gave three instead of two. The old example for jitter relied on reusing the first header; it now supplies one for each response.
