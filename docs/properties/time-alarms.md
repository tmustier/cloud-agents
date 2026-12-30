# Durable Object alarms

## Sharing one transcript copy

[`time-alarm-sessions.property.test.ts`](../../test/time-alarm-sessions.property.test.ts) runs `Sessions.copy` and `alarm` against SQLite. A batch can join while `setAlarm` is pending, after it returns, or during the Control read. All callers get one copy's answer: success, the same list of unreadable agents, or the same error. A repeated alarm does nothing and the next batch starts afresh, even after failure or reopening the object.

With two callers and a rejected `setAlarm`, the first caller used to get the error while the second waited forever. Rejecting the shared promise instead fixes both. This forces overlap in the fake; Cloudflare's input gates may prevent it. The test checks the object, not RPC delivery, loss of in-flight callers on eviction, the separate SQL read queue or R2 archival.

## Container jobs

[`time-alarm-job.property.test.ts`](../../test/time-alarm-job.property.test.ts) opens the real `Job` with SQLite, a fake container and one replaceable alarm. Reopening retains storage and the container, not the object's memory.

- Manual starts while disabled leave one receipt each and no alarm after stopping. Status and the watch agree about the latest receipt. The clock can repeat or run backwards: two starts at the same millisecond used to share an ID and overwrite a receipt, ordering by time disagreed with completion order, and a one-millisecond reversal could subtract from the month's billable hours. IDs now disambiguate collisions, status uses insertion order like the watch, and a run cannot cost negative time.
- A missing container has one minute to appear unless already seen stopping. A lost run gets a five-minute retry. Losing the retry returns to the calendar. Removing the startup grace from `824d130f` broke the check even at age zero.
- A valid exit-79 checkpoint holds through restart and a new schedule. It blocks manual starts until cancelled, disabled or taken. Removing the configure guard from `765c1b8e` replaced even a one-millisecond retry with the new schedule. An overdue retry can arm a past timestamp once: the next delivery must start the run and arm a future poll.
- Delivering early, late or twice cannot start two overlapping commands. The first poll is two seconds later. Read failures still leave a poll ahead. After a successful exit, losing the reply from `destroy` used to turn the receipt into `lost` and schedule a second execution. The object now saves the result, log tail and time before calling destroy. Even after reopening it can retry the cleanup without rerunning a finished command or billing the wait for an already gone container.
- Once runs started in a UTC month use up the hour allowed in the test, a scheduled attempt leaves an over-budget receipt and a future alarm without starting a container. A manual run in another month is possible. The query used to count *later* months too after a backward jump; it now has both bounds.

These tests simulate container calls and single alarm deliveries, not Cloudflare's storage gates, permanent platform failures, snapshot contents, KB publication or R2 log retention. Job removal is separate: if deleting logs fails after cancelling the alarm, status can still say enabled. Resuming the job versus completing removal is a policy question; this suite leaves that behavior unchanged.
