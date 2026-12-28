# Swipes on a row

## Summary

With a finger, a row in the list can be moved sideways. Moved **left**, it uncovers up to two buttons behind its right end, "Pin" (or "Unpin") and "Archive" (or "Restore" on an archived agent), which stay uncovered until one is pressed or anything else is touched. Moved **right** past 84 px and let go, it marks the agent "Read" or "Unread" at once and springs back. These five actions are the only things the list lets the owner do to an agent without opening it, other than answering "Yes" or "No" ([answers-from-the-list.md](answers-from-the-list.md)).

Swipes exist only for touch. The page listens for touch events and nothing else, so a mouse, a trackpad and a keyboard get none of this in the list; they have the same actions only inside the open agent ([chat/header-and-menu.md](../chat/header-and-menu.md), [chat/archiving.md](../chat/archiving.md)), with different side effects, listed under "What a mouse or keyboard has instead". Swipes are tied to touch, not to width: a touch screen at 1440 px gets them too.

## The simple case

On a phone the owner puts a finger on "Rain alerts" (bold, "?") and drags left. The row follows the finger. Behind its right end are a grey "Pin" and a blue "Archive", each 84 px wide. They let go after about 100 px; the row settles 168 px to the left with both buttons showing. The "Yes" and "No" pills under the row have not moved ([picture](../pictures/list/phone-row-swiped-left-answers-stay.png)). They press "Pin". The row slides back, and at the next read "Rain alerts" is under "Pinned" at the top of the list.

Later they drag "overnight-devloop" (bold) to the right. A blue block grows from the left edge with the word "Read" in it ([picture](../pictures/list/phone-row-swiped-right-read.png)). At 90 px they let go. The row springs back; a moment later the name is no longer bold. The "?" stays, because reading a question does not answer it. Dragging the same row right again now shows "Unread".

(Seen in the preview at 390×844 by dispatching touch events at the row.)

## The interaction, event by event

```mermaid
stateDiagram-v2
    state "at rest" as rest
    state "touched, undecided (under 10 px)" as undecided
    state "following the finger" as following
    state "open: buttons showing" as open
    state "action in flight (row at rest, nothing shown)" as flying
    state "just closed (400 ms: a tap on a row does not open it)" as closed

    [*] --> rest
    rest --> undecided : one finger down on a row, not within 24 px of a screen edge
    undecided --> rest : moved more down than 1/1.5 of sideways (it is a scroll), or this row does not go that way
    undecided --> following : moved 10 px, sideways by 1.5 times the vertical or more
    following --> rest : let go to the right short of 84 px, or to the left short of half the buttons and slowly
    following --> open : let go past half the buttons' width to the left, or after a leftward flick (over 0.5 px/ms)
    following --> flying : let go 84 px or more to the right ("Read" / "Unread")
    following --> rest : a second finger, or the touch is cancelled (counts as no movement)
    open --> following : finger down on the open row again
    open --> flying : press "Pin", "Unpin", "Archive" or "Restore"
    open --> closed : pointer down anywhere but the buttons
    closed --> rest : 400 ms
    flying --> rest : the Worker answers and the list is read again
    flying --> rest : it fails (notice at the top of the list)
```

### Starting

A swipe starts with one finger on a row's link (the mark, name, time and line; not the "Yes"/"No" buttons or the "*N* agents" line under it, which belong to no row). It does not start within 24 px of the left or right edge of the screen, which are left to the browser's own back and forward gestures. On a 390 px phone the mark occupies 12 to 30 px from the left edge, so a rightward swipe begun on the mark often does not start.

Nothing happens for the first 10 px. Then the direction is judged once: if the finger has moved at least 1.5 times as far sideways as vertically, it is a swipe and the list stops scrolling for the rest of the touch; otherwise it is a scroll and the row will not move however the finger goes afterwards.

What a row offers is decided from the list as last read, at the moment the finger moves:

