# Archiving and restoring

## Summary

Archiving puts an agent away. It leaves every group of the list but "Archived" (at the bottom, folded), every filter and count, and other members' lists. Nothing is deleted: its conversation opens as before, and a message to it brings it back. Archiving always takes an agent *with every agent below it*, and is refused while any of them is busy.

Four parties archive: the owner (six ways in the page, plus the command line and Pi), the agent itself (it asks to be archived "once this turn has ended"), another agent of the same owner, and time (a family that has been at rest and unlooked-at for seven days). Three things restore: "Restore" (the agent and everything below it), any message the agent accepts (that one agent only), and the agent becoming busy for any reason (that one agent only).

Archiving is treated by the page as light and reversible: one press in most places, no confirmation text, no undo. It is not fully reversible. It ends the family's schedules and watches "for good" and closes its portals, and restoring brings none of them back. Nothing in the page says so, before or after.

## The simple case

The owner has "Trains to Lisbon" open on a desktop. In the title bar, between the Desktop icon and ⋯, is a small box-with-arrow icon (tooltip "Archive"). They press it. The icon becomes a filled button reading "Archive" in the same spot. They press again. The chat closes and the page shows what it shows at `/` (on a wide page the new-agent screen; on a narrow page the list). The agent's row is gone from "No project"; the "Archived" heading at the bottom of the list counts one more.

Later they unfold "Archived", open the agent, and type "And by night train?". The message sends like any other. The row leaves "Archived" and appears at the top of "No project", working.

Seen in the preview at 1440×900 (the two presses, the landing place) and in the offline Worker (a message restoring an archived agent).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> listed
    listed --> armed : press the Archive icon in the title bar
    armed --> listed : 3 s pass, or a press anywhere else
    armed --> asking : second press on the same spot (not within 0.25 s)
    listed --> asking : ⋯ "Archive", swipe "Archive", next step "Archive", ⌘⇧E, "Archive done", CLI, Pi (one action each)
    asking --> archived : no member of the family is busy
    asking --> listed : refused, "still running: names"
    listed --> to_archive_itself : the agent calls agent_archive on itself, nothing below it is busy
    to_archive_itself --> listed : a message is accepted, the run fails or is stopped, the judge finds a question, or a child is busy at the end
    to_archive_itself --> archived : the run ends answered and the judge finds no question, or cannot tell
    listed --> archived : another agent calls agent_archive with its id
    listed --> archived : 7 days at rest, read, unpinned, nothing waiting (checked when the list is read)
    archived --> listed : "Restore" (with everything below it)
    archived --> listed : a message is accepted (this agent alone)
    archived --> listed : it reports itself busy (this agent alone)
