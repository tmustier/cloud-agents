# The list of agents

## Summary

The first decision is whose move it is. A family appears once, under its head. Projects narrow that list; they are not its headings. This is the place called **Threads**; [Focus, Scheduled and Archive](places.md) are the others. From 860 px it stays in a persistent left column beside the open page.

## The simple case

Projects stand in a horizontal strip at the top. “Pinned” has one family. In “Needs you”, “Reply to the venue” asks for permission to send an email and “Rain alerts” asks “Open a pull request for the rain alerts?”. To answer either, open it, or press “Focus” beside the heading. The number beside “Offline mode” expands the agents it started.

## The interaction, event by event

### Starting

The list has no visible title; “Agents” is there for screen readers. A phone has the cloud that opens [the menu](places.md) and the projects strip in the bar, and at the foot the switch between Focus and Threads on the left and Search beside `+` on the right. A wide screen has the search trigger and `+` in the bar, links to the other places below it, then the projects strip, and Models, Cost and Settings at the foot. The phone’s `+` stays at bottom right; hold or slide up from it to choose a project, or pull left to talk. “No threads yet. Start one with +.” appears only for an empty account, not while the list is loading (which shows placeholder skeleton rows).

Projects appear as a sideways strip — staying in place on a phone as the list scrolls — whenever there are at least two choices, including “No project” where applicable. They come from the owner’s families in the list, newest request to the head first. Hovering or picking freezes their order, and picking a project glides it to the start of the strip. Pick again to clear; on a phone “All” stays in front of the strip and does the same. The list and `+` follow that choice; Search and the other places do not.

### From the foot

On a phone the list reads upwards: the newest thread of each section is its lowest row, and the sections stand in turn, so Pinned is at the foot by the thumb, Needs you above it, and Shared with you at the top. It opens at its foot, a short list rests there, and as long as the reader is there it stays there, whatever comes or goes. Higher up, the lowest row in sight holds still instead. A section’s heading is still above its rows and stays at the top of the screen while they pass; opening a section makes it grow upwards from where it stood. In Done the newest day is lowest, and the inactive ones are above the others. What the page asks above the list otherwise, such as the offer of notifications, is below it. The agents a row has started stay under it in their usual order. A wide screen reads downwards. The habit `newestAtFoot` ([habits](../../habits.md)) has a phone do so too.

### The cloud

On a wide screen the cloud of the app’s icon sits at the end of the list, awake while any of the owner’s agents works and asleep otherwise; it hops as one starts. When the last thing that needed the owner is settled, a glad cloud rises from the foot of the list briefly. A phone has only the cloud in the bar, which hops instead. After an answer given in a chat, it waits until the list is back in sight.

Where the list bounces on overscroll, as on an iPhone, the bar’s cloud doesn’t move with a pull: at 14 px it looks down at the list and is startled, with wide eyes and an amber “!”. Once that is over and the list is 68 px down or more, it runs after the first section heading, grips it, squeezes its eyes shut and pulls without a rest, trembling and sweating; the further the list is pulled, the further back it leans. It wins: the list comes up slowly, at 45 px a second, while the finger still holds it, and once it is in its place the finger has lost it until it touches anew. Then, or when the finger lets go before, the cloud flies back to the bar with a glad face. A list let go while it is still 90 px down or more is a slingshot, whose moves are reckoned as those of a spring with a soft weight on it: the list shoots up and squashes the cloud that holds it into the gap below the top of the page, where it bursts: its puffs fly about the gap while its face looks after them, and come back one by one. The cloud shakes itself, looks down at the list, a bit annoyed, with the cross mark of a comic (💢) throbbing on its brow, and hops into the bar. If it was still in the bar, the same happens to it there. Nothing of it leaves the page. A finger on its way up when it lets go scrolls as ever. Nothing else happens, because the list refreshes by itself. None of the decorative clouds takes a press, is read out, or moves when reduced motion is enabled.

An app opened from a home screen shows the opening cloud while it loads. It floats off as soon as there is a list, and presses pass through it. A regular browser tab does not show it.

### Folding and Done

Pressing a section heading folds it (except “Needs you”, which does not remember being folded across reloads). Only non-empty sections appear; **Done** starts closed. When folded, a section’s heading shows the distinct marks hidden inside it. Open, **Done** is laid out by day like the Archive (`Today`, `Yesterday`, `Last 7 days`, then months) by the family’s last news, and under each name says what came of it. Rows don’t name their project; the buttons on top filter by it.

