# The list of agents

## Summary

The first decision is whose move it is. A family appears once, under its head. Projects narrow that list; they are not its headings. It is the place called Threads; [Focus, Scheduled and Archive](places.md) are the others. From 860 px it stays in a 300 px column beside the open page.

## The simple case

In the preview, the projects stand at the top. “Pinned” has one family. In “Needs you”, “Reply to the venue” asks for permission to send an email and “Rain alerts” asks “Open a pull request for the rain alerts?” To answer either, open it, or press “Focus” beside the heading. The number beside “Offline mode” opens five agents it started.

## The interaction, event by event

### Starting

The list has no visible title; “Agents” is there for screen readers. A phone has the cloud that opens [the menu](places.md), the projects and Search in the bar. A wide screen has the search field and + in the bar, the other places below it, then the projects, and Models, Cost and Settings at the foot. The phone’s + stays at bottom right; hold or slide from it to choose a project. “No agents yet. Start one with +.” is for an empty account, not a list waiting to load.

Projects appear as a sideways strip, which on a phone stays in place as the list scrolls, when there are at least two choices, including “No project” where applicable. They come from the owner’s families in the list, newest request to the head first. Hovering or picking holds their order. Pick again to clear. The list and + follow that choice; Search and the other places do not.

### The cloud

On a wide screen the cloud of the app’s icon sits at the end of the list, awake while one of the owner’s agents works and asleep otherwise; it hops as one starts. When the last thing that needed the owner is settled, a glad one comes up from the foot of the list for under three seconds. A phone has only the cloud in the bar, which hops instead. After an answer given in a chat, it waits until the list is back in sight. Where a list bounces, as on an iPhone, pulling it down, however short it is, brings the cloud of the bar down into the gap and takes it back; nothing else happens, as the list refreshes by itself. None of them takes a press, is read out, or moves when the device asks for reduced motion.

An app opened from a home screen shows the cloud while it loads. It floats off as soon as there is a list, in about half a second, and presses go through it. A browser tab doesn’t show it.

### Ending at once

Pressing a heading folds it. Only non-empty sections appear; Done starts closed. Open, it is laid out like the Archive: Today, Yesterday, Last 7 days, then months, by the family’s last news, and under each name its project and what came of it. A picked project is not named again. The small number on a parent opens its children. “N quiet for days” opens Done families with neither activity nor a read in over three days. Opening a child can reveal a fold; the owner can close it again.

### Becoming a run

A row opens its chat. Reading through the end and sending are separate events. Neither opening a heading nor following a row starts work. [Row actions](row-swipes.md) include Pin, Later and Archive. “Archive all” includes eligible Done families in the chosen project, including quiet ones; the other sections are outside its reach.

### While the agent works

| Section in order | What qualifies |
| --- | --- |
| Pinned | Any member pinned, unless put off. |
| Needs you | A question, approval, failure needing attention or a missed schedule. |
| Ready | Something unread or a timed return, unless a stronger mark wins. |
| Working | Running, including automatic model retries, or going on by itself with work it is in the middle of: a GitHub watch, a look back within the hour, or an unnamed check more often than hourly. |
| Done | No nearer claim. |
| Shared with you | Another member’s agent, outside the owner’s counts. |

What only a time or a failure brings back, and what was put off with Later, is under [Scheduled](places.md) instead. A deferral takes precedence over Pin until interrupted. Archived families are under Archive.

Ready and Done use recent family activity or return time. Other active sections use when the head was asked, falling back to creation. Every minute the page reconsiders times. A missed run is more than 30 minutes late plus the script’s allowance, unless paused.

### When it ends

A small cloud on each row says where its agent stands. An amber one with its paw up marks a request or missed run, a red one with crossed eyes a failure, a smiling blue one news. One that juggles is at work, an amber outline tries its model again, and a grey one asleep waits. A finished check is not shown on list rows. Bold is the row’s own unread or return state, except while its family is working or retrying. A child’s news can instead say “New from …”. The line below the name is for attention, retry, return or child news, not every last message. It wraps to two lines. Rows show no project label. The strip still filters by project.

