# The chat's title bar, the ⋯ menu and the bottom sheet

## Summary

The bar across the top of a chat says which agent this is and holds the controls that act on the agent as a whole rather than on its conversation. From left to right: on a narrow page a back arrow with a count of other agents "with news"; the title (the parent's name as a link if it has a parent, the agent's name, and on a narrow page a line of figures under it); a pill with the size of its file changes; on a wide page a Desktop button; an Archive button that needs two presses; and "More" (⋯).

"More" opens two different things. On a wide page it is a small menu of up to nine actions. On a narrow page it is a bottom sheet that holds the same actions and also everything a wide page puts elsewhere: the project and repository, model and thinking level, context and cost, and doors to Desktop and Changes.

The actions are: Rename, Share, Put in / Move to a project, Pin / Unpin, Mark as unread, Tokens and cost, then one of "Stop it and its agents" (while a run is in progress) or "Compact the conversation" (at rest), then Restore (archived) or Archive (when allowed). All of them act at one press with no confirmation. All of them are also in the palette and behind "/" in the message box, with the same words. When one fails, the reason appears as red text at the end of the conversation, not in the bar or the menu.

A member looking at someone else's agent gets the name, the changes pill, and a menu with one item, "Tokens and cost".

Sharing, moving, tokens and cost, archiving and restoring have their own documents ([sharing](sharing.md), [projects](projects.md), [model-context-cost](model-context-cost.md), [archiving](archiving.md)); this one says where their doors are, and owns Rename, Pin, Mark as unread, Compact, the Archive button's two presses and the bar itself. Changes is in [changes](changes.md); Desktop in [portal-and-desktop](portal-and-desktop.md); what "Stop it and its agents" does to the run is in [sending](sending.md) and the [turn model](../foundations/turn-model.md#stop).

## The simple case

On a phone the owner opens "overnight-devloop". The bar shows a back arrow with a blue "6" on it, the name in bold, under it a grey line "477.3K/1M · $12.23 · O…", a pill "+25 −15", an archive icon, and "⋯".

They press "⋯". A sheet rises over the lower three quarters of the screen: the name; "weather-app · ada/weather-app"; a "Claude Opus 5.5" chooser and a row "off low med high"; a card with a meter and "Context 477.3K of 1M tokens (48%)", "Read from cache 93%", "Cost so far $12.23"; two large buttons "Desktop" and "Changes"; then a list: "Rename", "Share with the workspace", "Move to another project", "Pin", "Mark as unread", "Compact the conversation", and below a rule, "Archive".

They press "Pin". The sheet closes. Nothing else on the screen changes. In the list, which they are not looking at, the agent has moved to the "Pinned" group; the next time the sheet opens the item reads "Unpin".

Seen in the preview at 390×844: `pictures/header/phone-title-bar.png`, `pictures/header/phone-sheet.png`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> bar
    bar --> menu_or_sheet : press "More" (narrow: or the line under the title)
    menu_or_sheet --> bar : Escape, press outside, (sheet) the scrim
    menu_or_sheet --> dialog : Rename, Share, Move, Tokens and cost (the menu or sheet closes first)
    dialog --> bar : the dialog is closed or submitted
    menu_or_sheet --> in_flight : Pin, Unpin, Mark as unread, Compact, Stop, Restore, Archive
    dialog --> in_flight : the dialog's own request (Rename, Share)
    in_flight --> bar : the Worker accepts, then the list is read again
    in_flight --> bar_with_notice : it fails (red text at the end of the conversation)
    in_flight --> list : Mark as unread and Archive leave the chat
    bar --> dropped : any of these pressed while another of the chat's actions is in flight (nothing happens)
    dropped --> bar
```

```mermaid
stateDiagram-v2
    [*] --> icon : own agent, not archived, nothing in its family busy
    icon --> armed : press (the icon grows into a filled "Archive" button)
    armed --> armed : a second press within 250 ms (ignored as the same tap bouncing)
    armed --> icon : 3 s pass, or a press anywhere else on the page
    armed --> archiving : a second press after 250 ms
    archiving --> [*] : archived, the list is read, the page goes to the list
    archiving --> icon : refused (red text at the end of the conversation)
    icon --> [*] : a run starts in the family (the button is removed, armed or not)
