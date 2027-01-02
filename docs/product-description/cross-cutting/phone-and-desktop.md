# Phone and desktop

## Summary

Width determines which screens fit. The primary pointer determines what Enter does. Hover changes which actions are immediately visible. These are separate: a narrow desktop browser gets the phone layout but not necessarily the touch keyboard rules.

## The simple case

At 390 px, tap a row in Threads (or work through cards one by one in Focus) to open a chat. Chat, Files, Desktop and Terminal are its views: each has an icon in the bar, one press away, and the open one also shows its name (from 400 px wide). More opens a bottom sheet with the full name, Pin/Unpin, parent, project or sharing, model/thinking/speed, topics, context/cost, and Stop. Use Back or swipe right to return to the place you came from. At 1440 px the list stays on the left; Pin/Unpin is available in the chat header as well as via keyboard shortcut; More opens a menu; and a work panel (Files, Desktop, Agents, a single file, or a portal) can share the rest of the screen with the conversation.

## The interaction, event by event

### Starting

| Width | What fits |
| --- | --- |
| Below 860 px, or below 500 px high | One main screen. At a place (`/`, `/focus`, `/scheduled`, `/archive`), the menu is in the header. At the foot of Threads and Focus, a switch between the two floats at bottom left and `+` at bottom right, with Search beside it in Threads. In the archive Search takes the place of `+`. Back in a chat has a dot for other agents with news. |
| 860–1199 px | A 300 px list and a right-hand screen. Files, Desktop, Agents, a file viewer or a portal takes the place of the chat, not the list. At `/` the right side is New thread. |
| From 1200 px | The right-hand area can split into two equal panes, chat and work. The list keeps its width. |

The list `+` opens New thread. On a phone, hold or slide up from the bottom-right `+` for [projects, or pull it left to talk](../start/new-agent.md): pulling past 76 px and holding for 500 ms arms voice recording (for the current project or "Choose for me"), while sliding back below 52 px cancels it (`web/pull-to-talk.tsx`). A row swipe hides `+`, and the last row scrolls clear of it. On a wide screen the header `+` can be dragged onto a project filter. On wide screens Search is a trigger above the filters.

On a phone the chat More sheet (`web/chat-sheet.tsx`) shows rename, Pin/Unpin, project, sharing, model/thinking/speed, context/cost and compaction, topics, started children, and Stop, with Changed files and Desktop reachable from the bar and from opened steps that edited files or worked on the screen. On a wide page Desktop can be in the header, changed files in More, Pin/Unpin in the header, and model settings below the box. The wide menu aligns to its trigger in browsers supporting CSS anchor positioning.

### Ending at once

Swipe right from a chat, New thread or Settings to return to the underlying place (Focus, Threads, Scheduled or Archive), even from the edge, an unfocused message box or a wide code block already at its left end. If a horizontally scrollable block has scrolled right, that gesture scrolls it back first. In a file viewer, swipes starting more than 40 px from the left edge must set off within 150 ms so long-press text selection is not hijacked (`web/swipe-back.ts`). The focused editor, inputs, an active text selection, dialogs, map and remote desktop keep their own gestures. A second finger touching down elsewhere cancels an in-progress row swipe or swipe-back cleanly (`web/swipe.ts`). A sheet can close without going back. The list’s own row swipe leaves 24 px for the browser at either edge, and in a place itself a right swipe opens the menu.

In Focus (`/focus`), swipe left or right (past 90 px with 200 ms velocity carry) to move between cards; cards at the ends resist with 25% follow.

### Becoming a run

For swipe-back, a short, fast flick can go back; moving the finger back towards the starting point can cancel a long one. The page adds 200 ms of the release velocity to the drag and compares that distance to 30% of the width (settling in at most 140 ms).

On touch devices, haptics (`web/haptics.ts`) tick on button presses, held gestures and drag thresholds: Android uses `navigator.vibrate(10)`, while iOS uses a hidden native `<input type="checkbox" switch>` overlay for tap ticks, held-drag ticks (after 225 ms) and drag-strip ticks (`needsDragStrip`). The list or underlying place can take a press at release, before the departing chat finishes sliding away. History may lead to an earlier page, with the last place or current agent as fallback. A wide list click from chat normally replaces the current chat entry; Search links normally add one.

With a fine pointer Enter sends and Shift+Enter writes another line. With a coarse primary pointer plain Enter writes a line and the modified submit shortcut or Send submits. A temporary input can focus during a touch on `+` so that focus passes to the real composer with the keyboard open.

On iOS, the page lays out underneath the software keyboard and reads `visualViewport.height` for available room. Because iOS can misreport `visualViewport.height` after the device is rotated, `roomAbove` (`web/keyboard-room.ts`) cross-checks the reported height against the last trusted keyboard height (or 50% of screen height if none was observed) when no hardware keyboard is detected. An app that lost the focus, as when an iPhone Duo is opened, gets all of its height back, as its keyboard has gone too. On an iPhone on its side it isn't asked at all: what is written in has the top 27% of the screen, and in a browser, whose bars leave no room for that, the keyboard stays away and a line says to turn the phone upright.

While something is written on a Focus card, a phone hides the menu button, the offer of notifications, the count of cards and `+`, and a tall card covers the cloud, so that the card can reach from the clock to the keyboard (`web/places.css`). A card that was scrolled to its end stays there as the keyboard comes and goes.

