# Who gets the news, and when a watch ends

`npm test -- time-watch` runs both files. `npm run test:properties -- time-watch` tries new cases. The [watch contract](../product-description/chat/watches-schedules-portals.md) distinguishes a wake, its receipt and the lifetime of the registration.

## What holds

[`time-watch-delivery.property.test.ts`](../../test/time-watch-delivery.property.test.ts) runs the GitHub and Cloudflare delivery readers and watch tables against SQLite. A stand-in GitHub API lets the same event arrive by webhook, the periodic look, both or neither until a later look.

- A Cloudflare alert goes to each matching agent once per attempt, even if the alert names several watched services. Replaying the alert uses the same message id. The subscription stays open.
- One failed recipient does not prevent others hearing GitHub or Cloudflare news. GitHub keeps acknowledged keys across restarts. A retry can finish an unacknowledged delivery without repeating successful ones.
- Comments from the repository's people and apps count, but not those marked as an agent's. A review and its inline comments count once, in either order. A missed webhook can be recovered even in the first, partial second of a watch.
- The first failure while other checks run and the final result are different news. A commit ends on completion; the pull request stays open for reruns and ends on closure. With no checks, a late alarm ends a commit watch from ten minutes on, except while Actions is still waiting.
- Stopping and watching the same URL again, even in the same millisecond, leaves a new watch. An old check result cannot wake it. An old receipt cannot remove it. A wake already sent is not recalled.

[`time-watch-jobs.property.test.ts`](../../test/time-watch-jobs.property.test.ts) runs runner and job watches with SQLite and stand-ins for the lifecycle queue, socket probe, synchronous KV and Slack.

- A runner wakes the current waiters with the latest request at the time of the probe's answer. Offline probes leave watches in place. A lost receipt keeps the wake id on retry. Stale jobs and probes cannot fire a cancelled or replacement request.
- Failed job runs arrive in completion order even when timestamps tie or go backwards after enrolment. Read outages and rejected sends, including after one chunk of a long alert, preserve outstanding notices across restarts. Deferred, stopped and successful runs do not count as failures. Removing a watch during a read or send invalidates that generation, even if the same job is watched again immediately.

## What broke

The generator reduced lost news to two agents watching the same event. A rejection from the first stopped delivery to the second (`17c68231`). It also found that an old GitHub lookup or receipt could consume the next watch at the same URL (`bea9283d`). The fixes deliver independently and check the identity of the registration on both sides of a wake.

Mutations that failed: ignoring GitHub's whole-second precision or legacy statuses (`e78f3ea5`), leaving an unchecked commit open forever (`b741b983`), reading the runner message before the socket probe (`72517a78`), reporting a deferred job as failed (`765c1b8e`), and checking only the job's name rather than its generation (`2f9509bc`).

## Limits

These tests stop at the delivery boundary. The receiver deduplicates wake ids. They do not prove exactly-once network transport, recovery when Slack accepts a send but loses the receipt, replay by Cloudflare, or what a provider never reports. They do not simulate a real alarm queue, eviction during a storage transaction, GitHub pagination, or a runner edit after the wake has already left. Job history gaps and long-running reminders have examples in [`job-watch.test.ts`](../../test/job-watch.test.ts).