```

### Starting: what the bar shows

**Back (narrow only).** An arrow named "All agents". When other agents have something for the owner it carries a blue badge with their number and is named "All agents, 6 with news". The number counts every agent other than this one that is not archived and either *needs you* or is *unread*; it counts agents, children included, not families, so it need not equal the list's filter counts. It follows the list, so it is up to 5 seconds behind. Pressing it goes back to the list ([navigation](../foundations/navigation.md#back)). On a wide page the button is not shown; the list is beside the chat.

**Parent link.** If the agent was started by another agent in the owner's list, that agent's name is a small grey link above the name and opens the parent's chat. ⌘/Ctrl+click opens it in a new tab. A child whose parent is not in the list has no link.

**Name.** One line, cut with "…". Before the list has loaded, or for an agent the reader cannot see, it reads "Agent". The browser tab's title is the same name. The name changes by itself once, when the judge titles the first run ([agent-states](../foundations/agent-states.md)).

**The line under the name (narrow only).** One grey line, a button named "About this agent: …", that opens the sheet. What it says depends on what has loaded:

1. once the models and the chat's live link are in: the figures, "477.3K/1M · $12.23 · Opus 5.5 med": tokens in the model's context over the model's window, cost so far, the model's name without "Claude ", and the thinking level ("min" and "med" shortened, others in full, nothing when off). Unknown context is "–"; a cost under half a cent is "<$0.01".
2. before that: the agent's status line from the list ("Asks whether to merge pull request 12");
3. failing that: the repository;
4. failing that: an empty line.

It is cut with "…" when it does not fit. With the changes pill and the archive button both in the bar on a 390 px screen it is cut to "477.3K/1M · $12.23 · O…", losing the model and thinking level entirely (seen). With only "⋯" beside it, it fits. On a wide page this line does not exist; the same figures are under the message box.

**Changes stat.** See [changes](changes.md#starting). Present only when the last reading lists a changed file. Pressing it opens Changes, or closes it if it is open beside the chat.

**Desktop (wide only).** A screen icon named "Desktop", for the owner's own, unarchived agent in a sandbox. On a narrow page the same door is a large button in the sheet.

**Archive.** A box-with-arrow icon named "Archive", shown to the owner when the agent is not archived and neither it nor any agent below it is busy or waiting for an approval. Described under [Becoming a run](#becoming-a-run).

**More.** "⋯", named "More".

Nothing in the bar shows: the project, the repository (narrow: in the sheet), whether the agent is shared, whose it is, whether it is archived, pinned, working, stopped or failed, its sandbox, or its model (narrow: the cut line).

### Starting: the menu and the sheet

**On a wide page** "More" opens a menu fixed at the top right corner of the window, 8 px from the edge and just under the bar, whatever is beside the chat. With Changes, Desktop or a portal open beside the chat, the "⋯" button is in the middle of the window and the menu opens over the other column's top right (`pictures/header/wide-menu-opens-over-changes-far-from-its-button.png`). It closes on Escape, a press outside, or choosing an item.

**On a narrow page** "More" and the line under the name both open the bottom sheet, with a dimmed scrim over the chat. From the top:

| Part | What it shows | For a member |
| --- | --- | --- |
| A grab handle | decoration | the same |
| The name | one line, cut | the same |
| Project and repository | "weather-app · ada/weather-app"; one of them alone; nothing if neither | the same |
| Whose it is | not shown for the owner | "Grace Hopper’s agent, shared with the workspace to read." or "…to prompt. It works with their sign-ins and at their cost." |
| Model and thinking | the model chooser and the levels in a row; only once models and the live link have loaded | not shown |
| The figures card | a meter and "Context", "Read from cache", "Cost so far"; one button, opening "Tokens and cost" | shown |
| Doors | "Desktop" (if it has one) and "Changes" (always) | "Changes" only |
| The actions | the menu's items, without "Tokens and cost" once the figures card is showing | none once the card shows; "Tokens and cost" before |

It closes on Escape, a press on the scrim, or choosing anything in it (each door and action closes it first). It does not close when the model or thinking level is changed.

**The items**, in order, for the owner:

| Item | Shown when | At the press | Feedback on success | What fails |
| --- | --- | --- | --- | --- |
| "Rename" | always | opens the Rename dialog | the name changes in the bar, the list, the tab title and the sheet | an empty name is refused by the Worker with "name is required" (the dialog itself never sends one) |
| "Share with the workspace" / "Shared: workspace can read" / "Shared: workspace can prompt" | the workspace has another enabled member, or the agent is already shared | opens the Share dialog ([sharing](sharing.md)) | the item's own words are the only place the chat states the sharing | see sharing |
| "Put in a project" / "Move to another project" | always; the first when it is in none | opens the Move dialog ([projects](projects.md)) | the row changes group in the list; on narrow the sheet's project line | see projects |
| "Pin" / "Unpin" | always, also on an archived agent | sent at once | the row moves into or out of "Pinned" in the list; in the chat nothing but the item's word next time | — |
| "Mark as unread" | always, also while working | sent at once, then the page leaves the chat for `/` | narrow: the list, with the row bold and a blue dot. wide: the new-agent screen, with the row bold in the list | — |
| "Tokens and cost" | always (in the sheet only until the figures card shows) | opens the dialog ([model-context-cost](model-context-cost.md)) | — | — |
| "Stop it and its agents" | a run is in progress | sent at once, for this agent and every agent below it | "Working…" goes, the Send button returns, the watch, schedule and portal chips disappear, the item becomes "Compact the conversation", the Archive button appears | a stop that outlasts the page's 30 s limit shows a timeout although the Worker goes on; warnings from a failed save of the sandbox's files are returned and not shown |
| "Compact the conversation" | no run is in progress, also on an archived agent | sent at once | later, a marker "Earlier conversation, summarized" in the conversation and the context figure dropping to "–" until the next answer | "This conversation is still too short to compact." |
| "Restore" | the agent is archived | sent at once, for it and every agent below it | the row leaves "Archived"; the Archive and Desktop buttons appear in the bar | — |
| "Archive" | as the bar's button | sent at once, one press | the page goes to the list | "still running: *names*" |

In the sheet "Stop it and its agents" is in red and "Archive" / "Restore" sit under a rule; in the wide menu every item looks the same.

### Ending at once

- Closing the menu or sheet without choosing.
- The Rename dialog submitted with the name unchanged, or empty or only spaces: it closes and nothing is sent, with no word about the empty name.
- An armed Archive button left for 3 seconds or disarmed by pressing anything else.
- Any item pressed while another of this chat's actions is still in flight: nothing happens and nothing says so. (The chat has one "action in flight" for the menu, the Archive button, "Show earlier messages", the model and thinking choosers, the chips' × and jumping to a linked message.)

### Becoming a run

None of these starts an agent's run; "becoming a run" here is the request leaving the page.

**Rename.** A small dialog with no heading: one field holding the current name, with the cursor at its end, and a "Rename" button. Enter or the button submits. There is no Cancel button; Escape closes it on a keyboard; pressing outside does nothing (seen at 390×844: the only ways out on a phone are submitting the unchanged name or the keyboard's own dismissal followed by "Rename"). The dialog closes at once on submit, before the Worker has answered; the new name shows after the answer and a fresh list read (about a second in the offline Worker). There is no length limit on either side. A name set by hand is never replaced by the judge's title.

> Technical note: the judge's title is applied only if the name still equals the automatic one (the first 60 characters of the task) at that moment. A rename submitted while the first run is being judged wins either way.

**Pin, Unpin, Restore.** One request; then the list is read again.

**Mark as unread.** The Worker sets *seen through* to 0, which makes the agent unread whatever its last run was ([agent-states](../foundations/agent-states.md)); then the page pushes `/` as a new history entry and reads the list. Because it is a new entry and not a step back, the chat is the previous page: the browser's or the phone's Back from the list reopens the chat, the end of the conversation is on screen, and the agent is marked read again (seen at 390×844 in the preview: the row went bold, Back, the row was no longer bold).

**Compact the conversation.** The Worker starts a summary of the older part of the conversation and answers after at most 1.5 seconds: with the refusal if it found nothing to summarize in that time, otherwise with success, although the summary is still being written. The page then shows nothing until the marker arrives.

> Technical note: "Making room in its memory…" is drawn only where "Working…" would be, that is while a run is in progress. A compaction started by hand at rest is not a run, so no line shows (inferred from `web/chat.tsx` and `src/timeline-view.ts`, where `busy` is "a run exists" and `compacting` is separate; not seen, because the offline conversation was always "too short"). The harness also records a compaction failure, which the page never reads.

**Stop it and its agents.** One request that stops each agent of the family in turn: the run is ended, schedules removed, portals closed, watches ended, the sandbox shut down after saving its files. None of that is restored by anything. No confirmation is asked.

**Archive, from the bar.** The first press only arms: the icon grows into a filled button with the word "Archive" (named "Press again to archive"), pushing the title narrower. A second press on it archives; one sooner than 250 ms is ignored. It disarms after 3 seconds or on a press anywhere else. While any of the chat's actions is in flight the button is disabled. On success the list is read and the page goes to the list (back, if it came from there; otherwise the address is replaced with `/`, which on a wide page is the new-agent screen). The same action from the menu, the sheet, the palette or ⌘⇧E / Ctrl+Shift+E takes one press. [archiving](archiving.md) owns what archiving does.

### While the agent works

A run in progress changes the bar in three ways: the Archive button is gone (also for a busy child anywhere below); "Compact the conversation" is replaced by "Stop it and its agents"; and on a narrow page the figures in the line under the name move as answers arrive. Rename, Share, Move, Pin, Mark as unread, Tokens and cost and the Changes stat work as at rest. The model and thinking choosers in the sheet apply "from the next model request on".

The menu and the sheet are redrawn live while open. If the run ends with the sheet open, "Stop it and its agents" turns into "Compact the conversation" in the same place and "Archive" is added below; if a run starts, the reverse (seen at 390×844 in the offline Worker). A press aimed at one can land on the other.

### When it ends

After a successful action the page reads the list again, so the row, the groups, the counts and the bar agree within that read. After a failed one, a red notice with the Worker's words is placed in the conversation after its last row and before the chips. If the owner has scrolled up, or the conversation is long, it is out of view; nothing in the bar, the menu or the sheet says that anything failed (seen at 390×844 in the offline Worker: "Compact the conversation" on a long conversation scrolled to the top put "This conversation is still too short to compact." 9,766 px down, `pictures/header/phone-compact-refused-nothing-on-screen.png`). The notice stays until the next action of the chat starts.

Source: `web/chat.tsx` (`Chat`: `ownItems`, `items`, `act`, `archive`, `hasDesktop`, `facts`, the bar and the `Drawer`; `Rename`; `Menu`), `web/archive-button.tsx`, `web/figure-text.ts` (`figureLine`), `web/figures.tsx` (`FigureCard`), `web/news.ts`, `web/hooks.ts` (`useAction`, `go`, `back`, `toList`), `web/api.ts`, `src/index.ts` (`name`, `seen`, `pin`, `compact`, `stop`, `archive`, `restore` routes), `src/agent.ts` (`rename`, `compact`, `stop`, `NOTHING_TO_COMPACT_MS`), `src/agent-rows.ts` (`writeSeen`), `clients/pi-roam/agent-tree.ts` (`canArchive`), `test/phone.test.ts` ("the line under an agent's name").

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: back arrow with count; the line under the name; no Desktop button; "More" opens the sheet. Wide: no back arrow, no line under the name, Desktop button, "More" opens the menu; figures and choosers are under the message box. A child's title is three lines on narrow (parent, name, figures) and two on wide. | Crossing 860 px with the sheet open removes the sheet (it exists only on narrow); the menu, if open, stays. Dialogs stay. |
| The agent's state | Working: no Archive; "Stop it and its agents". At rest: Archive (if nothing below is busy); "Compact the conversation". Needs you, failed: as at rest; the bar shows neither. Waiting for an approval: no Archive; "Stop it and its agents" once the live link is in, "Compact the conversation" before that. Stopped: as at rest. Archived: no Archive, no Desktop; "Restore"; Pin and Compact still offered; the bar does not say "archived". | The bar and an open menu or sheet follow the state as it changes. |
| Whose agent | Own: all of it. Shared to prompt or to read: back, parent link, name, the line under the name, the Changes stat, and "More" with only "Tokens and cost" (wide) or the sheet with whose-it-is, the figures card and "Changes" (narrow). No Desktop, no Archive, no choosers. | A change of sharing shows at the next list read. |
| Kind of agent | Started by another agent: the parent link. On a runner: no Desktop anywhere, no Changes stat. In no project: "Put in a project". No repository and no project: the sheet has no second line. | Moving it changes the sheet's project line at the next list read. |
| Keys held | ⌘/Ctrl on the parent link opens a new tab. ⌘⇧E / Ctrl+Shift+E archives the open agent in one press, when the focus is on the page or in an empty message box. Escape closes the menu, the sheet and the Rename dialog. Enter submits Rename. The menu's items are plain buttons reached with Tab; there are no arrow keys or letters. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (menu, sheet or dialog open; Archive armed) | While the request is in flight, and after |
| --- | --- | --- |
| Stop | The Stop button in the message box is a different stop (the run only). "Stop it and its agents" has no cancel and no undo. An armed Archive is cancelled by pressing elsewhere. A Rename is cancelled with Escape. | No request can be withdrawn. Mark as unread is undone by opening the chat; Pin by Unpin; Archive by Restore (without its schedules and watches); Rename by renaming; Compact and Stop not at all. |
| Sending another message meanwhile | Pressing in the message box disarms Archive. A message that starts a run removes the Archive button and swaps Compact for Stop in an open menu or sheet. | A message sent to an agent being archived restores it. |
| Going elsewhere in the page | Opening another agent, the list or the palette closes the sheet and dialogs with the chat; a typed new name is lost. | The request completes on the Worker. Its failure notice belongs to the chat that was left and is never seen. The list is still read again. |
| The agent finishes, asks or fails meanwhile | An open sheet or menu changes under the finger (Stop ↔ Compact; Archive appears or goes). The Archive button appears in the bar when the run ends and disappears, armed or not, when one starts. | Archive pressed as a run starts is refused with "still running: *name*" at the end of the conversation. Compact pressed as a run starts: not read. |
| An approval or another agent's question arrives | The back arrow's count rises at the next list read. An approval for this agent or one below removes the Archive button. | No effect. |
| The agent is woken by something else | As "finishes" above: a schedule, a watch or a child's report starting a run removes Archive and turns Compact into Stop with no other sign in the bar. | The same. |
| Reload | The menu, the sheet, an open dialog with its typed name, and an armed Archive are all gone; the chat reopens with the bar as the list now has it. | A request already sent completes; the page has forgotten it. After "Mark as unread" the page is at `/`. |
| The page is hidden or closed and shown again | Open menu, sheet and dialogs are still there on return. The armed Archive has timed out. The count on the back arrow is corrected at once. | The request completes; the list is read on return. |
| The network is lost | Opening the menu, the sheet and the dialogs needs no network. The bar keeps the last list's name and count with no sign of age. | "Can't reach the server." at the end of the conversation when the request cannot leave; the browser's own timeout words after 30 seconds when it leaves and gets no answer. Nothing is retried; the owner presses again. A Rename's typed name is gone, because the dialog closed at submit. |
| The sign-in runs out | No effect until something is pressed. | "You're signed out." with a "Sign in" button, at the end of the conversation. |
| Second device or tab, or another member | Name, pin, archive and sharing changed elsewhere show at the next list read (5 s while visible). An open Rename dialog keeps the name it opened with in its field. | Two devices renaming: the last request wins. Pinning is per owner, not per device. |
| The target changes underneath | Renamed (by the judge or elsewhere): the bar, the tab title and the sheet's name change; an open Rename field does not. Archived elsewhere or by itself: the Archive button goes and "Restore" appears; the chat stays open and says nothing. Restored: the reverse. Moved: the item's words and the sheet's line. Stopped by its parent: as a run ending. Sandbox replaced: no effect on the bar. | Archive pressed on a device whose list has not yet caught up with an archive made elsewhere: not read. |
| The window changes | Narrow → wide removes the sheet and the line under the name and adds the Desktop button; wide → narrow the reverse. The menu stays at the window's top right as the window resizes. The on-screen keyboard opens for the Rename field; how the dialog sits above it was not seen (no on-screen keyboard in the test browser). | No effect. |

## Interactions with other systems

**Access and sharing.** The Worker lets a member read (conversation, changes, usage) and, if shared to prompt, send and stop a run; every other action here is "only its owner can do this" (403). The page does not offer them to a member. For an address whose agent is not in the reader's list (wrong id, not shared, list not yet loaded) the page assumes the reader is the owner and shows the whole menu and the Archive button under the title "Agent"; each press then fails with "no such agent" (seen at 1440×900).

**What is kept, and where.** Name, pin, seen through, sharing, project and archived are on the Worker and the same on every device. Whether the menu or sheet is open, which dialog is open, what is typed in Rename and whether Archive is armed are in the page's memory only.

**Parents and children.** The parent link is the only way up from a child's chat other than the list. Archive, Restore, Stop and Share act on the agent and everything below it; Rename, Pin, Mark as unread, Compact and Tokens and cost on this agent; what Move does to the agents below is in [projects](projects.md). The Archive button on a parent is hidden while any agent below is busy, with nothing to say which or why.

**Archived agents.** An archived agent's chat opens normally. The bar loses Archive and Desktop; the menu gains "Restore" and keeps "Pin", "Mark as unread" and "Compact the conversation". Neither the bar nor the sheet says the agent is archived.

**Offline and reconnection.** See the table. The bar is drawn from the list (name, count, parent, archive permission) and from the chat's link (busy, figures), which can disagree for up to 5 seconds, and for longer while the chat is *from before* or *cut off*.

**Other devices and members.** See the table.

**Notifications and unread.** "Mark as unread" is the only way in the page to make an agent unread; it does not make it *need you* again and tells nobody. The back arrow's count is the chat's only view of what else wants attention, alongside "Next *name* ›" in the next steps on narrow.

**Slack, the command line and Pi.** The CLI has `stop [--tree]` and Slack has `!stop [--tree]` ([turn model](../foundations/turn-model.md#stop)). Which of rename, pin, mark as unread and compact each interface has is in [interfaces/cli.md](../interfaces/cli.md), [interfaces/slack.md](../interfaces/slack.md) and [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** What only the sheet has: the project and repository; whose agent it is and the words about "their sign-ins and at their cost"; the model and thinking choosers and the figures as a card (wide has them under the message box, in other forms); "Changes" as a door that is always there; red on Stop and a rule above Archive. What only the wide page has: "Tokens and cost" as a menu item at all times; the Desktop button in the bar. What neither has on wide: any statement of the repository, or of whose agent this is beyond the message box's placeholder ("Message Grace Hopper’s agent") and the read-only line.

**Keyboard and assistive technology.** The chat's region is named with the agent's name. The back arrow, the stat, Desktop, Archive and More have names; the armed Archive is renamed "Press again to archive" but keeps the tooltip "Archive". The sheet is a dialog titled with the agent's name. The wide menu is a popover of buttons with no menu role. Every item is also a palette command with the same label, plus "New agent in *project*", "Show changed files" and "Show its desktop".

Source: `src/sharing.ts` (`mayCall`), `web/chat.tsx`, `web/palette.tsx` (`KEYS`), `web/shortcuts.ts` (`mayAct`), `web/offered.ts`, `web/page.css` (`.bar`, `.title`, `.under`, `.menu`, `.sheet`, `.act`, `.archive`).

## Edge cases

- **The line under the name has a 16 px tall press target.** The style sheet extends it upward over the name, but the same element clips its overflow, so the extension has no effect: pressing the name does nothing (checked with the element under the point at 390×844).
- **The line under the name changes meaning as the chat loads:** status line, then figures. On a slow connection the owner reads "Asks whether to merge pull request 12" where a second later there are token counts.
- **After a compaction** the line reads "– · $12.23 · Opus 5.5 med" until the next answer.
- **Renaming to exactly the automatic name** (the task's first 60 characters) before the first run has been judged leaves the agent open to the judge's title.
- **A second "Rename" in the list?** No: the list has no rename; the dialog is reachable only from the chat, the palette and "/".
- **The Rename dialog is opened again on every redraw of the chat** (the page calls "show" each time it draws). Current browsers ignore that; one that does not would throw. Read only.
- **"Mark as unread" on a working agent** changes nothing visible: a busy agent has no unread state, and the end of the run sets it anyway. The page still leaves for the list.
- **"Mark as unread" on a wide page** leaves the owner on the new-agent screen, not on another agent.
- **The count on the back arrow has no ceiling** and no separate sign for "needs you" against "unread".
- **An agent waiting for an approval, opened from the tab's memory,** offers "Compact the conversation" for a moment, because busy is then taken from the list as "running" only.
- **Stop for a large family** stops agents one after another, each shutting its sandbox down; the page gives up after 30 seconds with the browser's own timeout words.
- **Two archive controls of different weight on one screen:** the bar's two-press button and the sheet's one-press item; with a landed branch, a third in the next steps.

## Open questions and verification

Seen in the preview at 1440×900: the bar's contents for an own agent at rest, a working parent, a working child (parent link), an agent waiting for approval, a failed one, an archived one, both kinds of shared agent, and an unknown id; the menu and its position with and without Changes beside the chat; the Rename dialog.

Seen in the preview at 390×844: the bar with the count ("6", "7"), the cut line under the name, the sheet item by item, the scrim and Escape closing it, Pin giving no visible change and the item becoming "Unpin", "Mark as unread" going to the list and Back undoing it, the Rename dialog ignoring a press outside and closing silently on an empty name, the Archive button arming ("Press again to archive"), disarming after 3 s, and archiving on the second press (`pictures/header/phone-archive-armed-squeezes-title.png`), a child's three-line title (`pictures/header/phone-child-title-three-lines.png`).

Seen in the offline Worker (one agent, one person, so no Share item): the sheet while working with "Stop it and its agents" in red (`pictures/header/phone-sheet-while-working-stop-in-red.png`) and the item turning into "Compact the conversation" when the run ended with the sheet open; Compact refused with its notice out of view; Rename changing the bar, the tab title and the row about a second after Enter; "Mark as unread" on 1440×900 landing on `/`.

Read only, not seen: a successful compaction and what shows while it runs; "Stop it and its agents" from the page and its effect on chips; Restore; a failed Archive; the 30 s timeout; the status-line fallback under the name; a member's sheet.

Looks wrong:

- Failures of every bar and menu action are reported at the end of the conversation, where they are usually out of view.
- A press while another action of the chat is in flight is dropped without a word.
- An open sheet swaps "Stop it and its agents" and "Compact the conversation" in place.
- "Stop it and its agents" removes schedules and watches for good at one press with no confirmation, while the bar's Archive, which can be undone, needs two.
- Archive takes two presses in the bar and one everywhere else.
- "Mark as unread" is undone by Back.
- Compact gives no sign of having started, and reports success before it has succeeded.
- On a phone the line under the name loses the model as soon as the agent has changes, and its press target is 16 px tall.
- The Rename dialog has no title, no Cancel and no way out by touch.
- Pin gives no feedback in the chat; the bar never shows pinned, shared, archived or whose.
- On a wide page the repository and "works with their sign-ins and at their cost" are nowhere.
- The wide menu opens far from its button when something is beside the chat, and does not mark Stop as dangerous.
- An unknown agent gets the owner's whole menu.

Looked at `main` (as of `94a8def`): the bar, the menu, the sheet, Rename and `web/archive-button.tsx` are unchanged since `503c472`. One change touches this area: the line under the name gains a fourth part for a model speed other than standard ("… · Opus 5.5 med · fast", `figureLine` in `web/figure-text.ts`), which makes the line longer and so cut sooner. `main` also adds a "waiting" line in the chat and moves some watch and schedule chips into it; that is outside this document.

Verified against tmustier/cloud-agents commit `503c472`