```

### Starting

Every way to archive, what it takes, and where it leaves the owner. "Family" means the agent the action is on and every agent below it; an action on a child takes the child's family, not its parent.

| Way | Where | Presses | Offered when | Afterwards the owner is |
| --- | --- | --- | --- | --- |
| The Archive icon | Chat title bar, both layouts | Two on the same spot: the first turns the icon into an "Archive" button (accessible name "Press again to archive") for 3 seconds; a second press sooner than 0.25 s is ignored as a bounce; a press anywhere else disarms | Own agent, not archived, the chat says it is not busy, and the list shows no busy member in its family | At the list: browser Back if the chat was opened from the list, otherwise the address is replaced by `/` |
| "Archive" in ⋯ | The popover (wide) or the bottom sheet (narrow), last item, under a rule | One | The same | The same |
| ⌘⇧E / Ctrl+Shift+E | Anywhere in the page while a chat is open and the keyboard is on the page or in an empty message box | One chord | The same | The same |
| "Archive" in the palette | ⌘K → Actions | One | The same | The same |
| "Archive" among the next steps | Above the message box | One | Own agent at rest whose family's branches are all *over* (merged, released or closed), not archived, nothing busy below, and no reply just sent | In the next agent with news (needs you first, then most recent), or at the list if there is none. The address is replaced, so Back does not return to the archived chat |
| Swipe left, then "Archive" | A row in the list, touch only | A swipe to reveal "Pin" and "Archive", then one press | Own agent, not archived, no busy member in its family (otherwise only "Pin" shows) | Where they were. If that agent is open beside the list (a wide touch screen), its chat stays open |
| "Archive done" | At the right of a group's "*n* done · *m* quiet" line | One, for all of them | The group has at least one family with the green tick in its resting fold | Where they were |
| `cloud-agents archive <id>` | Command line | — | Always | Prints `{"archived":[ids]}` |
| Archiving the session | Pi | — | A session that shows a cloud agent | In Pi |
| `agent_archive` with no ids | The agent, about itself | — | See "Archiving itself" | Nowhere: nothing tells the owner |
| `agent_archive` with ids | Any agent of the owner's, about any other | — | Always; refused per id while busy | Nowhere |
| Seven days | The Worker | — | See "After seven days" | Nowhere |

Not offered: no archive from a row with a pointer (a wide page with a mouse can archive only from the chat or with "Archive done"); nothing in Slack; nothing for an agent shared by someone else.

The two-press icon and the one-press "Archive" next step can be on screen together ([picture](../pictures/sharing/two-archive-buttons-one-press-and-two-press-390.png)).

### Ending at once

- The armed icon times out after 3 seconds or is disarmed by a press elsewhere. Nothing was sent.
- **Refusal.** The Worker archives a family only if none of its members is `running` or `waiting_approval` as last reported. Otherwise it answers "still running: *name*, *name*" and changes nothing. The page tries to make that unreachable by hiding its archive controls when the list shows a busy member or one with an approval waiting; it is reached when the list is up to 5 seconds old, or was never loaded (a chat opened by its address shows the Archive icon until the list arrives, whatever the agent is doing). The words then appear as a red notice: at the end of the conversation (icon, ⋯, shortcut), above the next steps, above the list's rows (swipe), or under the group's resting line ("Archive done"). Seen through the API and CLI in the offline Worker: `409 still running: Say cheese`, for a child that was waiting for an approval, a state the page nowhere else calls "running".
- "Archive done" archives its families one after another and stops at the first refusal; those before it are archived, those after are not, and the one notice names only the busy agent.

### Becoming a run

There is no run. The request leaves the page at the press (the second press, for the icon). The Worker, in one step: marks every member of the family archived (keeping the time of an earlier archiving if one was already archived), and sets each one's *seen through* to its *said through*, so nothing in the family is unread. Then, member by member: ends every watch (GitHub and Worker), ends every schedule, closes every portal.

What cannot be taken back: the schedules, the watches and the portals. A daily routine archived by a slip of the thumb is, after "Restore", an agent with no schedule and no sign that it had one, except in its conversation. Seen in the offline Worker: an agent with a schedule chip "Sun 27 Dec, 06:43" archived by the two-press icon with no words about the schedule; after "restore" its schedules were empty.

Also not undone by restoring: "unread". What is kept: the conversation, files, the sandbox's saved files, cost, name, project, pin, sharing, landings, and whether its last answer asked something.

### While the agent works

An archived agent is at rest by definition; if it ever reports itself busy it stops being archived. So this phase is the time *between* a request to archive and the archiving, which exists only when the agent asks for itself.

**Archiving itself.** The agent's tool says: "Leave out `ids` to archive yourself once this turn has ended, unless it fails, asks your owner something or gets another message. Use it when your owner or your task asks for it, not merely because you are done: an archived agent's last message counts as read." At the call: if any agent below it is busy, it is told "Not archived: *name* (*id*). Still at work: *names*." and nothing is noted. Otherwise it is told "You will be archived once this turn has ended." and goes on working. From then until the end the request is forgotten, silently, by: any message being accepted (from the owner, a member, another agent, a child's report, a schedule, a watch), the run failing, the run being stopped. Nothing on the row or in the chat shows that an agent has asked to be archived; the owner can find it only by opening the step in the conversation.

### When it ends

**Archiving itself, continued.** When the run ends with an answer the Worker waits for the *judge* (seconds, at most about a minute). If the judge says the answer asks the owner something, the request is dropped and the agent stays, needing the owner. If it says the answer asks nothing, **or if it could not tell**, the family is archived. If an agent below it has become busy meanwhile, the archiving is refused and the request dropped, with nobody told. In the gap before the judge returns, the row is in its group as unread (blue dot, bold); then it is in "Archived", read. The owner who was not looking at that moment never sees the last answer marked as new: "an archived agent's last message counts as read" by design. No alert is sent.

Seen in the offline Worker: an agent told `/agent_archive {}` answered "You will be archived once this turn has ended." and was under "Archived" within seconds, although the stand-in judge cannot judge (every other agent there shows "?" for the same reason) ([picture](../pictures/sharing/self-archived-with-unsure-verdict-offline-1440.png)).

**After seven days.** Each time the owner's list is read by anything (the page every 5 seconds while visible, `cloud-agents ls`, Pi), the Worker first archives every top-level family in which no member is busy, has an approval waiting, is unread, is pinned, has a watch or a schedule, or has a branch that is not yet *over*, and whose most recent activity or look, across all members, is more than seven days old. Nothing announces it: no message in the conversation, no notice, no count of what was swept. Portals of the swept agents are closed. A *question that was read and never answered* does not keep an agent, nor does a failure that was seen: both are archived after seven days, and archiving puts the "?" or "!" away. An open portal does not keep one either.

**What the owner is left with, in the list.** The "Archived" group: last in the list, folded by default (remembered per device), heading "Archived" with a count while folded. Unfolded, its rows look exactly like live rows, not dimmed: name, time since the agent last did something (not since it was archived), the same grey line, children under "*n* agents". They are ordered by last activity. There is no resting fold. An archived row can still carry a green tick (its branches are over), and bold with a blue dot if the owner marked it unread; it never carries "?" or "!", and no "Yes"/"No" (see "What `503c472` did"). A failed agent's line still reads "Failed: *reason*", in grey. Archived agents are in no filter or count, not in the back button's "*n* with news", not fetched ahead, not among the palette's recent agents; a search finds them and labels the result "Archived · 2d".

**What the owner is left with, in the chat.** An archived agent's chat has no word "archived" in it. The differences from a live one: no Archive icon, no Desktop icon or door, no chips (they were ended), and "Restore" as the last item of ⋯ where "Archive" was. Everything else is there and works: the message box with "Message this agent", the model pickers, "Rename", "Share", "Move", "Pin" (which has no visible effect until restored), "Mark as unread", "Compact the conversation", Changes. The next steps are still offered: suggested replies including "Yes" and "No", "Ship", "Review" ([picture](../pictures/sharing/archived-agent-chat-still-offers-yes-no-ship-review-1440.png)).

**Restoring.**

| Way | Restores | Notes |
| --- | --- | --- |
| "Restore" in ⋯ or the sheet | The agent and every agent below it | One press. The owner stays in the chat. No shortcut |
| Swipe left on an archived row → "Restore" (beside "Pin") | The same | Touch only. With a pointer the row has no restore; the agent must be opened |
| `cloud-agents restore <id>` | The same | Prints `{"restored":[ids]}` |
| Restoring the session in Pi | The same | |
| Any message it accepts: typed in its box, a suggested reply, "Ship", "Review", a Slack thread reply, `cloud-agents send`, another agent's `agent_send`, a child's report | That agent only | No warning that the agent is archived, before or after. The row moves to the top of its group, working |
| It reports itself busy | That agent only | A safety net: an agent that is running is never left archived |

"Restore" never restores upward. Restoring a child whose parent is archived, or writing to one, brings the child back as a top-level row; the parent stays in "Archived" without it ([picture](../pictures/sharing/message-restored-child-alone-parent-stays-archived-offline-1440.png), offline Worker: "Say cheese" restored by a message, its parent still archived). Writing to an archived parent brings the parent back without its children, which stay in "Archived" as rows of their own.

After any restore: no schedules, watches or portals; nothing unread; a question that was pending is "?" again and its "Yes"/"No" are back under the row (seen in the offline Worker: `needsYou: "question"` again after restore); a failure is "!" again. "Restore" does not touch the two clocks the seven-day rule reads (last activity, last look). So a family that rule swept, restored from the row's swipe or the command line without being opened, still qualifies and is archived again at the next read of the list, at most 5 seconds later on an open page. Restoring from the chat's ⋯ does not have this problem only because the chat being open with its end in view counts as a look (read from `src/quiet.ts`, `src/control.ts` `restoreAgents` and `web/hooks.ts` `useSeen`; not seen, since it needs an agent seven days old).

Source: `web/archive-button.tsx`, `web/chat.tsx` (`mayArchive`, `archive`, `ownItems`, `hasDesktop`, the `onArchive` of the next steps), `web/next-steps.tsx`, `web/agent-list.tsx` (`actsOf`, `Resting`, `Marks`, `Row`, `lineOf`, `FOLDED`), `web/palette.tsx` (`KEYS`), `web/shortcuts.ts` (`mayAct`), `web/hooks.ts` (`toList`, `useAction`), `clients/pi-roam/agent-tree.ts` (`canArchive`), `clients/pi-roam/agent-groups.ts`, `src/index.ts` (`GET /agents`, `archive`, `restore`), `src/control.ts` (`archiveAgentTree`, `archive`, `archiveQuiet`, `restoreAgents`, `toAgentRecord`), `src/quiet.ts`, `src/agent.ts` (`agent_archive`, `#archiveOnceDone`, `#archiveIfAsked`, `#runAsked`, `deliver`), `src/agent-rows.ts` (`writeReport`), `src/outcome.ts` (`attentionOf`), `cli/cloud-agents.ts`, `clients/pi-roam/cloud-archive.ts`, `test/quiet.test.ts`, `test/outcome.test.ts`, `test/offline.e2e.test.ts`.