“N inactive” folds Done families with neither activity nor a read in over three days. The small number on a parent expands its active children. Opening a child or a quiet agent reveals its fold; the owner can close it again.

### Becoming a run

A row opens its chat (warming the chat stream on pointer down or hover). Reading through the end and sending are separate events. Neither opening a heading nor following a row starts work. [Row actions](row-swipes.md) include Read/Unread, Later, Pin and Archive. “Archive all” on Done covers eligible Done families in the chosen project, including quiet ones; other sections are outside its reach.

### While the agent works

| Section in order | What qualifies |
| --- | --- |
| Just sent | Appears for up to 10 minutes after sending with “Choose for me”. Lists each thread that received a part, with its words and a “Change” picker to reroute a part to another thread, a new thread, or take it back. Any questions asked about threads show as answer cards above the list (below it on a phone), each with links to the relevant threads and “Start a thread with this”. |
| Pinned | Any member pinned, unless put off with Later. |
| Needs you | A question, approval, failure needing attention, or a missed schedule. Has a “Focus” button beside the heading. |
| Ready | Something unread or a timed return from Later, unless a stronger mark wins. |
| Working | Running, including automatic model retries, or going on by itself with work it is in the middle of: a GitHub watch, a one-shot due within an hour of last activity, or an unnamed sub-hourly check that has run for less than a day. Actively running families sort before resting own-work ones. |
| Done | No nearer claim, including families whose pending approvals were all decided and are still in their undo window. |
| Shared with you | Another member’s agent, outside the owner’s counts. |

What only a time or a failure brings back, and what was put off with Later, is under [Scheduled](places.md) instead. A deferral takes precedence over Pin until interrupted. If the owner writes, an agent comes to need them, or (for “until news”) says something after the deferral was set, the deferral is cut short and its old deadline is ignored so it does not resurface later as a timed return. Archived families live under Archive.

Ready and Done order by recent family activity or return time. Other active sections order by when the head was last asked, falling back to creation. Every minute the page reconsiders times. A missed run is more than 30 minutes late plus the script’s allowance, unless paused.

### Calm updates, motion and marks

A small cloud on each row shows where its family stands: an amber one with its paw up marks a request or missed run, a red one with crossed eyes a failure, a smiling blue one unread news, one with three balls active work, which it juggles two rounds every ten seconds or so and then holds up, an amber outline an automatic model retry, and a grey sleeping one waiting on its own work. Expanded, a parent that is not running itself while its agents are shows the sleeping cloud, as their rows show who is at work; folded, its cloud juggles for them. A finished check is not shown on list rows. Bold indicates the row’s own unread or timed-return state, except while its family is working or retrying. A child’s news can show “New from …” on the head’s line. The line below the name is reserved for attention, retry, return, own-work status, waiting-to-send status, Just sent words, or child news (and the summary in Done), not every last message. Where it is about another agent of the family, or says why it is there (“Back from Later”, “Not sent”), that comes first in the colour of names, apart from what is said.

- **Held rows.** Reading can hold the selected head in `Ready` or `Working` while its mark changes (unless put off with Later or moved to `Needs you` or `Pinned`). An explicit unanswered card still needs the owner after reading; a plain read answer alone does not.
- **Opened threads.** A thread opened from the list, or while the list was behind it, before it was done stays in `Ready` once read, no longer bold, so that going back finds it where it was. It goes to `Done` (or [Scheduled](places.md)) when the owner looks away: goes to another place that covers the list, or leaves the page for two minutes. A page out of sight counts as left, and so does one still in view beside another window that has the keyboard; there the rows go once the two minutes are over, else as the owner comes back. A shorter glance elsewhere changes nothing. The chat on screen then stays all the same. Going to work, needing the owner, pinning, Later, Archive and a decided approval move it at once.
- **Immediate local updates.** Confirmed pin, rename, read/unread, share, project move, schedule, watch, Later, archive and restore writes update the list immediately without waiting for the next poll. Pending question answers, held/sent approval decisions, held archives and held deferrals also reflect on the list immediately and revert if undone or failed.
- **Gesture protection and glide.** While a pointer is pressed on the list (for up to 1.5 s, releasing after the click) or a row swipe is active, incoming list polls are held so rows do not shift under a finger. When rows move between sections, smooth glides, rows that slide into the heading of a folded section before the rest closes up, exit ghosts (bounded to the list’s height so exiting rows do not lengthen it), scroll anchoring and arrival highlights keep the list readable.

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

