# Phone and desktop

## Summary

Width determines which screens fit. The primary pointer determines what Enter does. Hover changes which actions are immediately visible. These are separate: a narrow desktop browser gets the phone layout but not necessarily the touch keyboard rules.

## The simple case

At 390 px, tap a row to open chat. “Files” and “Desktop” in the bar are other views of it. More opens a sheet with the full name and, where applicable, its parent, project or sharing, the model and what was used. Use Back to see the list again. At 1440 px the list stays on the left. More now opens a menu; Files can share the rest of the screen with the conversation.

## The interaction, event by event

### Starting

| Width | What fits |
| --- | --- |
| Below 860 px | One main screen. At `/`, Search and the menu share the header. The + floats at bottom right. Back in a chat has a dot for other agents with news. No fixed descriptive banner is needed to reach More. |
| 860–1199 px | A 300 px list and a right-hand screen. Files, Desktop or a portal takes the place of the chat, not the list. At `/` the right side is New agent. |
| From 1200 px | The right-hand area can split into two equal panes, chat and work. The list keeps its width. |

The list + opens New agent. On a phone, hold or slide up from the bottom-right + for [projects, or pull it left to talk](../start/new-agent.md). A row swipe hides it, and the last row scrolls clear of it. On a wide screen the header + can be dragged onto a project filter. On wide screens Search is a trigger above the filters. On a phone the sheet has the model, thinking and topics, then Pin, Later and Stop, and the rest under its own More, with Changed files and Desktop. Opened steps that edited files or worked on the screen link to those too. On a wide page Desktop can be in the header, changed files in More and model settings below the box. The wide menu aligns to its trigger in browsers supporting CSS anchor positioning.

### Ending at once

Swipe right from the chat, even the edge, an unfocused message box or a wide code block already at its left end. If the code has scrolled to the right, that gesture scrolls it back first. The focused editor, inputs, a text selection, dialogs, map and remote screen keep their own gestures. A sheet can close without going back. The list’s own row swipe still leaves 24 px for the browser at either edge.

### Becoming a run

A short, fast flick can go back; moving the finger back towards the starting point can cancel a long one. The page adds 200 ms of the release velocity to the drag and compares that distance to 30% of the width. A supporting phone can tick when the drag passes the threshold in either direction or when a flick commits. Android can vibrate across the chat. On iOS this uses a narrow strip at the left edge and a quick flick may be silent. The feel on a physical phone was not verified. The list can take a press at release, before the departing chat finishes sliding away. The + stays under the chat. History may lead to an earlier page, with the list or the current agent as fallback. A wide list click from chat normally replaces the current chat entry; Search links normally add one.

With a fine pointer Enter sends and Shift+Enter writes another line. With a coarse primary pointer plain Enter writes a line and the modified submit shortcut or Send submits. A temporary input can focus during a touch on + so that focus passes to the real composer with the keyboard open. The page uses the visible viewport for available height.

### While the agent works

At both widths the chat can update independently of the list. The phone’s Back label can count other agents with news. The owner can move between screens without stopping the run. Suggested replies wrap, including long words; the group can scroll vertically when it would take more than 30% of available height. “Yes” and “No” can send directly; other suggestions can populate the box for editing.

### When it ends

The phone and wide chat use the same underlying actions. After putting a conversation away or marking it unread, a phone can return to the list. On wide screens the page can select the next rendered row, otherwise the preceding row, the first if selection is absent, or `/` if there is none. At `/`, widening mounts New agent, not a blank pane.

The installed page launches at `/` in standalone mode. The manifest supplies a single 512 px icon and light launch colours. An installed page still needs the Worker; notification support is not an offline application cache.

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Chat: row
    List --> New: plus
    Chat --> Sheet: narrow More
    Sheet --> Chat: dismiss or widen
    Chat --> Panel: choose work
    Panel --> Chat: back or close
    Chat --> List: narrow back
    New --> Chat: start