## What `503c472` did about archived agents that still showed as waiting, and what `main` shows

Before commit `7fd0af9` (18:32 on 26 December, an ancestor of `503c472`), an archived agent whose last answer asked something, or whose last run failed, kept its *needs you*: "?" or "!" on its row inside "Archived", the same sign on the folded "Archived" heading, and "Yes"/"No" under the row. `7fd0af9` ("Put away the question and the failure of an archived agent: no ? on its row or on Archived, and no Yes and No under it; restoring it brings them back") made the Worker stop reporting *needs you* for an archived agent, while keeping the stored fact that its answer asked. So at `503c472`:

- The list is right as the Worker sends it: no "?", "!", or list buttons on archived rows (seen in the offline Worker: "Archived 1" with no sign).
- The preview is not: its invented rows carry their own "needs you", so an agent archived there still shows "?" and "Yes"/"No" in "Archived" ([picture](../pictures/sharing/preview-archived-row-still-asks-not-what-the-worker-sends-390.png)). That picture is what the product looked like before the fix, not what it does now.
- The chat was not touched: it offers an archived agent's suggested replies from the row's stored replies without asking whether it needs the owner. The failed line "Failed: *reason*" also stays on the row.
- "Unread" is still reported for an archived agent the owner marks unread, and shows as a blue dot on the row and on the folded heading.