| Row | Left (buttons) | Right |
| --- | --- | --- |
| Own, at rest, nothing in its family busy | "Pin" or "Unpin"; "Archive" | "Read" if the agent is unread and has an ended run to mark; "Unread" if it is not unread; nothing if it is unread and has never ended a run |
| Own, with itself or any agent below it working or waiting for an approval | "Pin" or "Unpin" only | as above ("Unread" is offered on a working agent) |
| Own, archived | "Pin" or "Unpin"; "Restore" | as above |
| A child's row inside an open "*N* agents" fold | the same as for a top-level row, about that child | the same, about that child |
| Another member's shared agent | nothing (but see "Edge cases") | nothing |

Everything is about the row's own agent, never its family, except that "Archive" is withheld when any agent below is busy and, pressed, archives everything below too.

Source: `web/swipe.ts` (`SLOP`, `SIDEWAYS`, `FLICK`, `EDGE`, `followSwipes`), `web/agent-list.tsx` (`useRowSwipes`: `actsOf`, `markOf`, `goes`), `clients/pi-roam/agent-tree.ts` (`canArchive`).

### Ending at once

- **Let go short.** To the right, anything under 84 px springs back and does nothing; speed does not matter. To the left, the row springs back unless it has passed half the width of its buttons (42 px with one button, 84 px with two) or the finger was moving faster than 0.5 px per millisecond over the whole touch, in which case even 30 px opens it (seen: 60 px in 300 ms closed; 100 px opened; 30 px in 40 ms opened).
- **Open.** The row rests 84 or 168 px to the left. Nothing has been sent. Any pointer press that is not on the buttons closes it: on another row, on a filter, on the bar, on empty space. That press does only that: for 400 ms afterwards a tap on a row is swallowed rather than opening the agent, so the tap that dismisses the buttons never navigates. Starting a swipe on another row closes this one as that row begins to move. Scrolling the list with a finger also closes it (inference: the touch that starts a scroll is a pointer press; not seen with a real finger).
- **Limits while following.** The row cannot go further left than 1.2 times its buttons' width, nor further right than 126 px. A row with nothing on the right does not move right at all. There is no change of colour, word, vibration or resistance at the 84 px mark: the only way to know a right swipe will count is to have gone far enough.

### Becoming a run

