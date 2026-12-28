# Row swipes and pointer actions

## Summary

Slide an owned row left to reveal actions. Slide right to change a read mark. A fine pointer or keyboard focus on a hover-capable device reveals named icon buttons for the same actions. The link still opens the chat.

## The simple case

On a family with “New from …”, a right swipe reads that child’s news when the head has none of its own. Another unread child can keep the family in Ready. Swiping a shared row does not expose a blank tray.

## The interaction, event by event

### Starting

Start with one finger outside the outer 24 px. The first movement of at least 10 px must be at least 1.5 times as far sideways as vertically. Left reveals up to three 84 px buttons. Right exposes “Read” or “Unread”; it grows bold and underlined at the point where release will act.

### Ending at once

Less than half the left tray snaps shut unless it was a flick over 0.5 px/ms. Right needs 84 px of displacement even for a flick. Opening is not a decision. A press elsewhere closes the tray; a row click within 400 ms of that close is consumed.

### Becoming a run

- “Read” records the last known answer, not future ones. “Unread” is not offered for archived or running agents or before a known answer. A right swipe acts on release.
- “Pin” and “Unpin” change the named agent. “Restore” brings an archived agent back.
- “Later” on an active head offers preset times, “Pick a time” or “It has something new”. “Show” brings back a manually deferred family.
- “Archive” on working agents offers “Stop it and archive” or “Let it work, hide it until it has news”. When a watch, schedule or portal would end, the sheet explains the loss even at rest. Otherwise an idle agent goes straight to the brief undo period. Archive and Later take effect on screen before the request is committed.

### While the agent works

The tray closes when an action is picked. A pending row dims and reports busy; another row remains usable. A rejected immediate action shows its error at that row. A held archive or deferral has separate feedback. Work continues while hidden. A fresh need or owner message can bring the family back early.

### When it ends

The list refreshes. A successful action can move the family into a folded section. Restore during the hold cancels a single pending archive. After the Worker accepts an archive, Restore brings the agent back but does not recreate discontinued watches or schedules.

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Tracking: eligible touch
    Tracking --> Closed: cancel or short drag
    Tracking --> Open: left
    Open --> Closed: outside press
    Tracking --> Pending: right to threshold
    Open --> Pending: action
    Pending --> Closed: result
```

Source: `web/agent-list.tsx`, `web/swipe.ts`, `web/page.css`, `web/away.ts`, `web/later-dialog.tsx`, `web/held.tsx`, `clients/pi-roam/later.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Swipe needs touch, not narrow width | Crossing 860 px closes the tray. |
| The agent’s state | Resting or busy | Busy families get an archive choice. |
| Whose agent | Own only | Both directions are unavailable on shared rows. |
| Kind of agent | Head or descendant | Only a head gets Later in the tray. |
| Keys held | Tab to row then buttons | Enter on a focused button is for it. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop in a closed row | Busy Archive offers stopping the family. |
| Another message | Nothing sent by exposing actions | New owner work can interrupt Later. |
| Go elsewhere | An outside press closes it | A committed action continues. |
| Agent finishes, asks or fails | The available actions can change | Reads cover only the answer sent with them. |
| Another approval or question | No decision behind a question row | Other rows can act independently. |
| Another wake | The row can become busy | Archive eligibility can change. |
| Reload | Tray closes | Reload reads server state. |
| Hide and return | No commitment by opening | Hiding flushes held actions. |
| Network loss | A swipe can start from cached data | A refused immediate action reports locally. |
| Sign-in ends | No local account change | Sign in to refresh. |
| Another device or member | Marks can already differ | Refresh shows the account result. |
| Target changes | Removing a row removes its controls | The server can refuse stale operations. |
| Window or touch changes | Vertical movement scrolls | Cancellation supplies zero movement, not a read. |

## Interactions with other systems

**Access and sharing.** The menu for another member’s chat is not a swipe tray.

**What is kept, and where.** Tray position is transient; marks, pins and deferrals persist on the Worker.

**Parents and children.** A parent’s Pin changes that parent, not all descendants. Reading follows the head first, then the first unread child in family order.

**Archived agents.** Restore and pin controls remain, not Read or Later.

**Offline and reconnection.** A fresh list can change the position of a row after release.

**Other devices and members.** Concurrent actions on distinct rows do not share a submission lock.

**Notifications and unread.** Reading can prevent a pending question alert, not recall one already delivered.

**Slack, the command line and Pi.** A pin changed outside the page arrives on refresh.

**Phone and desktop.** Mouse hover offers icons; the touch tray uses words.

**Keyboard and assistive technology.** Buttons have names such as “Pin: Rain alerts”. The busy row exposes its pending state.

## Edge cases

If a child alone is pinned, the family is in Pinned but the head still offers Pin. Expand to unpin the child. A shared row is still a link. Reading may immediately remove a row from the section being scanned.

## Open questions and verification

Checked the gesture constants, action branches and family order in source. Chrome preview showed pointer actions; real phone swipe velocity and assistive technology were not tested.

Verified against tmustier/cloud-agents commit `5985339`.