On `main` (looked at up to `10f99de`, 20:52): two commits after `503c472` change this area. `1beb197` adds a sixth mark, "waiting" (a ring: "waiting, goes on by itself"), for a family with a GitHub watch or a one-off schedule, a "*n* waiting" count in the resting line, and a line in the chat where "Working…" is. `b7feb8f` ("Keep an agent that waits from being archived by an agent…") makes `agent_archive`, for itself or others, refuse while any member of the family has a watch or a schedule: "Not archived: *name* (*id*). Not finished, a watch or a schedule will wake: *names*. If that is to end, the agent that has it stops it first.", and rewrites the tool's description to drop "their schedules and watches end for good". The owner's own archiving is unchanged there: it still ends watches and schedules without a word. Neither commit changes what the chat of an archived agent offers.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: icon in the title bar, "Archive" in the sheet, swipe on rows, "Archive done", the next step. Wide with a pointer: icon, ⋯ item, shortcut, palette, "Archive done", the next step; no archive or restore from a row. After archiving from the chat a narrow page shows the list and a wide page the new-agent screen. | Crossing 860 px while the icon is armed keeps it armed until its 3 seconds end. |
| The agent's state | Working, or waiting for an approval: no control is offered; the Worker refuses. At rest, failed, stopped: offered. Needing the owner with a question or failure: offered, with no word that a question is being put away. Archived: "Restore" instead. | The agent becoming busy between the two presses removes the armed button (the list or the live link says so); a press that got through is refused. |
| Whose agent | Own only. A member has no archive control on a shared agent and the Worker answers "only its owner can do this". | An owner archiving an agent a member has open: see the interrupt table. |
| Kind of agent | A parent takes its children. A child can be archived alone (from its own chat or row); it then shows in "Archived" as a row of its own, and "Restore" puts it back under its parent. A runner agent archives the same way; its machine is not touched. A pinned agent can be archived by hand and is never swept. Project makes no difference; the archived agent keeps its project but is shown under "Archived", not under the project. | A child started by a member of the family between the check and the archiving is not in the family that was archived. |
| Keys held | ⌘⇧E (Ctrl+Shift+E off a Mac) archives the open agent at once: no second press, although the icon it stands for needs two. It acts only when the keyboard is on the page or in an empty message box; with text in the box, in another field, in a dialog or in the Desktop it does nothing. Holding it does not repeat. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (armed, or the request on its way) | While the agent works (it has asked to be archived at the end of its turn) |
| --- | --- | --- |
| Stop | Disarm by pressing elsewhere or waiting 3 s. A request on its way cannot be recalled; "Restore" is the only way back, and not a full one. | Stopping the run drops the request. The agent stays in the list. |
| Sending another message meanwhile | A message sent in the same instant as the archive: whichever the Worker handles second wins. If the message is second, the agent is restored at once, without its schedules and watches. | Any accepted message drops the request, including a steer that says nothing about archiving. The agent is not told that its request was dropped. |
| Going elsewhere in the page | The armed icon is gone with the chat. A request on its way completes; the page still goes "to the list" when it returns, from wherever the owner now is. | No effect. |
| The agent finishes, asks or fails meanwhile | Not applicable: only an agent at rest can be archived. If it starts a run in the gap, see "the target changes". | Finishes with nothing asked: archived. Asks: stays. Fails: stays, failed. |
| An approval or another agent's question arrives | An approval for a member of the family makes that member busy: the controls go at the next list read, and a press is refused. | An approval parks the run; the request waits with it. |
| The agent is woken by something else | A schedule or watch firing in the gap makes it busy; the archive is refused, or, if the Worker has not yet heard that it is busy, goes through, ends the schedules and watches, and is undone moments later when the agent reports itself busy. The owner then has a restored agent with nothing to wake it again. (Read from code: the check uses the status last reported.) | A wake is a message: the request is dropped. |
| Reload | Armed: gone. Request sent: it completes on the Worker; the reloaded page is still on the chat's address and shows the now-archived agent with "Restore". | No effect. |
| The page is hidden or closed and shown again | Armed: the 3 seconds run on regardless. | No effect. The owner returns to find the agent under "Archived", read. |
| The network is lost | The request fails after up to 30 seconds with "Can't reach the server." in the same places as a refusal. The owner stays where they were. From "Archive done", the families before the failure are archived. | No effect on the Worker's side. |
| The sign-in runs out | The request fails with "You're signed out."; the page reloads to sign in. Whether it was archived depends on whether the request arrived. | No effect. |
| Second device or tab, or another member | Another tab shows the change at its next list read (5 s while visible). A tab that has the archived agent open keeps the chat; its Archive icon and Desktop icon go, "Restore" appears, and anything typed there restores the agent. A member with it open: it leaves their list, and their chat then shows owner's controls that fail ([chat/sharing.md](sharing.md)). | The same. |
| The target changes underneath | Already archived (elsewhere, by itself, by the sweep): archiving again answers as a success and changes nothing but re-marking as seen. Restored elsewhere while the owner reads it in "Archived": the row moves groups under them; the open chat gains the Archive icon. Renamed or moved: no effect. Stopped by its parent: then at rest; can be archived. Its sandbox replaced: no effect. | Archived by its parent or the owner first: its own request is still noted and acts at the end of the turn on an already-archived family. |
| The window changes | No effect beyond Device. A touch that is cancelled on the armed icon does not count as the second press. | No effect. |