```

Source: `web/main.tsx`, `web/page.css`, `web/chat.tsx`, `web/drag-new.ts`, `web/hold-new.tsx`,  `web/keyboard.ts`, `web/swipe.ts`, `web/swipe-back.ts`, `web/next-steps.tsx`, `web/agent-list.tsx`, `web/message-box.tsx`, `web/public/manifest.webmanifest`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Width, pointer and hover are independent | Widening closes the phone sheet; narrowing does not reopen it. |
| The agent’s state | Working, approval, idle or archived | The menu’s actions follow the state. |
| Whose agent | View or prompt share | Permission limits apply at all widths. |
| Kind of agent | Parent, child, sandbox or runner | Desktop is not offered for a runner. |
| Keys held | Keyboard need not mean wide | Esc, Ctrl or ⌘K and page shortcuts follow focus. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Back is not Stop | Leaving the chat does not stop work. |
| Another message | A draft can outlive its view | Queue or steering depends on the active run. |
| Go elsewhere | Phone navigation replaces the visible screen | Wider layouts can preserve the list or chat beside work. |
| Agent finishes, asks or fails | Another row can move behind the chat | The active chat can finish with the sheet open. |
| Another approval or question | The list can show an approval but not answer buttons | The phone news dot is not an approval counter. |
| Another wake | Work can begin off screen | Width does not change wake conditions. |
| Reload | The address selects the initial screen | Temporary gestures, sheets and menus are not durable. |
| Hide and return | Opening the keyboard changes available space | Returning refreshes recent state. |
| Network loss | A cache is not proof of connection | An open conversation can reconnect separately. |
| Sign-in ends | Sign in again | Hiding a pane is not sign-out. |
| Another device or member | Different devices can show different panels | Read state can change on the other device. |
| Target changes | Renames can wrap in the phone sheet | Archive or restore can move the row. |
| Window or touch changes | A layout crossing closes a swipe tray and cancels a + drag | An open work address changes layout without starting over. |

## Interactions with other systems

**Access and sharing.** Another member does not get the owner’s actions just by having more room.

**What is kept, and where.** Widths are live. Folds and remembered settings are device-local; chat, project and read state live on the Worker.

**Parents and children.** The phone sheet links to a parent; the wide title can link directly. Child rows indent on both.

**Archived agents.** Restore can replace Archive on either layout.

**Offline and reconnection.** Browser history and cached data remain distinct from server availability.

**Other devices and members.** A wide page can support touch. Conversely, narrow screens can have physical keyboards.

**Notifications and unread.** The installed app and browser can have separate notification subscriptions. A press can focus an existing window.

**Slack, the command line and Pi.** These breakpoints describe the browser, not a terminal or Slack client.

**Phone and desktop.** Bottom insets protect the composer, list, sheet, changed files, portal, Settings and Usage. A device with no inset adds none. On touch screens, space around a small control can be part of its target. For example, the 24 px Copy address icon in a portal takes a 44 px tap between Reload and Open. Adjacent lines in a diff and columns in a 90-day chart stay close together. Tap anywhere across a line to comment or slide along the chart to read individual days.

**Keyboard and assistive technology.** Fine hover exposes row icons. Tap a timestamp for its full date and time; with a mouse, hover instead. Reduced motion stops the small clouds that mark where an agent stands and what loads.

## Edge cases

A wide code block at its left edge no longer prevents a back swipe. A narrow palette omits row-stepping actions even though keyboard commands still exist. Phones can expose link and time controls on a message by pressing it. A short screen may require vertical scrolling to see the last suggested reply.

## Open questions and verification

Seen in Chrome preview at 390×844, 1024×768 and 1440×900: sheet, width crossing, long reply labels, list controls and side-by-side changes. Browser checks do not establish actual iPhone safe-area dimensions, system gesture competition, OS notification delivery or screen-reader behaviour.

Verified against tmustier/cloud-agents commit `5985339`.