- **Right, 84 px or more:** on release the row springs back and one request goes out: "the conversation was seen up to entry *n*" for "Read" (*n* being the last entry of the agent's last ended run), or "seen up to 0" for "Unread". Then the list is read again.
- **A button:** the row closes and one request goes out: pin or unpin this agent; archive this agent and all below it; restore this agent and all below it. Then the list is read again.

None is confirmed first, none can be cancelled, and none is offered to undo afterwards. "Archive" from a swipe is a single press; the archive button in the open chat needs a second press within 3 seconds ([chat/archiving.md](../chat/archiving.md)). "Archive" has the same blue as "Read".

Between the release and the list having been read again the row looks exactly as it did before the swipe. In the preview slowed to 4 seconds per answer, a row swiped "Read" stayed bold with its blue dot for 7.8 seconds and then changed.

> Technical note: all rows share one in-flight slot. While one swipe action is waiting for the Worker, a second one, on any row, closes its row as usual and is then dropped without a request and without a notice. Seen: two rows swiped "Read" one after the other with 4-second answers; 14 seconds later the first was read and the second was still unread.

Source: `web/agent-list.tsx` (`useRowSwipes`: `end`, `act`, `ACT_WIDTH`, `CLOSED_MS`; `Behind`; `Rows`), `web/hooks.ts` (`useAction`), `web/api.ts` (`seen`, `pin`, `archive`, `restore`), `src/index.ts` (the `seen`, `pin`, `archive`, `restore` routes), `src/agent-rows.ts` (`writeSeen`), `src/control.ts` (`pinAgent`, `archive`, `restoreAgents`).

### While the agent works

None of these starts a run. What each does on the Worker:

| Action | Effect | What it does not do |
| --- | --- | --- |
| "Read" | Sets *seen through* to the run's last entry and "last looked at" to now. The agent stops being unread on every device. | Does not clear "?" or "!": a question or failure still needs you. Does not touch the agents below. Resets the 3-day quiet clock and the 7-day archive clock for the family. |
| "Unread" | Sets *seen through* to 0. The agent is unread until its conversation's end is seen or "Read" is swiped. | Leaves "last looked at" alone. On a working agent nothing shows until the run ends; then the agent is unread whatever the owner saw meanwhile. On a child whose last run asked or failed it also makes that child *need you*. |
| "Pin" / "Unpin" | Sets the flag on this one agent. The family moves to or from "Pinned" at the next read. | Does not touch other members of the family: a family is in "Pinned" while *any* member is pinned. |
| "Archive" | Archives the agent and every agent below it; ends their watches and schedules for good; closes their portals; marks each as seen. | Is refused ("still running: *names*") if any of them is busy by the time it arrives. |
| "Restore" | Un-archives the agent and every agent below it. | Does not bring back watches, schedules or portals. Does not restore a parent. |

### When it ends

The list is read again and the row shows its new state: un-bolded or bolded; moved to "Pinned" or back to its project; gone to "Archived" or back from it. With a filter pressed, a row that no longer passes disappears: swiping "Read" on each row under "Unread" removes them one by one until the list is blank under "Unread 0" (seen). A done family that was unread drops into its group's "*N* done" fold the moment it is read (seen).

If the request fails, a red notice appears between the filters and the first group, not at the row ("Can't reach the server."). If the list is scrolled, it is out of sight. It stays until the next swipe action starts. While the list itself cannot be read, its own notice takes that place and the swipe's is not shown separately.

## What a mouse or keyboard has instead

The buttons behind a row are not in the page until a finger moves the row, so they cannot be reached by Tab, by a screen reader, or by a pointer. Each action exists elsewhere, with these differences:

| Action | Without touch | Differs how |
| --- | --- | --- |
| Read | Open the agent with the end of its conversation in view. | There is no way to mark read without opening. |
| Unread | ⋯ menu, "Mark as unread". | Also leaves the agent: the page goes to `/` (the list on a phone, the new-agent screen on a wide page). |
| Pin / Unpin | ⋯ menu, "Pin" / "Unpin". | Stays in the chat. |
| Archive | The archive button in the chat's bar (two presses), ⌘⇧E / Ctrl+Shift+E, "Archive" among the next steps when the work has landed, the palette. | Leaves the chat for the list or the next agent with news. |
| Restore | ⋯ menu of the archived agent, "Restore"; or write to it. | Writing restores only that agent. |

So with a mouse nothing can be done to an agent from the list except opening it, and opening it marks it read.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Touch only, at any width. With a pointer or keyboard there is nothing; see above. On a wide touch screen the rows are 38 px tall and the buttons the same 84 px wide. | If the window crosses 860 px while a row is open it stays open. |
| The agent's state | Working, or any agent below it busy: no "Archive". Waits for an approval: the same. At rest: both buttons. Unread: "Read" (if a run has ended). Not unread: "Unread". Stopped: as at rest. Archived: "Restore" in place of "Archive"; "Unread" is offered and works. | The buttons are computed from the list as last read. If the agent became busy since, "Archive" is still shown and the Worker refuses it with "still running: *names*" at the top of the list. |
| Whose agent | Own only. | No effect. |
| Kind of agent | A child's row swipes like any other and acts on the child and what is below it: archiving a child takes it out of its parent's fold and into "Archived" as a row of its own; pinning a child pins the whole family's row. Runner, sandbox, project: no difference. | No effect. |
| Keys held | None apply; the gesture is touch. A row's buttons are never in the Tab order. | No effect. |

## Cancel and interrupt

"Before it becomes a run": the finger is down, or the row is open and nothing is sent. "While the agent works": the request is in flight, or the row's agent is running.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Dragging back before letting go cancels a right swipe (under 84 px) or a left one (under half). An open row is cancelled by touching anything else. | A request in flight cannot be cancelled. Swipes offer no Stop for the agent. |
| Sending another message meanwhile | No effect; "Yes"/"No" under an open row stay where they are and still work, and pressing one closes the row. | A second swipe action while one is in flight is dropped silently. |
| Going elsewhere in the page | Any press elsewhere closes an open row and does nothing else if it lands on a row within 400 ms (measured from the press). A press on the bar's buttons or a filter both closes the row and does its own job. | The request completes; the list is mounted on every screen. |
| The agent finishes, asks or fails | The list redraws under the finger every 5 seconds. A row being dragged keeps following the finger, but the word behind it ("Read" / "Unread") and the buttons are recomputed, and on release the action taken is the one that applies *then*: a row dragged right as "Unread" whose run ends unread meanwhile is marked "Read" instead. A row that moves to another band while open stays open in its new place. | The row's new state shows at the next read. |
| An approval or another agent's question arrives | A card appears above the list and every row moves down under the finger; the dragged row keeps its offset. The agent itself getting an approval removes "Archive" from an open row, which then shifts to 84 px with "Pin" alone. Not seen; read from the code. | No effect. |
| The agent is woken by something else | As "finishes, asks or fails". If "Archive" is pressed just after the agent woke, the Worker refuses. | No effect. |
| Reload | An open row is closed; nothing was sent. | A request already sent completes; the row shows the result from the next read. |
| The page is hidden or closed and shown again | An open row stays open (it is page memory) unless the page was discarded. The browser cancels a touch in progress when the page is hidden: the row springs back, or stays open if it was already open. | The request completes or fails; a failure's notice is there on return. |
| The network is lost | The gesture works; nothing is sent until release or press. | The action fails with "Can't reach the server." at the top of the list; the row is unchanged. Nothing is retried. |
| The sign-in runs out | As above with the sign-in notice; the page then reloads itself. | The same. |
| Second device or tab | Each page has its own open row. | "Read", "Unread", pin, archive and restore reach the other device at its next read. Two devices archiving the same family: the second is a harmless repeat. |
| The target changes underneath | Archived elsewhere while its row is open: the row leaves for "Archived" (folded), and the open state goes with it, unseen. Renamed or moved: the row redraws, still open. | The Worker acts on the present state; "Archive" on a family already archived succeeds, "Restore" on one already restored succeeds. |
| The window changes | A second finger during a drag ends it as if released where it started: a row that was closed stays closed, one that was open stays open. A cancelled touch does the same. Rotating the phone leaves an open row open. | No effect. |

## Interactions with other systems

**Access and sharing.** Owner only. The actions are refused for a shared row in the page, and the Worker's routes act on the caller's own agents.

**What is kept, and where.** Which row is open: the page's memory. Pinned, seen, archived: the Worker.

**Parents and children.** Pin and the read state are per agent; archive and restore are for the agent with everything below it. A head row's "Read" does not read its children: if the row's blue dot comes from a child, swiping the head right offers "Unread" and makes the head unread as well. There is no "mark the family read".

**Archived agents.** Rows under "Archived" swipe too: "Pin"/"Unpin" (kept while archived; the family goes to "Pinned" when restored), "Restore", and "Unread", which gives an archived agent a blue dot that no filter or count includes (seen in the preview).

**Offline and reconnection.** No queueing; a failed action must be repeated by hand.

**Other devices and members.** See the table.

**Notifications and unread.** "Read" is the only way to clear unread without opening the agent. It does not stop an alert already scheduled from going out unless it lands before the 15 seconds are up (the alert is skipped if the entry is seen by then; [global/notifications.md](../global/notifications.md)). "Unread" sends nothing to anyone.

**Slack, the command line and Pi.** Slack has none of these. The CLI has `archive` and `restore`; pin and seen have routes but whether the CLI exposes them is in [interfaces/cli.md](../interfaces/cli.md).

**Phone and desktop.** The largest difference between the two in the list: five actions on a phone, none on a desktop.

**Keyboard and assistive technology.** Nothing. The word behind a right swipe ("Read") is a plain `span`; the buttons exist only mid-gesture; no row has an actions menu or an alternative announced.

## Edge cases

- **A shared row swiped left** does not move while the finger drags it, then on release jumps 84 px left over an empty blue block and counts as open ([picture](../pictures/list/phone-shared-row-swiped-left-empty-block.png)). The next tap anywhere is spent closing it; a tap on a row in that moment does not open the agent. Seen in the preview at 390×844.
- **Unread with nothing to mark.** An agent marked unread that has never ended a run (or whose last run was stopped) cannot be swiped right at all; it becomes read only by opening it.
- **"Unread" on a working agent** is offered and accepted, with no visible effect until the run ends.
- **A flick counts to the left but not to the right.** A fast 30 px leftward flick opens the buttons; no rightward flick marks read.
- **Right from open.** An open row dragged right closes. It marks read only if the finger travels the open offset plus 84 px (252 px with two buttons) in the one drag; the row itself stops following at 126 px right of rest.
- **The 400 ms after closing** apply to rows only. A "Yes" under some row pressed as the dismissing tap is sent.
- **Archive on a head whose child is busy** is not offered, with nothing to say why; the row moves 84 px for "Pin" alone.
- **A child archived by swipe** leaves its parent's fold ("5 agents" becomes "4 agents") but is still counted and listed at the end of the parent's conversation ([child-agents.md](child-agents.md)).

## Open questions and verification

Seen in the preview at 390×844, with touch events dispatched from script at the row (`touchstart`, ten `touchmove`s, `touchend`): the 10 px slop was not isolated; 60 px left in 300 ms closed; 100 px left opened to −168 px with "Read / Pin / Archive" behind; a 30 px flick left in 40 ms opened; 80 px right did nothing; 90 px right marked read and then offered "Unread"; "Pin" and "Unpin" moved the row to and from "Pinned"; a working row offered "Unread" and "Pin" only; an archived row offered "Unread / Pin / Restore" and could be marked unread; a shared row opened onto an empty block and swallowed the next tap; with `PREVIEW_SLOW_MS=4000` an action showed nothing for about 8 seconds and a second one was dropped; with the server stopped the failure notice appeared at the top of the list.

Seen in the offline Worker at 1440×900 (touch events dispatched; the page does not check width): "Archive" on a head archived all four agents of a family in one press; "Restore" brought all back; a head whose child waited for an approval offered "Pin" only; a head whose family was pinned through a child offered "Pin", not "Unpin".

Not seen: a real finger (momentum, the browser cancelling a touch, the 24 px edges against iOS's own back gesture, scrolling closing an open row); a redraw landing mid-drag; the row whose "Archive" disappears while open.

Looks wrong (entries in [raw/list.md](../raw/list.md)):

- No equivalent for a mouse, keyboard or screen reader; "read without opening" exists only for touch.
- A second swipe action while one is in flight is dropped without a word.
- No sign on the row that an action is in flight; on failure the notice is far from the row.
- A shared row opens onto nothing and eats a tap.
- "Archive" is one press here and two in the chat, is the same colour as "Read", cannot be undone in place, and ends watches and schedules for good.
- "Unread" on a head whose blue dot is a child's makes more unread, not less; nothing marks a family read.
- "Unread" is offered on a working agent and on an archived one.
- Nothing marks the 84 px point of a right swipe; flicks count one way only.
- "Archive" silently missing when something below is busy.

Verified against tmustier/cloud-agents commit `503c472`