After a refusal or failure the owner is left where they pressed, with a notice in lower case that begins "still running:".

## Interactions with other systems

**Access and sharing.** Owner only. An archived agent stays shared but is left out of what members are sent; its address still opens for them, and a member who may prompt can restore it by writing ([chat/sharing.md](sharing.md)).

**What is kept, and where.** Archived or not is a time on the agent's row on the Worker. Whether "Archived" is folded: this device. The armed state of the icon: the page's memory, 3 seconds. That an agent asked to be archived at the end of its turn: a flag on the agent, cleared on every accepted message.

**Parents and children.** The unit is the agent with everything below it, downward only. So: archiving a parent hides its children too; archiving a child leaves its parent with one fewer under "*n* agents"; restoring by message can leave a parent and its children in different groups. The list links a child to its parent only when both are in the same half (live, or archived), and otherwise shows the child as a top-level row; the child's chat still shows the parent's name as a link.

**Archived agents.** This document.

**Offline and reconnection.** No queueing: a press while offline fails. The list keeps showing the row where it was.

**Other devices and members.** In the table.

**Notifications and unread.** Archiving marks the whole family seen, and an archived agent never needs the owner. A Slack alert that was due for a question or failure (15 seconds after judging) is not sent once the agent is archived, because archiving marks that entry seen and the alert is sent only "unless seen" (read from `src/agent.ts` `#tellOwner`; not seen). The owner is never told that something was archived, by any path. "Mark as unread" on an archived agent works and shows; the swipe to the right on an archived row offers "Unread" / "Read".

