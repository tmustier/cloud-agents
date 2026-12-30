# Pi's queue and SQLite commits

- [Batched writes](../../test/agent-pi.property.test.ts): each task and submission reads back as its last replacement, including every indexed column. SQLite `UPDATE OF` triggers reject even naming an unchanged indexed column in `SET`, the extra writes the [patch](../../patches/pi-durable-narrow-upsert.ts) saves. The generator varies columns independently, including ones a live task normally keeps fixed.
- [Replay](../../test/agent-pi-queue.property.test.ts): copy SQLite while a model request is in flight or after stopping it. A new Harness sees just the outstanding queue. Explicit withdrawals stay withdrawn; a stop preserves inputs marked `keep`. Steering and follow-up modes determine the order of placement. Each surviving input lands once, the next request uses the configured model, and redelivery gets the same receipt without another generation.
- [Compaction](../../test/agent-pi-compact.property.test.ts): while a manual summary is pending, append messages, notes or resets. The summary keeps the recent tail and later writes. After a reset it must not change the new context at all.

Disabling the [original patch](https://github.com/tmustier/cloud-agents/commit/46915661) failed on the first history and shrank to two identical writes. Setting just the extra unchanged `background` column also failed. Withdrawing kept inputs shrank to a stop with one uncancelled steer. Ignoring a stale summary shrank to two messages and one reset.

These use Node SQLite and a scripted provider. They don't measure Cloudflare billing, simulate a torn transaction or test summary quality. The [process crash scenario](../../test/pi-durable-patch/scenario.mjs) covers a tool interrupted mid-call.
