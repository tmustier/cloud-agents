# The agent’s point of view

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| INS-1 | fixed | The preamble names the parent and its id, says which answer returns automatically and explains how to send a later result after a wait. Delivery is still to the requester of each operation (`buildPreamble`, `flushReplies`). |
| INS-2 | fixed | A wait with nothing to report can end in `NO_REPLY` without a new unread answer; the preamble now explains that case too. A real progress report can still be unread. No attempt to classify every “I’ll check” as silence. |
| INS-3 | gone | `quietOutcome` retains the previous outcome and `writeReport` advances a read cursor across a quiet wake. The page suppresses a bare NO_REPLY. Prose about no change is still prose. |
| INS-4 | fixed | The preamble now explains what the small model reads, what it labels and when an alert might be shortened. The row no longer has Yes/No buttons. |
| INS-5 | fixed | `buildPreamble` takes judge and alert lengths from `src/outcome.ts` and warns about shorter phone notifications. A first-line fallback and device-specific excerpts remain different by design. |
| INS-6 | duplicate | SH-2. Personal delivery and reading state for each participant would need to be separate from the owner’s. The preamble now distinguishes a member’s request from the account charged. |
| INS-7 | gone | `sharingAnswer` groups operations to the same recipient. `isNothing` suppresses a bare NO_REPLY to asynchronous messages but still returns a child start’s result. Repeated substantive replies can still wake the sender. |
| INS-8 | gone | Only user messages or non-agent wakes of a root are ordinarily owed. A root can report useful news; a silent turn preserves its prior outcome. `Agent.#submit`, `#judgeRun`. |
| INS-9 | fixed | An unjudged answer owed to the owner and any open explicit ask keep the chat in view. The tool states the uncertainty exception. Offline tests compare a normal no-judge answer and `/quiet`; a user may still archive manually. |
| INS-10 | kept | A failed direct alert tells the agent it did not reach the owner. The failure remains in the folded step, not a separate permanent notification in chat. |
| INS-11 | fixed | Direct alerts record the question IDs whose text they repeated, or the exact answer. A different question or later failure still qualifies. `alertReceipt` and `alreadyAlerted` in `src/outcome.ts`; the offline Slack service received both a direct alert and a different final question, but only one copy of a repeated question. |
| INS-12 | duplicate | TR-20. Single-file notes appear under the attachment with the work folded. The matched before/after caption stays separate. |
| INS-13 | fixed | Runner schedule tools accept messages, not sandbox scripts; the cloud-only network control is omitted. The file list and truncation receipt name the local machine. `test/offline.e2e.test.ts` examines the actual schemas offered to the model in each case. `test/timeline.test.ts` checks both generations of attachment headers. |
| INS-14 | fixed | The judge prompt now includes the character bounds used by `parseVerdict` alongside the word targets. Input remains validated even if the model ignores them. |
| INS-15 | fixed | Watchdog instructions describe checking progress rather than asking for an unused narrative. A stopped call identifies the watchdog and owner, not “wut” (`src/watchdog.ts`, offline interruption test). |
| INS-16 | kept | Replacement notices still arrive with a coding tool, not all tools. The agent may report lost edits, but there is no independent record of which unbacked writes existed. |
| INS-17 | fixed | `buildPreamble` explains source, author, requester and reply routing. A message from the owner need not carry a transport label. Pi has its own sender envelope. |
| INS-18 | fixed | `unsureVerdict` now drops the routing line and keeps underscores in identifiers. Red→green `test/outcome.test.ts`. Reading clears the provisional need. |
| INS-19 | fixed | The stop event carries its actor (member, owner, agent id or Slack). A stop of an idle agent that ended no run is not fabricated as an interrupted turn. `Agent.#abortAndRecord`, timeline and shared client model. |
| INS-20 | gone | No Ship command injects repository instructions. |
| INS-21 | gone | `withDoing` supplies a short description to bash and `stepOf` prefers it when present. A raw command can still be the fallback. |
| INS-22 | fixed | `lastSaid` checks the latest assistant message, not the latest nonempty text. `test/last-said.test.ts` checks the judge, alert text, shared list/CLI line and chat fold. A failed phone preview kept the provider error visible and the progress text inside “Ran a command”. |