**Slack, the command line and Pi.** Slack has no archive or restore; `!ls` leaves archived agents out; a reply in the thread of an archived agent is a message and restores it. The CLI: `archive <id>` ("Hide an agent and its children; a new message brings one back"), `restore <id>` ("Bring an archived agent and its children back"), `ls --all` (archived ones tagged `[idle archived]`); a refusal prints `POST /agents/<id>/archive: 409 still running: <names>`. Pi keeps its session's archived flag equal to the agent's in both directions; when the owner archives a session there and the Worker refuses because something is busy, Pi **stops the agent and its agents and archives again**, where the page would show the refusal. Agents: `agents_list` leaves archived agents out; `sessions_sql` includes them.

**Phone and desktop.** Swipe is touch only, and it is the only way to archive or restore from a row. The shortcut is keyboard only. Where the owner lands differs (list or new-agent screen) only because of what `/` shows.

**Keyboard and assistive technology.** The icon is a button named "Archive", then "Press again to archive" while armed, with the visible word "Archive". "Archive done" has no number in its name. The Archived group's heading is a button that says expanded or not. Nothing announces that an archive happened.

## Edge cases

- **Six ways, four levels of care.** Two presses (icon), one press on a small pill above the message box (next step), one press on a list-wide sweep ("Archive done"), one chord (⌘⇧E). The most guarded one and the least guarded ones do the same thing.
- **"Archive done" leaves the open agent out.** The agent on screen is held out of the resting fold while it is open, so "Archive done" does not count or archive it (seen in the preview: with "Typos on the about page" open, "Archive done" archived only the other done agent).
- **"Done" is the only bulk archive.** Quiet agents have no "Archive quiet"; they wait for the seven days.
- **The sweep can take back what was just restored.** See the end of "Restoring".
- **Archiving does not stop the machine.** Nothing in the archive path shuts the sandbox down; it sleeps as it would anyway. "Stop it and its agents" does, and also ends schedules and watches, so the two overlap without either saying so.
- **Pin and archive.** A pinned agent archived by hand stays pinned while archived, shows only under "Archived", and returns to "Pinned" when restored. Pinning an archived agent (⋯, or the swipe) changes nothing visible.
- **Any agent can archive any other.** `agent_archive` takes ids from `agents_list`, which is the owner's whole fleet, not the caller's children.
- **Ordering of "Archived".** By last activity, so an agent archived a minute ago can be far down the group.
- **Self-archive and a late child.** The check for busy children is at the call; a child started afterwards and still at work at the end makes the archive fail silently.
- **Compacting or changing the model of an archived agent** does not restore it; a compaction's summary is an entry, not a message.

