# Schedules, clocks and watches

`npm run test:properties -- time-` exercises the [schedule and watch contract](../product-description/chat/watches-schedules-portals.md). A run due at a local time happens at the **first** occurrence in a fold or moves forward by the gap. A late repeating job handles the due run and advances to the first future slot, without replaying the intervening ones.

- [Calendar](../../test/time-calendar.property.test.ts): compare the Worker's `Temporal` dates with a local `Date` calendar across time zones, weekday sets, leap days, half-hour transitions, a skipped date and changes at midnight. Compare schedule labels with the intended weekdays, place and the reader's clock. Delays keep seconds; intervals keep the original minute grid.
- [Agent schedules](../../test/time-schedules.property.test.ts): SQLite and a model of the next slot and receipts through manual starts, pause, resume, early and late alarms, clock jumps, restarts, machine loss and interrupted delivery. A retry reuses its wake ID, a new run does not, and each new script attempt has its own ID. News and the first failure in a streak wake the agent; empty output and skipped runs do not.
- [Scheduled and Later](../../test/time-page.property.test.ts): local dates, ordered choices, missed-run boundaries, who appears where and which rows count in the menu. [Page clocks](../../test/time-clocks.property.test.ts): one timer while visible with subscribers, no timer while hidden or after the last unsubscribe, up to date on return.
- [Job and Sessions alarms](time-alarms.md) cover interrupted starts, checkpoints, budgets, deletion, shared alarm errors and restart. [Watches](time-watches.md) cover GitHub, Worker, runner and job news, independent delivery and replacement registrations.

## What failed

- In Nuuk, Saturday 23:30 could become Sunday 00:30. Asking at 00:15 used to skip a week because the search began on Sunday (`8ce2dee6`).
- Two manual starts in the same millisecond shared a wake ID. A redundant resume or reversed clock could also move a pending slot or strand a script already underway. The saved request now distinguishes the start and remembers when to resume (`c2c698ad`).
- Registering the same callback twice left an unreachable interval ticking. The second clock now tracks subscriptions, not callback identities (`b7901686`).

Taking back the local-time fix in `23cb0171`, recovery in `598665f8` or attempt isolation in `7164a9cd` failed the generated cases. Using elapsed 24-hour days again (`c3bd42c0`) lost “Yesterday” on Lord Howe. Counting folded helpers broke the menu count with one agent.

These are controlled clocks and stand-ins for the lifecycle queue, browser visibility, sandbox and network. They check the requested times and durable decisions, not the latency of a real wake, arbitrary side effects of a retried script, every historical zone rule, or every locale's wording.
