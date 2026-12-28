# Archive, stop and restore

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| AR-1 | fixed | The Archive sheet names the schedules, watches and portals that would end, with an alternative to hide a single family until news. The page sends the identities it saw. A newly discovered resource forces another look. Offline: scheduled chat, both outcomes, stale request. |
| AR-2 | fixed | Page entry points, including batch, now share the decision and five-second Undo. Ordinary Archive needs one press; ending work gets a sheet (`useAskArchive`, `useArchive`). |
| AR-3 | fixed | Restore in the bar and “Send to restore” in the box. Archived chats no longer show suggested replies, Pin, Compact or active question buttons. Verified a question returned after Restore. |
| AR-4 | kept | Writing restores the recipient; Restore includes descendants, not ancestors. Automatically reinstating relatives could bring back unrelated work. Separate list trees keep both halves reachable (L12). |
| AR-5 | gone | `quietFamilies` now keeps a family with an open question even if read. A read failure with no outstanding action can still age out; the previous failure remains in the conversation. |
| AR-6 | fixed | `writeRestored` resets the quiet clock, without marking new work read or refreshing unarchived rows. `test/agent-rows.test.ts`. |
| AR-7 | duplicate | INS-9. Explicit questions and an unjudged answer owed to the owner prevent self-archive. |
| AR-8 | kept | A deliberate archive still counts as read. The tool result is in the work, not a second announcement to the owner. The description states that consequence. |
| AR-9 | kept | A narrow chat returns to the list; a wide chat can move to another conversation. A list swipe leaves the list present. Kept the distinct destinations for each layout. |
| AR-10 | fixed | A 409 explains “Still working or waiting for approval” with names. A stale set of things to end gets a different error. Failures remain visible after navigation. |
| AR-11 | fixed | The page waits for an owner row before offering Archive. A missing row does not confer ownership (`Chat`, `isMine`). |
| AR-12 | fixed | Page requests check live work and what would end, then check the reported family and resources again at the write. A new schedule was refused in the offline test. Work starting after the write can still restore a chat. |
| AR-13 | gone | A fine pointer or keyboard can expose the row actions (`Under`). On a phone, swipe or use the chat menu. A real screen reader was not tested. |
| AR-14 | kept | An archived family is grouped separately and has Restore. Historical status, especially a failed run or a pin, is not erased. Kept history distinct from a new request for attention. |
| AR-15 | duplicate | PI-01. The plugin no longer stops a family just to put a session away; refusal is reflected in Pi. |
| AR-16 | duplicate | L9. Archive all takes both visible and quiet Done families, without a special exemption for the current selection. |
| AR-17 | fixed | A delayed structured answer or Skip reaching an already archived agent is also refused with 409. New: explicit unanswered cards still allowed one-press reactivation of an archived chat after the suggested replies had been removed. Red→green offline test and matching 402 px screenshots. Restore retains the question. |