## Open questions and verification

Seen in the preview (1440×900 and 390×844): the armed icon and its 3-second timeout; archiving by the two presses, by ⋯ "Archive", by Ctrl+Shift+E (a pinned agent, one chord), by "Archive done", by the next step (which moved on to the next agent with news); the Archived group and its rows; the swipe on an archived row ("Pin", "Restore", "Unread"), with touch events made by script; an archived agent's chat with "Yes", "No", "Ship", "Review" and "Restore". The preview archives anything without refusing and keeps "needs you" on archived rows, so refusal and the list's signs were taken from the offline Worker.

Seen in the offline Worker (1440×900, and its API and CLI): the refusal text; an agent archiving itself with an unsure verdict; a schedule ended by archiving and not restored; "?" back after restore and no unread; a message restoring an archived agent from its chat; a message restoring a child alone; "Archived 1" carrying no sign.

Read only: the seven-day sweep (unit-tested in `test/quiet.test.ts`; not waited for) and its re-archiving of a restored family; Pi; the race between archiving and a wake; the notice positions for swipe and "Archive done"; what happens to a pending Slack alert.

Looks wrong:

- Archiving destroys schedules, watches and portals and no control says so; restoring does not bring them back and nothing says that either.
- One action, very different guards: two presses on the icon, one chord on the keyboard, one press on "Archive done" for many agents.
- Three different places the owner ends up (the list, the next agent with news, or nowhere) depending on which "Archive" was pressed.
- "Restore" restores downward, a message restores one agent, and neither restores upward; families end up split across "Archived" and their project.
- The chat of an archived agent does not say it is archived, still offers "Yes"/"No", "Ship" and "Review", and restores it on any of them without a word.
- A question that was read but never answered, and a failure that was seen, are archived after seven days; an agent with an unsure verdict archives itself. In each case something that waited for the owner is put away by the product.
- The last answer of an agent that archives itself is never shown as new to anyone.
- The sweep is silent and is a side effect of reading the list; a swept family restored without being opened is swept again within seconds.
- "still running:" is the page's only use of "running", is shown raw, and is also what an agent waiting for an approval is called there.
- The Archive icon is offered on a chat opened by address before the list has loaded, even for a working agent.
- Archived rows look the same as live ones and show when the agent last worked, not when it was archived.
- Pi stops a busy family in order to archive it; the page refuses.
- With a pointer there is no way to archive or restore from the list.

Verified against tmustier/cloud-agents commit `503c472`
