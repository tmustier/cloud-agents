# When a press changes something

`npm run test:writes` opens the [preview screens](../../test/ui/write-screens.ts) in Chrome. To replay part of a failure, pass a screen or a path as printed, e.g. `npm run test:writes -- 'Focus → Send 1 of 3 → Skip'`. A path includes its descendants. `PROBE_WRITES=1` tries just refusals and does not follow successful saves.

The [driver](../../scripts/test-writes.ts) gives each attempt a fresh preview. It [finds controls](../../test/ui/write-controls.ts), fills fields and follows new buttons through menus, confirmations and successful saves. A write is identified by the request, not a list of expected buttons. It tries one representative of a repeated control shape, such as the same action on many thread rows.

The [observer](../../test/ui/watch-writes.ts) holds each write. It [checks](../../test/ui/write-result.ts) for a response by about 100 ms, continued feedback while waiting, duplicate dispatch on a second press and movement of unrelated landmarks. It tries five answers:

- A refusal, a lost connection and a request held until the browser deadline. An explanation must be in sight and the entry available to try again, or the outbox must say it is waiting. When there is a retry button it must send the same choice.
- A slow success. The page must settle before it can read the result. Returning an older read, then refreshing, must not put the old state back.
- A success after navigating away. It must not take the reader back or start a late sign-in.

Removing feedback caught Skip, Restore, Reload, Close and both directions of server access. Removing immediate updates caught Restore and Close waiting for the next read. The run also found silent work after closing More, a blank opening portal and a password lost on a refused Skip in Focus.

`npm test` also varies [Save, Remove, Enter and Undo](../../test/dom/writes.property.test.ts), [edited approvals](../../test/dom/writes-approval.property.test.ts), [the ways to answer an approval](../../test/dom/approval-ways.property.test.ts), which are the same on its card and on the whole screen after any edits and notes, [list edits](../../test/dom/list-writes.property.test.ts), [model changes](../../test/chat-choice.property.test.ts) and [bill edits](cost-writes.md). It found competing submits, erased credentials and emails, and saves undone by late answers.

The browser compares visible changes, not the meaning of arbitrary words or an external service's state. `?` lists disabled and device controls, submits without a write and results it cannot distinguish. It skips local navigation, automatic draft, telemetry and seen updates, and shortens Undo and browser deadlines. It covers the preview's reachable states, not every account, field combination, second request of a multi-step action or timing between samples.
