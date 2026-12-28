# What still goes wrong

## The result, 28 December

The original review counted headings. **425 were findings; 44 were state-machine notes**, including two different P23s. The [machine crosswalk](state-machines.md#the-44-additions-by-original-note) accounts for all 44. The earlier pilot (B-01–B-24) overlapping these areas is reconciled below, not added again.

| Population | Entries | Fixed | Gone | Duplicate | Left |
| --- | ---: | ---: | ---: | ---: | ---: |
| 26 December findings | 425 | 179 | 63 | 34 | 149 |
| Of those, high or partly high | 56 | 39 | 6 | 6 | 5 |
| Of those, medium | 194 | 80 | 28 | 17 | 69 |
| Of those, low | 175 | 60 | 29 | 11 | 75 |
| Additional findings in this pass | 25 | 24 | 0 | 0 | 1 |

**Fixed** means a change in this review addresses the stated problem. **Gone** means the premise no longer held on recheck, often because the product changed independently. **Duplicate** directs the reader to the deciding finding, which itself can be left open. **Left** includes partial repairs, feature requests and conscious trade-offs as well as defects. Counts are of reports, not code changes or distinct bugs. The severity rows take the highest original label within each heading, not a new assessment of today’s harm (S22’s individual points all say low). Some high reports cover several effects; AP-17 has a high part alongside 55 high headings. S10 still describes stale copies of Slack cards even though S11 resolves the clipped text and link.

[All 149 recommendations](remaining.md): 22 reports worth fixing next, 121 to leave for now and six that reduce to three choices about alerts and sharing.

## What remains most important

| ID | What can still happen | Why it remains |
| --- | --- | --- |
| [G-3](verdicts/global.md) | A push provider accepts a full alert for one device, Slack stays silent, and the owner may never notice. | Acceptance is not a read receipt. Sending both unconditionally changes the notification policy. S19 and AP-16 describe the same choice. |
| [PI-05](verdicts/pi.md) | A result read in Pi can still appear unread on the page. | The plugin does not receive proof of the visible end of Pi’s transcript. Opening a session is not that proof. |
| [PI-06](verdicts/pi.md) | Pi’s own list does not show the Worker’s complete attention queue. | The plugin controls cloud placement, not every Pi row or the Inbox. An additional inbox would be a separate product surface. |
| [SH-1](verdicts/sharing.md) | A writer on someone else’s agent has no personal answer mark. | The Worker keeps the owner’s cursor. A writer-specific cursor and delivery policy would be different data, not a copy of the owner’s private attention. |
| [S4](verdicts/slack.md) | A Slack requester hears the answer to their message, not all later scheduled or page work. | Replies are addressed per operation. Mirroring later prompts to a channel could reveal unrelated work. |

Other limitations worth knowing: approval alerts have no separate retry/reminder queue (AP-15, G-8); a saved list can outlive a failed refresh (L28); manual compaction has no durable receipt for a late failure (H-29); an unsent card edit is not a synced draft; and automatic forwarding of a child’s later result is not implemented (INS-1). The child is told how to send that result to its parent. Forwarding every subsequent turn would need recipient identity, retry and loop handling.

## The common causes

| What the original reports shared | What changed and what to check |
| --- | --- |
| A decision looked like a string, not a particular request. AP-1–5, AP-10–11, AP-20–21, L2, S9–11, SE-17, CLI-26, B-11. | Approval identity includes agent and task; withdrawal ends the old task. A repeated decision delivers what was actually recorded. A suggested Yes names the answer that offered it. Reopen the same call or ask the same words twice and press the **older** button. [Approval evidence](verdicts/approvals.md). |
| The app used several meanings of Stop. SE-1–8, SE-16, TR-1, SH-6, L1, L19, H-5, B-05/16. | The square interrupts a run. The menu counts the subtree; the result reports what ended. A delayed earlier send cannot abort a later turn. Unconsumed human inputs, including another writer’s, remain as withdrawals, not invisible queued work. An already finished child retains its question. [Sending evidence](verdicts/composing.md). |
| A guess, a read and an explicit answer were treated alike. B-02/03/07/11/23, W-28, NS-12–16, AR-17. | Reading clears a guess. The Worker checks the exact set of questions, and already archived conversations reject late structured presses. Revised consequences change identity. A reader can skip, edit an option’s own words or answer only part of a group. [Questions](chat/next-steps.md). |
| A reversible-looking action destroyed work. AR-1–7, AR-10–12, L29, W-1/8/9, PI-01. | Archive names what it would end and checks the plan. Holds can prevent dispatch, not reverse it. A failed family does not prevent refreshing a batch. Pi rolls back a refused archive. Restore resets the quiet clock. [Archive evidence](verdicts/archive.md). |
| The list summarised one thing and acted on another. L3–6, L10–13, L17, L26–32, PD-1, B-07/08. | Use the same family, live/archived split and child ordering. A read gesture targets the relevant child. Closing a fold or removing the last project cannot leave an unreachable selection. The phone + moves out of the way during a swipe. [List evidence](verdicts/list.md). |
| A second tap or late completion changed the wrong object. ST2–7/24–26, CO-1, SE-12, MC-1, H-2–4, G-31. | Start and send receipts are checked by id. Returning after a failed start and going elsewhere during a successful one are different. Model changes are ordered. An obsolete menu choice loses its action, not its slot. [Start evidence](verdicts/start.md). |
| Authority was unclear or a form did more than it said. S-1–5, S-29, SH-3/5/6, H-1, ST10–14. | Creation checks the secret’s identity. Editing a member preserves disabled status. Workspace prompting is a staged choice naming whose tools and cost are involved. Move explains the affected family. Read-only Changes cannot offer a comment. [Settings](verdicts/settings.md) and [sharing](verdicts/sharing.md). |
| State was present but the person could not see or use it. TR-17/20/30, H-7–12, W-5/6/14/18–21, PD-2, S-30. | Stale chat feedback, wake labels, file notes outside the fold, panels with a return route, and a photo viewer above the expanded map. Usage points to the current Settings. [Transcript](verdicts/transcript.md) and [panels](verdicts/waking.md). |
| Other clients had different clocks or recipients. INS-1/2, PI-01–06, S3/4/9/10/11, CLI-1/8/26/27. | Named handoff for a waiting child, deduplicated Slack inputs, better CLI lookup and scope, and Pi session placement independent of the last borrowed folder. Delivery outside the app still has the limits above. [Instructions](verdicts/instructions.md). |

## Every area

The left link retains the original wording, steps and severity, including historical expectations that no longer apply. The right link gives the verdict and evidence for each ID. Columns count original findings only; additional IDs are below. `S-1` is Settings and `S1` is Slack.

| Original notes | Entries | Fixed | Gone | Duplicate | Left | Decisions |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [approvals](raw/approvals.md) | 30 | 8 | 10 | 4 | 8 | [approvals](verdicts/approvals.md) |
| [cli](raw/cli.md) | 25 | 16 | 1 | 1 | 7 | [cli](verdicts/cli.md) |
| [composing](raw/composing.md) | 32 | 13 | 1 | 6 | 12 | [composing](verdicts/composing.md) |
| [global](raw/global.md) | 30 | 8 | 4 | 1 | 17 | [global](verdicts/global.md) |
| [header](raw/header.md) | 28 | 17 | 6 | 2 | 3 | [header](verdicts/header.md) |
| [instructions](raw/instructions.md) | 22 | 10 | 5 | 2 | 5 | [instructions](verdicts/instructions.md) |
| [list](raw/list.md) | 30 | 12 | 10 | 3 | 5 | [list](verdicts/list.md) |
| [phone-and-desktop](raw/phone-and-desktop.md) | 31 | 13 | 5 | 5 | 8 | [phone-and-desktop](verdicts/phone-and-desktop.md) |
| [pi](raw/pi.md) | 29 | 6 | 0 | 1 | 22 | [pi](verdicts/pi.md) |
| [settings](raw/settings.md) | 28 | 14 | 3 | 0 | 11 | [settings](verdicts/settings.md) |
| [sharing](raw/sharing.md) | 37 | 15 | 5 | 5 | 12 | [archive](verdicts/archive.md) · [sharing](verdicts/sharing.md) |
| [slack](raw/slack.md) | 22 | 10 | 0 | 2 | 10 | [slack](verdicts/slack.md) |
| [start](raw/start.md) | 23 | 11 | 4 | 1 | 7 | [start](verdicts/start.md) |
| [transcript](raw/transcript.md) | 28 | 15 | 2 | 0 | 11 | [transcript](verdicts/transcript.md) |
| [waking](raw/waking.md) | 30 | 11 | 7 | 1 | 11 | [waking](verdicts/waking.md) |

### Additional findings

| IDs | Evidence |
| --- | --- |
| AP-20, AP-21, NS-12, NS-13, NS-14, NS-15, NS-16 | [approvals](verdicts/approvals.md) |
| AR-17 | [archive](verdicts/archive.md) |
| CLI-26, CLI-27 | [cli](verdicts/cli.md) |
| SE-19, SE-20, CO-15 | [composing](verdicts/composing.md) |
| G-31 | [global](verdicts/global.md) |
| H-29 | [header](verdicts/header.md) |
| L31, L32 | [list](verdicts/list.md) |
| S-29, S-30 | [settings](verdicts/settings.md) |
| S23 | [slack](verdicts/slack.md) |
| ST24, ST25, ST26 | [start](verdicts/start.md) |
| TR-29, TR-30 | [transcript](verdicts/transcript.md) |

### Pilot B-01 to B-24

The [original pilot](https://github.com/tmustier/cloud-agents/blob/6ac2e7d/docs/product-description/bug-triage.md) is the historical reproduction record. These are cross-references, not extra rows in the totals.

| ID | Current reading | Evidence |
| --- | --- | --- |
| B-01 | Changed. Waiting for approval is busy, but waiting on a person still has priority in the list. | AP-5, AP-9; `isAgentBusy`, `moveOf`. |
| B-02 | Gone. Quiet for days on the page is a Done fold, not a hiding place for open questions. | `isResting` in `web/sections.ts`; AR-5. |
| B-03 | Fixed for explicit questions. Wakes are not owner answers; an inferred question can be assessed again. | W-28, NS-15/16; `#runAsked`. |
| B-04 | Changed. Status and move can now be shown together. Not every client uses every field. | [CLI](interfaces/cli.md), [Slack](interfaces/slack.md), `moveOf`. |
| B-05 | Changed. Stop actor and withdrawals in the transcript, consequence and warning feedback after menu Stop. Not a historical list of lost resources. | H-5, TR-1, L19. |
| B-06 | Gone on the page. Done and quiet sweeping do not require a repository. | `sectionOf`, `quietFamilies`. |
| B-07 | Changed. Read-through covers indirect children. A child can still need the owner in its own right. The row’s time and boldness need not both be the family’s. | L13, L17, L18; `writeSeenBelow`. |
| B-08 | Gone on the page. Section and mark share the family’s `signOf`; an active run can take priority over unread. | `web/sections.ts`, `clients/pi-roam/agent-groups.ts`. |
| B-09 | Changed. A real child ask can surface. Ordinary reports to a parent and automatic alerts have different recipients. | G-24, INS-1/8. |
| B-10 | Left. Ended and assessed still arrive separately. The list deliberately omits routine status prose. | M2; `#report` and `#judgeRun`. |
| B-11 | Fixed. No answer buttons in the list. A stale chat Yes cannot answer the next question, even when the next one also offers Yes. | `suggestedFor`, NS-4/15; delayed HTTP regression. |
| B-12 | Gone in the list. Immediate chat suggestions hide on submission; held questions offer Undo. | P8, P9. |
| B-13 | Fixed. A reconnecting chat identifies the gap and cannot supply a new read receipt. | TR-17, `settledEntry`. |
| B-14 | Partly fixed. A failed list read can show its age. Scrolling can leave that message out of view. | L28. |
| B-15 | Kept. Matching stream and list is intentional. A trailing compaction summary need not invalidate the previous answer. | `repliesAt`, NS-11. |
| B-16 | Fixed for the two page controls. Only the count-bearing menu item stops descendants. Slack has no light Stop. | H-5, L1, S8. |
| B-17 | Changed. Waiting, Working, Held up, Scheduled and approval are different things. Not every client names them alike. | [Glossary](glossary.md), W-2. |
| B-18 | Left. Client verbs and action vocabulary still differ. | AP-19, CLI-13, W-27. |
| B-19 | Changed. The old state filter is gone. A Back count still counts other agents, not the families needing attention. | L8, H-28. |
| B-20 | Fixed on the page. Warn before losing work; Undo prevents the loss. The decision is not deferred until Restore. | AR-1, W-8, L29. |
| B-21 | Kept and explained. Restore includes descendants; a message targets one agent. | AR-4, SE-18, CLI-24. |
| B-22 | Kept. Maintenance on a list read checks quiet families periodically, not at the exact anniversary. | `Control.pageList`, `archiveQuiet`. |
| B-23 | Left. Visible, settled end is evidence of presentation, not human attention. | `useEndSeen`, PI-05. |
| B-24 | Left. Shared writers still have no separate unread cursor. | SH-1, SH-2. |

See [verification](verification/README.md) for what the checks cover, and [interrupts](cross-cutting/interrupts.md) for behaviour across features.
