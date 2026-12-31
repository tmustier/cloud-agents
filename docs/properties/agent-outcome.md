# Which answer stands

- [`agent-outcome`](../../test/agent-outcome.property.test.ts) finishes or rejects judgements out of order. Only the current one can finish the job. Generated transcripts recover the right request and answer before an arbitrary boundary, skipping tools and quiet wakes but not cut-off replies. Quiet wakes preserve the read boundary and commute with notification retries. A direct alert covers only the question IDs actually shown, even across several alerts.
- [`agent-outcome-reader`](../../test/agent-outcome-reader.property.test.ts) gives a model the end of generated transcripts. It sees the current turn's attachments, quoted data stays inside its tags and previews preserve whole Unicode code points.
- [`agent-outcome-watchdog`](../../test/agent-outcome-watchdog.property.test.ts) varies live task sets while a verdict is outstanding. An interruption needs an admitted note and may stop only still-blocking tasks from that check. Call labels follow Pi's first match in the right round.

The watchdog used to check task 2, see only task 4 on its next read of the same run, and stop 4. Long emoji strings also produced lone surrogates at clipping boundaries. Both failed before the fixes. Reverting the first-match fix from `d650ce97` failed on `["A", "A"]`; dropping the length exception from `d606b587` lost a cut-off `NO_REPLY`. Other mutations let stale judgements finish, dropped direct-to-child alerts or accepted partial question coverage. Each failed.

These tests substitute the delivery service and model. They don't simulate Durable Object restarts, score the model's advice or choose which of several simultaneously blocked tasks a single HUNG finding refers to.