Reading can hold the selected head in Ready or Working while its mark changes. That does not keep it in Needs you. An explicit unanswered card can still need the owner after reading; a plain read answer alone does not.

```mermaid
stateDiagram-v2
    [*] --> List
    List --> Filtered: pick project
    Filtered --> List: clear or lose choice
    List --> Chat: open row
    Filtered --> Chat: open row
    Chat --> List: return
    Chat --> Chat: change agent
```

Source: `web/agent-list.tsx`, `web/sections.ts`, `web/hooks.ts`, `web/main.tsx`, `web/news.ts`, `web/page.css`, `clients/pi-roam/agent-groups.ts`, `clients/pi-roam/schedule-label.ts`, `test/sections.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone list or persistent left column | Width changes visibility without changing the chosen agent. |
| The agent’s state | Status places the family | The head can move even when a child alone changes. |
| Whose agent | Owned or shared | Shared has a separate section and fewer actions. |
| Kind of agent | Parent or child, project or none | The head determines the project filter. |
| Keys held | Tab focuses links and buttons | J and K step through rendered rows outside fields. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop on the list | Use the chat to stop; the family can move. |
| Another message | Opening does not send | A reply can put the row to work before the next list read. |
| Go elsewhere | Selection changes, not the agent | A wide row replaces an open chat in history. |
| Agent finishes, asks or fails | A collapsed family still has a mark | The selected head can keep its place temporarily. |
| Another approval or question | Independent families count separately | A family’s row names the first one. |
| Another wake | A deferred family may return | A new request for the owner cuts short Later. |
| Reload | Folds survive; project filter resets | A cached list can precede the fresh one. |
| Hide and return | No read just for being hidden | Returning requests the current list. |
| Network loss | A failed refresh stays visible while the saved rows scroll | The chat link and list can recover separately. |
| Sign-in ends | Sign in again | The page clears cached work on detecting sign-out. |
| Another device or member | No shared filter | Reads on another device affect the next refresh. |
| Target changes | Rename changes row text | Archiving splits the active and archived trees. |
| Window or touch changes | A cancelled touch selects nothing | A press briefly defers incoming list changes. |

## Interactions with other systems

**Access and sharing.** Shared agents do not supply project choices.

**What is kept, and where.** Folds are remembered on this device. The tab can keep a recent list. Pin, Later and read state belong to the account.

**Parents and children.** See [child agents](child-agents.md). Head counts are families; the news count on Back is individual agents.

**Archived agents.** A restored family is placed by its current state.

**Offline and reconnection.** The visible page normally reads every five seconds and on return. After a failed read, the notice stays in view even at the bottom of the list. It gives the last successful refresh time or says “Showing the saved list.” A fresh list clears it. The open agent’s working state can come from the live conversation first.

**Other devices and members.** Shared rows identify their owner when known. A view-only member cannot decide an approval.

**Notifications and unread.** Receiving a push does not mark the agent read. See [Notifications](../global/notifications.md).

**Slack, the command line and Pi.** Changes accepted there surface here on refresh. Pi’s groups are not this page’s sections.

**Phone and desktop.** On a phone Search is a magnifier; on wide screens it is a field-shaped trigger in the bar. The + is at bottom right on a phone and in the bar on a wide screen.

**Keyboard and assistive technology.** Heading buttons expose expanded state. Mark labels include “working”, “unread” and “waiting, goes on by itself”.

## Edge cases

An entire project can consist of folded sections. A project filter goes away if the available choices shrink below two. Pinned can contain work that needs the owner, which the count beside Needs you leaves out.

## Open questions and verification

Seen in Chrome preview at 390 and 1440 px: sections, questions versus approval, project strip and opening another row by keyboard. Timing, ordering and missed-run cutoffs checked in source and section tests. The preview’s invented states are not a test of delivery.

Verified against tmustier/cloud-agents commit `5985339`, with failed list refreshes checked at `3551dbc`.