Source: `web/agent-list.tsx`, `web/foot.ts`, `web/sections.ts`, `web/opened.ts`, `web/list-writes.ts`, `web/list-motion.ts`, `web/just-sent.ts`, `web/just-sent-view.tsx`, `web/pulled-cloud.tsx`, `web/startle.ts`, `web/tug.ts`, `web/haul.ts`, `web/sling.ts`, `web/fling.ts`, `web/poof.ts`, `web/drawn.ts`, `web/hooks.ts`, `web/main.tsx`, `web/news.ts`, `web/page.css`, `clients/pi-roam/shared/later.ts`, `clients/pi-roam/shared/agent-groups.ts`, `clients/pi-roam/shared/schedule-label.ts`, `test/sections.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone list or persistent left column | Width changes visibility without changing the chosen agent. |
| The agent’s state | Status places the family | The head can move even when a child alone changes. |
| Whose agent | Owned or shared | Shared has a separate section and fewer actions. |
| Kind of agent | Parent or child, project or none | The head determines the project filter. |
| Keys held | Tab focuses links and buttons | `J` and `K` step down and up through rendered rows outside fields. After Archive or Later the next thread is the one that counts less: below on a wide screen, above on a phone. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop on the list | Use the chat to stop; the family can move. |
| Another message | Opening does not send | A reply can put the row to work before the next list read. |
| Go elsewhere | Selection changes, not the agent | A wide row replaces an open chat in history. |
| Agent finishes, asks or fails | A collapsed family still has a mark | The selected head can keep its place in Ready or Working temporarily, and stays in Ready once left. |
| Another approval or question | Independent families count separately | A family’s row names the first one. |
| Another wake | A deferred family may return | A new request or owner message cuts short Later and cancels its deadline. |
| Reload | Folds survive; project filter resets | A cached list can precede the fresh one. |
| Hide and return | No read just for being hidden | After two minutes, threads that were read leave Ready on return. Returning requests the current list. |
| Network loss | A failed refresh stays visible while saved rows scroll | The chat link and list can recover separately. |
| Sign-in ends | Sign in again | The page clears cached work on detecting sign-out. |
| Another device or member | No shared filter | Reads on another device affect the next refresh. |
| Target changes | Rename changes row text immediately | Archiving splits the active and archived trees. |
| Window or touch changes | A cancelled touch selects nothing | A pointer press or active swipe defers incoming list polls. |

## Interactions with other systems

**Access and sharing.** Shared agents do not supply project choices.

**What is kept, and where.** Folds are remembered on this device. The tab can keep a recent list. Pin, Later and read state belong to the account.

**Parents and children.** See [child agents](child-agents.md). Head counts are families; the news count on Back is individual agents.

**Archived agents.** A restored family is placed by its current state.

**Offline and reconnection.** The visible page normally polls every five seconds and on return. After a failed read, the notice stays in view even at the bottom of the list, showing the last successful refresh time or “Showing the saved list.” A fresh list clears it. The open agent’s working state can come from the live conversation first.

**Other devices and members.** Shared rows identify their owner when known. A view-only member cannot decide an approval.

**Notifications and unread.** Receiving a push does not mark the agent read. See [Notifications](../global/notifications.md).

**Slack, the command line and Pi.** Changes accepted there surface here on refresh. Pi’s groups are not this page’s sections.

**Phone and desktop.** On a phone Search is a magnifier at the foot, beside `+`; on wide screens it is a field-shaped trigger in the bar. The `+` is at bottom right on a phone and in the bar on a wide screen.

**Keyboard and assistive technology.** Heading buttons expose expanded state. Mark labels include “working”, “unread”, “waiting, goes on by itself” and “missed a scheduled run”.

## Edge cases

An entire project can consist of folded sections. A project filter goes away if the available choices shrink below two. Pinned can contain work that needs the owner, which the count beside Needs you leaves out (though Focus and the app badge include it).
