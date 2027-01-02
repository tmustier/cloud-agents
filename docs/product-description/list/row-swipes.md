# Row swipes and pointer actions

## Summary

Slide an owned row left to reveal actions. Sliding right anywhere shows [the menu](places.md). A fine pointer or keyboard focus on a hover-capable device reveals named icon buttons for the same actions. The link still opens the chat.

## The simple case

On a family with “New from …”, “Read” marks that child’s news read when the head has none of its own. Another unread child can keep the family in Ready. Swiping a shared row or a still-starting row does not expose a blank tray.

## The interaction, event by event

### Starting

A left touch swipe starting at least 24 px from the screen’s edges, moving at least 10 px and at least 1.5 times as far sideways as vertically, reveals up to four 64 px buttons behind the row, each an icon over its word: “Read” or “Unread”, “Later”, “Pin” or “Unpin”, and “Archive”. A second finger touching down, or an active text selection, cancels the swipe.

### Ending at once

Releasing at less than half the tray’s width snaps it shut unless it was a flick faster than 0.5 px/ms. Opening the tray is not a decision. Pressing anywhere outside the tray closes it and consumes that press’s click so it does not open a row underneath; a subsequent tap on a row opens it immediately. Crossing 860 px closes any open tray.

### Becoming a run

- **Read / Unread.** “Read” records the last known answer (`saidThrough`), not future ones, and updates the list immediately on confirmation. On a parent with no unread news of its own, “Read” targets the first unread child in family order. “Unread” is only offered when the agent is not running and has a known answer.
- **Pin / Unpin.** Immediately toggles pin on the named agent and updates the list on confirmation.
- **Later** (active heads only). Opens a sheet, in the look of the chat’s More, offering preset times (“In 3 hours”, to the next quarter of an hour and only within the day; “This morning” at 08:00, “This evening” at 18:00, “Tomorrow” at 08:00, “Next week” on Monday at 08:00 — omitting any within an hour), “Pick a time”, “When there’s news” while something in the family runs, watches or is scheduled, and “Pin for later”. A time or news hides the family immediately under a 5-second Undo toast before committing to the Worker. **Pin for later** keeps it in Threads instead, under Pinned, and takes it out of Focus and the count on the app’s icon until it says or asks something new, or its owner writes to it or unpins it. A thread that is pinned already offers this as “Keep it pinned”, when it has something to look at.
- **Archive.** When any member of the family is busy (`running`, `waiting_approval`, or has pending approvals) or keeps a schedule, watch or portal that would end, a sheet explains the loss and offers to stop/end and archive, or to hide the family until it has news instead. Otherwise an idle agent goes straight to the 5-second Undo toast and leaves the active list immediately.

### While the agent works

The tray closes as soon as an action is picked. For immediate writes (Read/Unread, Pin/Unpin), the row dims and reports busy while in flight; other rows remain usable, and a rejected write shows its error inline at that row.

For held actions (Archive and Later), a toast shows the countdown and an **Undo** button; on a phone it stands above the switch, Search and `+`. Dismissing the toast or pushing it more than 40 px in any direction sends the change right away; hiding the page also flushes held actions so they are not lost. Work continues while a family is hidden with Later, and a fresh need, owner message or (for “until news”) new answer brings it back early.

### When it ends

Confirmed writes update the list immediately, and the next poll reconciles any other changes. A successful action can move the family into a folded section or into Scheduled or Archive. Restoring or bringing back a family during its 5-second hold cancels a single pending archive or deferral before it is sent (a multi-family sweep flushes first, then restores the chosen family). After the Worker accepts an archive, Restore brings the agent back from [Archive](places.md) but does not recreate ended watches, schedules or portals.

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Tracking: eligible touch
    Tracking --> Closed: cancel or short drag
    Tracking --> Open: left swipe
    Open --> Closed: outside press
    Open --> Pending: action
    Pending --> Closed: result
```

Source: `web/agent-list.tsx`, `web/swipe.ts`, `web/list-writes.ts`, `web/away.ts`, `web/later.ts`, `web/later-dialog.tsx`, `web/held.tsx`, `web/page.css`, `clients/pi-roam/shared/later.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Swipe needs touch, not narrow width | Crossing 860 px closes the tray. |
| The agent’s state | Resting or busy | Busy families or those with active watches/schedules/portals get an archive confirmation sheet. |
| Whose agent | Own only | Shared rows and still-starting rows have no tray. |
| Kind of agent | Head or descendant | Only an active head gets Later in the tray. |
| Keys held | Tab to row then buttons | Enter on a focused button runs it. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop in a closed row | Busy Archive offers stopping the family. |
| Another message | Nothing sent by exposing actions | New owner work interrupts Later and cancels its deadline. |
| Go elsewhere | An outside press closes the tray | A committed action continues; held actions persist across views. |
| Agent finishes, asks or fails | The available actions can change | Reads cover only the answer sent with them. |
| Another approval or question | No decision behind a question row | Other rows can act independently. |
| Another wake | The row can become busy | Archive eligibility can change. |
| Reload | Tray closes | Reload reads server state. |
| Hide and return | No commitment by opening | Hiding flushes held actions. |
| Network loss | A swipe can start from cached data | A refused immediate action reports at the row; a refused held Later offers Retry in its toast. |
| Sign-in ends | No local account change | Sign in to refresh. |
| Another device or member | Marks can already differ | Refresh shows the account result. |
| Target changes | Removing a row removes its controls | The server can refuse stale operations. |
| Window or touch changes | Vertical movement scrolls; a second finger cancels | Active swipes defer incoming list polls until release. |

## Interactions with other systems

**Access and sharing.** Shared rows have no swipe tray or hover actions; sharing and other controls for another member’s chat live inside the chat itself.

**What is kept, and where.** Tray position is transient; marks, pins, deferrals and archive state persist on the Worker.

**Parents and children.** A parent’s Pin changes that parent, not all descendants. Reading follows the head first, then the first unread child in family order. Archiving a parent archives its whole family.

**Archived agents.** Archived families live in [Archive](places.md), where each row has a Restore button rather than a swipe tray.

**Offline and reconnection.** Incoming list polls are paused while a swipe is in progress and flush once released.

**Other devices and members.** Concurrent actions on distinct rows do not share a submission lock.

**Notifications and unread.** Reading can prevent a pending question alert, not recall one already delivered.

**Slack, the command line and Pi.** A pin or deferral changed outside the page arrives on refresh.

**Phone and desktop.** Hover-capable fine pointers show icon buttons; touch swipes show icons with words.

**Keyboard and assistive technology.** Buttons have names such as “Pin: Rain alerts”. A busy row exposes `aria-busy`.

## Edge cases

If a child alone is pinned, the family appears in Pinned while the head still offers Pin; expand the family to unpin the child. A shared row is still a link. Reading can immediately remove a row from Ready.
