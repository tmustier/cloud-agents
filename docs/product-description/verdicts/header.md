# Changes and header actions

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| H-1 | fixed | Chat passes no comment handler through Changes/File to Diff for a reader. Preview /a/theirs-read/changes: no line buttons or false acknowledgement. |
| H-2 | fixed | A chat action failure appears in the page notices even if the end of the conversation is out of view (`useAction(report)` and `HeldPresses`). |
| H-3 | fixed | Repeated actions no longer vanish: the occupied slot reports “Another action is still in progress.” Setup changes have an ordered save path and Stop does not queue behind them (`web/chat.tsx`). |
| H-4 | fixed | `useMenuItems` preserves the open menu’s actions in their original slots and disables obsolete ones. Dismiss and reopen for new actions. |
| H-5 | fixed | The menu names the scope and number below it; one press is intentional. The result reports the family stopped, things ended and returned warnings (`stopLabel`, `lossOf`, `api.stopTree`, `src/index.ts`). |
| H-6 | fixed | Mark as unread now calls toList, which goes back to the list or replaces the current route. |
| H-7 | fixed | useChanges reads on demand, on foreground, refresh and run/list changes. A superseded response cannot overwrite the new one. Read/Saved timestamps distinguish live and stored results. |
| H-8 | fixed | Refresh stays available after failure. More opens Changes even without any reading. |
| H-9 | fixed | Below 1200 px Add to message goes back to the chat. Verified at 390 px with a chip and the unsent text. |
| H-10 | fixed | The chip is the sole added comment. Unadded fields survive folding, repeated line press and closing the panel within this chat. Reload or leaving the agent still ends a local field. |
| H-11 | fixed | Line tests selection at click time. A noncollapsed pointer selection does not open the field; keyboard activation works. |
| H-12 | fixed | No stat remains. Roomy panel switches use replacement history rather than pushing each toggle. |
| H-13 | gone | The name is in More and the accessible heading, not a line over the phone chat. No diff counter. Model and level are in the sheet. |
| H-14 | gone | The clipped press target is gone; More is a separate button. |
| H-15 | gone | No narrow subtitle rotates through repository, activity and figures. More has an accessible description. |
| H-16 | fixed | Rename agent has Cancel, rejects blank and unchanged names, retains typed input on errors and closes after success. Previewed with Changes alongside. |
| H-17 | gone | ArchiveButton’s double press is gone. The bar and menu use the same archive action. |
| H-18 | gone | Chat now shows Compacting the conversation… for a manual request or live compaction. See H-29 for the separate failure receipt. |
| H-19 | duplicate | SH-3: controls now require the agent row before assuming ownership. |
| H-20 | duplicate | AR-3 on archived actions, handled by the archive workstream. Chat now has a Restore icon. |
| H-21 | kept | SH-5 covers cost and model. Wide repository and project details are still not repeated above the chat. |
| H-22 | fixed | CSS anchors the desktop popover to More in supporting browsers. Verified with the Changes column in Chrome; older browsers retain the corner fallback. |
| H-23 | kept | Pin changes the list and the next menu label. No extra success message over chat. |
| H-24 | gone | No Changes stat. Show changed files is available without a count. |
| H-25 | fixed | toSend fences code with more backticks than the quoted line contains. test/web.test.ts and narrow preview confirm the chip exports a code block. |
| H-26 | fixed | Changed age wording, singular overflow, previous path, distinct removed-line labels, narrow title and empty messages. The exact diff base is still not printed. |
| H-27 | fixed | Rename only calls showModal when open is false. |
| H-28 | kept | withNews counts other agents, including children, rather than filter families. The two affordances answer different questions. |
| H-29 | fixed | `f5edf49`: `src/timeline-view.ts` now passes Pi’s saved manual compaction error through both updates and snapshots. `web/chat.tsx` shows “Couldn’t compact the conversation:” and the reason, separate from a run failure. Before the fix the update lost the error and Chrome showed only the last answer. `test/timeline.test.ts` and `test/offline.e2e.test.ts` cover acceptance followed by failure, a Worker restart, reopening on a phone, clearing the receipt on successful retry, ordinary success and the immediate too-short refusal (409). |
