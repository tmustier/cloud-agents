# Archive, Later and Restore

## Summary

**Archive** puts a conversation and the agents below it away, marks the last answers read and ends their watches, schedules and portals. It keeps the conversation. **Later** keeps the work going. **Restore** brings archived conversations back to the list, not the work that was ended. The five seconds of **Undo** are different: they prevent the change from being sent.

Archive is not a permanent file store. A sandbox backup becomes eligible for deletion after a week in the archive. That of an agent another agent started goes three days after it last worked, archived or not. The next visit may start with a fresh machine. The chat, files attached to entries and work already pushed elsewhere have separate lifetimes.

## The simple case

Finish reading a result. Press the tray button in the chat bar. The chat leaves the active list at once and the next one in the list opens in its place, or the one before when it was the last. If the chat was opened from a notification and the successor chat is already directly beneath it in browser history, the page pops back to that preceding chat rather than pushing a duplicate history entry. A small “Archived” notice names it and offers Undo. Open [Archive](../list/places.md) to read it again. The bar now offers “Restore” and the box says “Send to restore”.

A chat with a daily reminder takes a different path. The choice sheet offers “End the schedule and archive” or “Keep it, hide until it has news”. Closing the sheet does neither. The second choice moves the family to Scheduled, under Later. It does not stop the schedule.

## The interaction, event by event

### Starting

The owner can use the bar, More, a list action or a keyboard command (`E`). A settled chat with landed work can offer Archive above the box too, when there is no outstanding work, question, suggestion or resource to end. “Archive all” belongs to Done; it includes the quiet part of that section. A child’s Archive takes its descendants but not its parent or siblings. A busy child counts even when the chat on screen is idle.

### Ending at once

With no work or resources to end, one press is enough. Otherwise the sheet says what is still working or counts the schedules, watches and portals that would end. Its action names the consequence: for example, “Stop it and archive” or “End the schedule and archive”. For a single root, Later is the alternative; for a child or a batch there is Cancel instead. Neither a dismissal nor a cancelled gesture sends anything.

### Becoming a change

A choice starts a five-second countdown on this page. The rows move immediately; the Worker still has the old state. Undo returns the rows, not necessarily the screen the owner left. Restore while a single family is still counting down cancels that archive. For a batch, the page commits the batch first and then restores the named family, leaving the others archived. Bringing an agent back while Later is counting down cancels Later; a failed Later can retry the chosen time. Hiding the page can dispatch the change before the time runs out. On receipt the Worker checks ownership, work in progress and what the page expected to end. A new watch, schedule or portal the page did not account for can cause a refusal. An ordinary Archive cannot silently become a Stop if work has since begun.

### While the agent works

A confirmed stop-and-archive first stops the family. A stopped tool no longer has an approval to decide. A refusal says which agents are still working or waiting for approval. One family’s archival write applies to the family together. Different families in a batch can have different results. The page waits for them all, rereads the list even after a partial failure, and reports an error. Finishing a stop or closing outside resources is not one reversible transaction with writing the archive date.

### When it ends

The conversation and earlier attachments remain readable. There are no active question controls, suggested replies, Pin or Compact in the archived chat. A surviving explicit question reappears on Restore. A structured answer or Skip still travelling from another tab is refused if the agent is already archived when the Worker receives it. Restore takes the target and its descendants. A new message reactivates just its recipient. A live child can therefore be a head in the active list while its parent is under Archived. Neither path reopens an old approval, schedule, watch or portal.

Source: `web/archive.ts`, `web/later-dialog.tsx`, `web/away.ts`, `web/held.tsx`, `web/chat.tsx`, `src/archive.ts`, `src/index.ts`, `src/control.ts` (`archivePlan`, `archiveAgentTree`, `archive`, `restoreAgents`).

## Variants

| | Before | During |
| --- | --- | --- |
| Device | Phone: swipe a row or use the chat. Wide: row actions or bar. | Archive opens the next chat of the list (popping back without duplicating if that preceding chat is already below in history). A phone goes back instead to Scheduled or Archive when the chat was opened from there, and to the list after Later. Undo is shared within the page. |
| State | Working includes an approval and any active descendant. | A new wait can make the original request stale. An archived agent offers Restore instead. |
| Access | Owner controls only. | A shared conversation can disappear from a member’s list on refresh. |
| Kind | An ordinary family, including agents on runners, has one downward scope. | A stopped runner job and an archived conversation are separate. Sandbox retention does not delete a runner’s own folder. |
| Keys | `E` archives when offered; `H` opens Later; Escape dismisses a sheet. | `Z` undoes the latest held press, which might be a different change. |

## Cancel and interrupt

| Event | Before dispatch | After dispatch |
| --- | --- | --- |
| Stop or send | A separate action can change the plan. | Stop does not recall a delivered call. A message can restore its recipient. |
| Navigate; agent ends, asks or fails | The page-wide countdown continues. A new open question alone is not a running tool. | A changed status or a new wait can stop the write. |
| New approval, wake or another device | The local choice is not a reservation. | The latest family state matters. A wait added since the sheet may require a new choice. |
| Reload, hide, close | Hiding flushes holds. A hard kill can lose one. | On return the list shows the Worker’s state. |
| Lost connection or sign-in | A saved page can be behind. | A rejected request or a lost response is not proof of the final state; refresh after signing in. |
| Rename, move, restore, parent Stop | The operation uses identities rather than displayed names. | A parent can put away the same family. Restore resets its quiet clock, not its read cursor. |
| Resize, keyboard, cancelled touch | The sheet can be dismissed without a choice. | The gesture cannot reverse an accepted operation. |

## Interactions with other systems

**Automatic archive.** When the list is maintained, a family can be archived after more than seven days since its last activity, reading or Later deadline. A pin, unread answer, open question, actual work, pending approval, unlanded branch, watch, schedule or current postponement keeps it. An open question stays above a later failure so quiet sweeps spare the chat and helper backups. A read failure alone does not. Open portals alone do not keep a quiet family; they close. This seven-day clock is distinct from the week after archive for sandbox backups, and from the three days without work after which a child’s backup goes even while it is in the list. A child that is at work, asks something or has a watch or schedule keeps its backup.

**Agent-initiated archive.** An agent can request that it be put away at the end. Active descendants, schedules and watches prevent that path. Its own outstanding question or an uncertain judgment on an answer owed to the owner keeps it visible. A quiet turn can still be put away. Owner Archive can put an idle question away deliberately.

**Other interfaces.** The page’s sheet and countdown are local. A command-line request does not pass through either. Pi rolls back a local archive if the Worker reports the agent busy instead of stopping the family. See [CLI](../interfaces/cli.md), [Pi](../interfaces/pi-plugin.md) and [the interrupt table](../cross-cutting/interrupts.md).

Source: `src/quiet.ts`, `src/agent-rows.ts` (`writeRestored`, `withOldBackups`, `helpersWithOldBackups`), `src/control.ts` (`archiveQuiet`, `archiveAtRest`, `#deleteOldBackups`), `src/agent.ts` (`#archiveIfAsked`).

## Edge cases

- **Duplicate history avoided:** archiving a notification-opened chat whose next destination is already the previous history entry pops back instead of pushing a second copy of that chat.
- **Partial batch failure:** in "Archive all", each family is processed independently; the list refreshes afterward and reports any failures.
- **Quiet sweep vs open question:** a chat with an open `ask_owner` question is spared from automatic archiving even if a subsequent run failed.
