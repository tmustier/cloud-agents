# Composing and sending

Compared [December 26](../raw/composing.md) with `8fc68b4` and the changes in `899fe9d`. “Left” includes findings with a remaining product choice. Offline Worker checks used Chrome with a stand-in model.

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| SE-1 | fixed | `Agent.stop` and run-only `abort` share `#abortRun`. Each human input the harness actually withdraws is recorded without model input. A family Stop no longer depends on a page catching the reply. |
| SE-2 | fixed | The Worker uses the abort receipt, not the pressing tab’s live queue. Reopened a stopped chat and saw the retained withdrawal. |
| SE-3 | fixed | File metadata travels into the passive record; `Files` draws it. Stopped with `test.txt` queued at 390 px, saw the card in the withdrawn bubble there and at 1440 px. |
| SE-4 | fixed | Both Stops interrupt immediately. `stopNow` follows any outstanding local sends with a check of just their ids. `test/phone.test.ts` and the offline guarded-abort case cover this ordering. This cannot recall requests from another device or a timed-out connection. |
| SE-5 | fixed | `recoverDraft` checks stored message keys against entries and queue. Delayed the HTTP response 20 seconds after acceptance, reloaded: no duplicate in the editor. `test/drafts.test.ts` covers two identical bodies with different keys. |
| SE-6 | fixed | `MessageBox` keeps the square available independently of editor contents. Verified Stop with an unsent draft. |
| SE-7 | fixed | The timed swap and its animation are removed. Stop sits before the voice controls, not at Send’s old position. |
| SE-8 | duplicate | TR-1 records interruption even if partial prose survives. No attribution of the stopping party was inferred from the message sender. |
| SE-9 | left | The approval-specific case is AP-5. Ordinary steers can still wait an unknown time behind a step. A time estimate would not follow from the queue; `StepsRow` instead reflects running and waiting tools. |
| SE-10 | gone | At the base, `Chat.post` already requests steering on normal Send, even before the running state arrives. Hold, right-click or Alt+Enter explicitly requests follow-up. |
| SE-11 | left | An edited body or file list is a new message; reusing the key would silently discard the edit. Exact pending keys survive reload (SE-5); a combined restored draft cannot reuse multiple keys. |
| SE-12 | fixed | `useSending` and `Chat` match the exact key in queued, accepted and withdrawn entries, including retries older than the local press. No text-only or four-second duplicate on a matching receipt. |
| SE-13 | fixed | `web/sending.ts` keeps per-agent delivery order and visible pending sends outside the mounted chat. `test/phone.test.ts` exercises serialisation even after a rejection. |
| SE-14 | left | Timeout wording is now human-readable (`problemOf`). A failed-send notice remains until editing or retry; connectivity alone does not mean a failed send was delivered. |
| SE-15 | left | There is no general recall after dispatch. Cancelling fetch cannot undo server acceptance. SE-4 catches outstanding sends by id; withdrawal applies only while waiting. |
| SE-16 | duplicate | SE-2 records the original author and text on the Worker, never transfers another participant’s input into a draft. |
| SE-17 | duplicate | AP-1 and AP-2 own the lifetime of the approval and late decisions. |
| SE-18 | fixed | “Send to restore” in the archived composer now says what submission will do. Only the recipient is restored. Offline archived-question regression. |
| CO-1 | fixed | `Control` removes the submitted revision. An untouched box rechecks on focus and new receipts. Sent in one of two tabs, checked both after reload/focus: both empty. Concurrent edits remain separate (CO-11). |
| CO-2 | duplicate | NS-9. Next steps hide during composition; the explicit question remains. |
| CO-3 | left | `MessageChipView` still uses a paperclip for file and path. Selected chips can be deleted; adding a separate touch control inside the shared rich editor needs a chip design. |
| CO-4 | left | `Suggestions` fetches on opening and `Sandbox.listFiles` starts a sandbox. The on-demand listing has no offline index; delaying it would change when suggestions exist. |
| CO-5 | duplicate | G-2 covers unknown slash text; B-16 and the header/menu action cover the scope of stopping. `Chat.commands` reuses the same actions. |
| CO-6 | left | Composer uses Enter on fine pointers and modified Enter on coarse pointers. Changes uses a multiline comment field. Unifying the shortcuts would replace existing keyboard conventions. |
| CO-7 | left | `Chat.quote` retains the whole answer behind an 80-character label. Quoting a selection instead would change the payload and needs an explicit selection path. |
| CO-8 | duplicate | H-9 and H-10 cover returning from Changes and keeping line notes in sync with the chip. |
| CO-9 | left | `Said` draws quotations but otherwise displays the exact plain text sent. Rendering all user Markdown would also interpret literal code and paths. |
| CO-10 | left | `Chip.Progress` announces an upload and blocks Send; `save` still has no visible draft status. A durable save indicator would be new UI. |
| CO-11 | fixed | `Control.editDraft` replaces only the named base revision. Two offline Chrome clients with opposite one-day clock offsets edited the same draft, switched between copies, sent one and reopened the other. `test/offline.e2e.test.ts` also covers concurrent saves, migration, stale clear and stale send. |
| CO-12 | fixed | `attach` no longer prefixes a refusal already naming its file. Drop remains scoped to the editor; other chat surfaces can have independent interactions. |
| CO-13 | left | Removing an upload chip aborts an unfinished request, not a completed file record. Deleting stored files safely requires knowing which other drafts and messages still refer to them. |
| CO-14 | fixed | `newerDraft` checks that the calling effect is current and untouched before writing tab storage. The second development tab displayed the saved draft on its first open. |
| SE-19 | fixed | New: a lost reply after confirmed acceptance could still restore the message. `MessageBox` now checks received IDs in the failure path before returning anything to the editor. |
| CO-15 | fixed | New: stopping via live speech ignored the text returned by the old box-only stop handler. The common Worker record now preserves those withdrawals without depending on any editor. |
| SE-20 | fixed | New: the next send from the same page could join the run that a late Stop was about to interrupt. `web/sending.ts` keeps the immediate Stop and its catch-up in the same per-agent order as sends. `test/phone.test.ts` verifies the order during a late send and after failure. |
