# Durable Object alarms

## Sharing one transcript copy

[`time-alarm-sessions.property.test.ts`](../../test/time-alarm-sessions.property.test.ts) runs `Sessions.copy` and `alarm` against SQLite. A batch can join while `setAlarm` is pending, after it returns, or during the Control read. All callers get one copy's answer: success, the same list of unreadable agents, or the same error. A repeated alarm does nothing and the next batch starts afresh, even after failure or reopening the object.

With two callers and a rejected `setAlarm`, the first caller used to get the error while the second waited forever. Rejecting the shared promise instead fixes both. This forces overlap in the fake; Cloudflare's input gates may prevent it. The test checks the object, not RPC delivery, loss of in-flight callers on eviction, the separate SQL read queue or R2 archival.