### While the agent works

At both widths the chat can update independently of the list. The phone’s Back label can count other agents with news. The owner can move between screens without stopping the run. Suggested replies stand after the answer, in what scrolls, and wrap, including long words. “Yes” and “No” can send directly; other suggestions can populate the box for editing.

### When it ends

The phone and wide chat use the same underlying actions. After archiving a conversation or marking it unread, a phone returns to the list. On wide screens the page selects the next rendered row (or the preceding row without duplicating history entries), the first if selection is absent, or `/` if there is none. At `/`, widening mounts New thread, not a blank pane.

The installed page launches at `/` in standalone mode. The manifest supplies a 512 px icon and light launch colours. After the first visit, the page shell and recent state can open from device storage without waiting for the network, though live work still requires the Worker.

```mermaid
stateDiagram-v2
    [*] --> Place
    Place --> Chat: row or Focus card
    Place --> New: plus
    Chat --> Sheet: narrow More
    Sheet --> Chat: dismiss or widen
    Chat --> Panel: choose work
    Panel --> Chat: back or close
    Chat --> Place: narrow back
    New --> Chat: start
```

Source: `web/main.tsx`, `web/page.css`, `web/places.css`, `web/chat.tsx`, `web/chat-sheet.tsx`, `web/focus-view.tsx`, `web/drag-new.ts`, `web/hold-new.tsx`, `web/pull-to-talk.tsx`, `web/haptics.ts`, `web/keyboard.ts`, `web/keyboard-room.ts`, `web/swipe.ts`, `web/swipe-back.ts`, `web/next-steps.tsx`, `web/agent-list.tsx`, `web/message-box.tsx`, `web/public/manifest.webmanifest`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Width, pointer and hover are independent | Widening closes the phone sheet; narrowing does not reopen it. |
| The agent’s state | Working, approval, idle or archived | The menu’s actions follow the state. |
| Whose agent | View or prompt share | Permission limits apply at all widths. |
| Kind of agent | Parent, child, Cloudflare/E2B/Sailbox sandbox or runner | Desktop is only offered for Cloudflare sandboxes, not runners or E2B/Sailbox-only sessions. |
| Keys held | Keyboard need not mean wide | Esc, Ctrl or ⌘K, Pin/Unpin and page shortcuts follow focus. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Back is not Stop | Leaving the chat does not stop work. |
| Another message | A draft can outlive its view | Queue or steering depends on the active run. |
| Go elsewhere | Phone navigation replaces the visible screen | Wider layouts can preserve the list or chat beside work. |
| Agent finishes, asks or fails | Another row can move behind the chat | The active chat can finish with the sheet open. |
| Another approval or question | The list can show an approval inline; Focus queues each card | The phone news dot is not an approval counter. |
| Another wake | Work can begin off screen | Width does not change wake conditions. |
| Reload | The address selects the initial screen | Temporary gestures, sheets and menus are not durable. |
| Hide and return | Opening the keyboard changes available space | Returning refreshes recent state. |
| Network loss | A cache is not proof of connection | An open conversation can reconnect separately; unsent sends retry in the outbox. |
| Sign-in ends | Sign in again | Hiding a pane is not sign-out. |
| Another device or member | Different devices can show different panels | Read state can change on the other device. |
| Target changes | Renames can wrap in the phone sheet | Archive or restore can move the row. |
| Window or touch changes | A layout crossing closes a swipe tray and cancels a `+` drag; a second finger cancels a swipe | An open work address changes layout without starting over. |

## Interactions with other systems

**Access and sharing.** Another member does not get the owner’s actions just by having more room.

**What is kept, and where.** Widths are live. Folds, in-progress question replies and remembered settings are device-local; chat, project and read state live on the Worker.

**Parents and children.** The phone sheet links to a parent; the wide title can link directly. Child rows indent on both.

**Archived agents.** Restore replaces Archive on either layout.

**Offline and reconnection.** Browser history and cached data remain distinct from server availability.

**Other devices and members.** A wide page can support touch. Conversely, narrow screens can have physical keyboards.

**Notifications and unread.** The installed app and browser can have separate notification subscriptions. A press can focus an existing window.

**Slack, the command line and Pi.** These breakpoints describe the browser, not a terminal or Slack client.

**Phone and desktop.** Safe-area bottom insets protect the composer, list, Focus, sheet, changed files, portal, Settings and Cost. A device with no inset adds none. On touch screens, space around a small control expands its reachable target (for example, the 24 px Copy address icon in a portal takes a 44 px tap between Reload and Open, and neighbouring controls do not steal taps). Adjacent lines in a diff and columns in a 90-day chart stay close together: tap anywhere across a line to comment or slide along the chart to read individual days.

**Keyboard and assistive technology.** Fine hover exposes row icons. Tap a timestamp for its full date and time; with a mouse, hover instead. Reduced motion stops the small clouds that mark where an agent stands and what loads.

## Edge cases

A wide code block at its left edge does not prevent a back swipe. A narrow palette omits row-stepping actions even though keyboard commands still exist. Phones expose link and time controls on a message by pressing it. Short Focus cards scroll end to end so controls remain reachable. A short screen may require vertical scrolling to see the last suggested reply.
