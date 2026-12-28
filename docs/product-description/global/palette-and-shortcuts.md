# The palette and shortcuts

## Summary

The *palette* is one dialog that finds three kinds of thing from one field: agents (by name, task, status line, project and repository), actions (the commands of the screen that is showing, plus five that are always there), and what was said in any conversation (the newest message of each agent that has every word, with an excerpt). It opens with ⌘K on a Mac and Ctrl+K elsewhere, with the "Search" field in the list on a wide page, and with the magnifier in the list's bar on a narrow page. Choosing an agent opens its chat; choosing something said opens the chat at that message; choosing an action runs it.

Five keyboard shortcuts act without the palette: new agent, new agent in this project, previous agent, next agent, archive. Whether a press is allowed depends on what has the keyboard, in six *focus classes*. Separately, typing `/` at the start of the message box lists a shorter set of the same commands.

There are three surfaces for commands and they hold three different sets: the ⋯ menu (or bottom sheet), the `/` list, and the palette. Two of the palette's commands and their two shortcuts ("Next agent in the list", "Previous agent in the list") do nothing at this commit.

Source: `web/palette.tsx`, `web/offered.ts`, `web/shortcuts.ts`, `web/suggestions.tsx`, `web/chat.tsx` (`useOffered`, `commands`), `src/said.ts`.

## The simple case

On a wide page the owner presses Ctrl+K. A dialog headed by a field appears near the top, over a dimmed page; the field has the placeholder "Search agents, actions and what was said" and a "Close search" ✕ at its right. Under it are two sections. "Recent agents" has five rows, each a name and a time ("Offline mode · 1m"), the first one highlighted. "Actions" has "New agent" with the keys "Alt ⏎" at its right, "Next agent in the list" with "Ctrl Alt ↓", "Previous agent in the list" with "Ctrl Alt ↑", "Usage of all agents", and "Settings: sign-ins, keys, connections and secrets".

The owner types "pull". The sections become "Agents" (four agents whose name, task, status line, project or repository contains "pull", newest change first, the first highlighted), and, about a fifth of a second later, "Said in" (one row per agent that said or was told something containing a word starting with "pull": the agent's name, the time of that message, and under it up to two lines of the text around the match with the matched words in bold). No action matches, so "Actions" is gone.

The owner presses ↓ four times and Enter on the first "Said in" row. The dialog closes, the chat of that agent opens with the address ending `#m6-0`, scrolled so that the message is in the middle of the screen with an outline around it. Focus is on nothing in particular (the page), so shortcuts act.

Seen in the preview at 1440×900 ([picture](../pictures/global/wide-palette-agents-and-said-in-preview.png)); the real excerpt (16 words around the match, "…" at the cut ends) and the outline seen in the offline Worker ([picture](../pictures/global/wide-search-result-opened-at-message-offline.png)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> open_empty : ⌘K / Ctrl+K (focus is not the desktop or a dialog), the "Search" field, the magnifier
    open_empty --> open_typed : a character is typed
    open_typed --> open_empty : the field is emptied
    open_typed --> searching : typing rests 150 ms (the Worker is asked what was said)
    searching --> open_typed : the answer arrives (or fails, a red line under the results)
    searching --> searching : more typing (the earlier answer is dropped; the last "Said in" rows stay meanwhile)
    open_empty --> closed : Escape, ✕, a press outside, ⌘K again
    open_typed --> closed : the same
    searching --> closed : the same
    open_empty --> closed : Enter or a press on a result (go to the agent, or run the action)
    open_typed --> closed : the same
    closed --> closed : the typed text is forgotten once the dialog has finished closing
```

A shortcut press, separately:

```mermaid
stateDiagram-v2
    [*] --> pressed
    pressed --> ignored : text is being composed (IME), or focus is in an agent's desktop (the key goes to the agent's machine)
    pressed --> palette_toggled : the keys are ⌘K / Ctrl+K and focus is page, field, message or empty message
    pressed --> swallowed : ⌘K / Ctrl+K while another dialog or popover is open (nothing happens, the browser gets nothing)
    pressed --> not_ours : the keys match no command that is offered right now (the browser or the field gets the key)
    pressed --> ran : the keys match an offered command and focus is page or empty message
    pressed --> swallowed : the keys match an offered command but focus is message, field or dialog
    pressed --> swallowed : a held key repeats (except previous / next, which repeat)
```

### Starting

Three ways open the palette:

| Way | Where | Notes |
| --- | --- | --- |
| ⌘K (Mac, iPhone, iPad by `navigator.platform`) / Ctrl+K (everything else) | anywhere in the page, at any width | Not while focus is inside an agent's desktop screen. Not while any dialog or popover with the dialog role is open, including the bell's popover: the press is swallowed and nothing happens (seen). Works while writing in the message box or any other field. The same keys close it. |
| The "Search" field | wide only; in the list, under the approval cards and above the filters | It is a button drawn as a field, with the keys ("Ctrl K" / "⌘ K") at its right. It is inside the list's scrolling area, so it scrolls away with the rows. |
| The magnifier ("Search") | narrow only; first icon in the list's bar, before the bell | Exists only on the list. Inside a chat, Changes, Usage or Settings on a narrow page there is no way to open the palette without a hardware keyboard. |

When it opens, the field has focus and is empty; whatever was typed last time is gone. On a narrow page the placeholder is just "Search" and the dialog sits 8 px under the top of the screen, as high as the screen allows.

**Before typing** it lists:

- "Recent agents": the five agents that changed most recently (the list's `updatedAt`), leaving out archived ones and the one that is open. Children and agents shared by other members are included, with nothing to tell them apart. Each row shows only the name and the time since that change. No mark, status line, project or owner.
- "Actions": first the commands of the screen showing (only the chat offers any), then the five that are always there. On a narrow page "Next agent in the list" and "Previous agent in the list" are left out.

The first row is always highlighted, so Enter straight after opening goes to the most recently changed other agent.

**While typing**, three things are searched with different rules:

| Section | What is searched | Rule | Limit | Order |
| --- | --- | --- | --- | --- |
| "Agents" | every agent the list knows, including archived ones ("Archived · 2d" before the time), children, and agents shared by others: name, task, status line, project name, repository | every word typed must appear somewhere as a substring, any case ("erry" finds "ferry") | none (12 rows seen) | most recently changed first |
| "Actions" | the screen's commands, the five constant ones, and "New agent in *project*" for each project in which the owner has an unarchived agent of their own, by most recently written to | every word must be a substring of the label or the command's internal name (so "all-usage" and "new-in" match) | none | as listed |
| "Said in" | what people and agents wrote in every conversation of the owner's agents: the owner's messages, other members' messages, other agents' messages to it, and the agent's answers. Not tool calls, tool results, thinking, children's reports, schedule or watch news | every word must be a whole word or the start of one ("ferr hebr" finds "ferry … Hebrides"; "erry" finds nothing); any case | 30 agents; one row per agent, its newest matching message | newest message first |

The "Agents" and "Actions" sections answer at each keystroke from what the page already has. "Said in" asks the Worker 150 ms after typing rests; meanwhile the previous query's "Said in" rows stay on screen under the new "Agents" rows. An agent that matches both ways is listed twice, once in each section, with two different times (when it last changed; when the message was written).

An "Agents" row does not show why it matched. "Footer links" appears for "pull" because its status line says "pull request"; the row shows the name and "2d".

A "Said in" row's excerpt is the 16 words around the match, with "…" where it was cut, the matched words in semibold, Markdown's `**` and backticks removed, at most two lines.

If nothing matches and the search is still out: "Searching…". If nothing matches at all: "Nothing found.". If the Worker could not be asked, the reason shows in place of "Said in" ("Can't reach the server.") while agents and actions still work. A screen reader hears "Searching" and then "*N* results".

> Technical note: what was said is indexed per owner when a run ends, not as it is written (`#indexSaid` returns early while the agent is active). The message that started a run that is still going, and everything said in it, cannot be found until the run ends.

### Ending at once

Escape, the ✕, a press on the dimmed page, or ⌘K / Ctrl+K again closes the palette and changes nothing. Focus returns to where it was: seen returning to the message box with the half-written text intact, and to the bell after the bell's popover had been used. The typed query is thrown away.

Enter with nothing listed does nothing.

### Becoming a run

The palette itself never sends a message. What a choice does:

- **An agent** (either section): the dialog closes and the page goes to `/a/<id>`, or `/a/<id>#m<entry>` or `#m<entry>-<part>` for something said. This always adds a history entry, on wide too (a row in the list replaces the entry on wide; the palette does not). With ⌘, Ctrl, Alt or Shift held, a click follows the link as the browser would (new tab or window) and the palette stays open. ⌘+Enter or Ctrl+Enter opens the highlighted result in a new tab and leaves the palette open.
- **An action**: the dialog closes and the command runs at once, exactly as from the ⋯ menu. None asks for confirmation here. "Archive" archives the family immediately and returns to the list; "Stop it and its agents" stops immediately; "Compact the conversation" starts compacting; "Mark as unread" marks and leaves for the list.

The commands, and which screen offers which:

| Command (label in the palette) | `/` name | Offered when | Keys (Mac / others) | In the ⋯ menu | In the `/` list |
| --- | --- | --- | --- | --- | --- |
| New agent | — | always | ⌥ ⏎ / Alt ⏎ | no (the + buttons) | no |
| Next agent in the list | — | always; not listed in the palette on narrow | ⌃ ⌥ ↓ / Ctrl Alt ↓ | no | no |
| Previous agent in the list | — | always; not listed on narrow | ⌃ ⌥ ↑ / Ctrl Alt ↑ | no | no |
| Usage of all agents | — | always | — | no (the bar's icon) | no |
| Settings: sign-ins, keys, connections and secrets | — | always | — | no (the bar's icon) | no |
| New agent in *project* | — | a chat of the owner's own agent that is in a project (this project); after typing, every project with an own unarchived agent | ⌥ ⇧ ⏎ / Alt Shift ⏎ (this project only) | no | no |
| Rename | `/rename` | own agent's chat | — | yes | yes |
| "Share with the workspace" or the current sharing | `/share` | own agent's chat, if the workspace has other members or the agent is already shared | — | yes | yes |
| "Put in a project" / "Move to another project" | `/move` | own agent's chat | — | yes | yes |
| "Pin" / "Unpin" | `/pin` / `/unpin` | own agent's chat | — | yes | yes |
| Mark as unread | `/unread` | own agent's chat | — | yes | yes |
| Tokens and cost | `/usage` | any chat, also a shared agent's (its only command) | — | yes | yes |
| Stop it and its agents | `/stop` | own agent's chat, only while busy | — | yes | yes |
| Compact the conversation | `/compact` | own agent's chat, only at rest | — | yes | yes |
| Restore | `/restore` | own agent's chat, only if archived | — | yes | yes |
| Archive | `/archive` | own agent's chat, not archived, no member of the family busy | ⇧ ⌘ E / Ctrl Shift E | yes (and the bar's two-press button) | yes |
| Show changed files | — | any chat | — | no (the "+25 −15" button; the sheet) | no |
| Show its desktop | — | own agent's chat, not archived, not on a runner | — | no (the bar's icon; the sheet) | no |

The chat's commands stay offered on Changes, Desktop and a portal of that agent, because those are part of the chat screen. The new-agent screen, the list alone, Usage and Settings offer nothing of their own.

The keys shown next to an action are hidden on devices that cannot hover (`@media (hover: none)`), not by width: a narrow desktop window still shows them.

### While the agent works

The palette and the shortcuts do not care whether an agent works, with two exceptions that come from what the chat offers: "Archive" (and ⇧⌘E / Ctrl+Shift+E) is not offered while any member of the open agent's family is busy, and "Stop it and its agents" replaces "Compact the conversation". A shortcut whose command is not offered is not intercepted at all: the key goes to the browser or the field.

The list is read every 5 seconds while the palette is open; results are recomputed, and the highlight stayed where it was (seen over 7 seconds).

### When it ends

There is nothing to end. A search that is out when the palette closes is ignored when it returns.

### The five shortcuts

| Shortcut | Mac | Windows, Linux | Does | Allowed when focus is | Repeats when held | A phone has instead |
| --- | --- | --- | --- | --- | --- | --- |
| Open or close the palette | ⌘ K | Ctrl K | toggles | page, empty message, message, field (not dialog, not desktop) | no | the magnifier in the list's bar (list only) |
| New agent | ⌥ ⏎ | Alt ⏎ | goes to `/new` | page, empty message | no | the round "+" at the bottom right of the list |
| New agent here | ⌥ ⇧ ⏎ | Alt Shift ⏎ | goes to `/new?project=<this agent's project>`; only in a chat of an own agent that is in a project | page, empty message | no | the "+" in a project's heading ("New agent in *project*"); dragging "+" onto a project |
| Previous agent | ⌃ ⌥ ↑ | Ctrl Alt ↑ | meant to open the row above the open one in the list as it shows now (the last row if none is open). **Does nothing** | page, empty message | yes | the back button; "Next *name* ›" among the next steps goes forward only |
| Next agent | ⌃ ⌥ ↓ | Ctrl Alt ↓ | meant to open the row below (the first if none is open). **Does nothing** | page, empty message | yes | "Next *name* ›" among the next steps (the next agent with news, not the next row) |
| Archive | ⇧ ⌘ E | Ctrl Shift E | archives the open agent's family at once and goes to the list; only where "Archive" is offered | page, empty message | no | the bar's archive icon (two presses within 3 s); swiping the row left |

The six focus classes, decided at each key press from what has the keyboard:

| Class | Means | ⌘K | The five commands |
| --- | --- | --- | --- |
| desktop | focus is inside an agent's desktop screen | not intercepted (goes to the agent's machine) | not intercepted |
| dialog | any `dialog` or element with the dialog role is open anywhere: the palette itself, Rename, Share, Move, "Tokens and cost", the bottom sheet, the bell's popover | closes the palette if it is the palette; otherwise swallowed | swallowed |
| message | focus is in a message box that has something other than white space in it | opens | swallowed (not even a new line is typed) |
| empty message | focus is in a message box with nothing in it | opens | run |
| field | focus is in any other input, text area, select or editable element (Settings' fields, a line comment) | opens | swallowed |
| page | anything else | opens | run |

"Swallowed" means the page takes the key, does nothing and shows nothing.

> Technical note: `step()` in `web/palette.tsx` finds rows with the selector `.list li > a`. Since rows became swipeable (commit `1389296`), a row's link is inside a `div.row` (`li > div.row > a`), so the selector matches nothing and `row?.click()` is a no-op. Seen: Ctrl+Alt+↓ and the palette's "Next agent in the list" leave the page where it was ([picture](../pictures/global/wide-next-agent-does-nothing.png)). `main` at the time of writing still has the same selector.

Nothing in the page lists the shortcuts. The only place a shortcut is shown is beside its action in the palette, and only while that action is offered: "Ctrl Shift E" can be learnt only by opening the palette in a chat of an agent that can be archived.

### `/` commands in the message box

Typing `/` as the first character of the chat's message box opens a list above the box, labelled "Commands": one row per command, "/rename Rename", "/share Share with the workspace", "/move Move to another project", "/pin Pin", "/unread Mark as unread", "/usage Tokens and cost", "/compact Compact the conversation", "/archive Archive" (seen, at rest, own agent). They are exactly the ⋯ menu's items; "Show changed files", "Show its desktop", "New agent…", Usage and Settings are not there. Typing narrows by the start of the name ("/us" leaves "/usage"). Enter or a press picks the highlighted one: the `/…` text is removed from the box and the command runs. The new-agent screen's box has no commands.

Escape closes the list and leaves the typed text in the box. From then on, and whenever the text matches no command, the text is ordinary: Enter **sends it to the agent as a message**. Seen: "/us" after Escape, and "/stop" typed at an agent at rest (where "stop" is not offered), were both sent, started a run and were answered ([picture](../pictures/global/wide-slash-escape-then-enter-sends-it.png)).

### Escape everywhere

Escape is never "stop the agent" and never "go back". What it does depends only on what is open:

| Where | Escape |
| --- | --- |
| The palette | closes it; the query is forgotten |
| The `/` or `@` list above the message box | closes the list; the typed text stays |
| A dialog (Rename, Share, Move, "Tokens and cost"), the bottom sheet, the ⋯ menu, the bell's popover, a picker | closes it (the components' own behaviour) |
| A line comment being written in Changes | cancels the comment |
| Dragging "+" onto a project | cancels the drag |
| The message box, the chat, the list | nothing |
| An agent's desktop | goes to the agent's machine |

Source: `web/palette.tsx` (`toRun`, `onKey`, `KEYS`, `ALWAYS`, `newInEach`, `Results`, `useSaid`, `step`), `web/shortcuts.ts` (`focusOf`, `mayAct`, `maySearch`, `isPressed`, `keyNames`), `test/shortcuts.test.ts`, `web/offered.ts`, `web/chat.tsx` (`ownItems`, `useOffered`), `web/suggestions.tsx`, `web/agent-list.tsx` (the bar, `SearchTrigger`, `Rows`), `clients/pi-roam/agent-groups.ts` (`matching`), `src/said.ts` (`saidIn`, `matchOf`, `SaidIndex.search`), `test/said.test.ts`, `src/agent.ts` (`#indexSaid`), `web/diff.tsx`, `web/drag-new.ts`, `web/page.css` (`.only-keys`, `.palette`), the `SearchDialog` of `@earendil-works/elanor-react`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: opened by the magnifier in the list's bar only; placeholder "Search"; the dialog is nearly full width, 8 px from the top; "Next…" and "Previous agent in the list" are not listed; key hints hidden only if the device cannot hover. The label "Settings: sign-ins, keys, connections and secrets" runs off the right edge at 390 px ([picture](../pictures/global/narrow-palette-settings-label-cut.png)). Wide: the "Search" field in the list and ⌘K; the dialog is a column near the top. The shortcuts work at any width if there is a keyboard. | The palette stays open across a change of width; the list of actions gains or loses next and previous. |
| The agent's state | Results never show state: no mark, no "working", no "needs you". The only state word is "Archived · " before the time. Offered commands follow the open agent: busy hides "Archive" and "Compact…" and shows "Stop it and its agents"; archived adds "Restore". | The offered commands change under the open palette when the agent's state changes; a shortcut pressed a moment after the agent became busy is no longer intercepted. |
| Whose agent | Agents shared by others appear in "Recent agents" and "Agents" with no owner's name. Their conversations are not in "Said in" (the index is the agent owner's). In a shared agent's chat the only offered commands are "Tokens and cost" and "Show changed files"; no archive shortcut, no "new agent here". | No effect. |
| Kind of agent | Children are listed flat, by name, with no parent. An agent on a runner has no "Show its desktop". An agent in no project has no "new agent here" (the shortcut is not intercepted). | No effect. |
| Keys held | Enter opens the highlighted result; ↑ ↓ move the highlight; ⌘/Ctrl+Enter opens it in a new tab and keeps the palette; Alt+Enter is swallowed by the "New agent" shortcut (refused because a dialog is open), so the search dialog's own "Alt+Enter opens in a new tab" never happens; a modified click follows the link; Escape closes. | — |

## Cancel and interrupt

"Before" is: the palette is open, or a shortcut or `/` command is being pressed. "While the agent works" is: the open agent is busy.

| Event | Before it becomes a run (palette open, key pressed) | While the agent works |
| --- | --- | --- |
| Stop | No effect on the palette. "Stop it and its agents" can be chosen from the palette or as `/stop` while the agent is busy; it stops at once, with no confirmation. There is no shortcut for the Stop button. | The same. After the stop, "Stop it and its agents" leaves the offered commands and "Archive" and its shortcut come back. |
| Sending another message meanwhile | The palette is modal: the message box cannot be reached while it is open. A draft in the box is untouched by opening and closing it. | `/` commands work in the box while the agent works (the box steers); an unmatched `/text` is steered to the agent as a message. |
| Going elsewhere in the page | Choosing a result is how one goes elsewhere. Browser Back with the palette open was not tested. A notification pressed while the palette is open changes the screen underneath and leaves the palette open (seen, by simulating the service worker's message). | No effect. |
| The agent finishes, asks or fails meanwhile | The rows' times and the offered commands update at the next list read; nothing in the palette says an agent now needs you. | The same. |
| An approval or another agent's question arrives | Not shown in the palette. The approval card appears above the list behind the dimming. | No effect. |
| The agent is woken by something else | "Archive" disappears from the palette's actions, and ⇧⌘E / Ctrl+Shift+E stops being intercepted (the browser gets it), from the moment the page knows the agent is busy. A press in the gap is refused by the Worker ("still running: *names*") and shows as the chat's own notice. | No effect. |
| Reload | The palette closes; it is not in the address. The query is lost. | No effect. |
| The page is hidden or closed and shown again | The palette stays open with its query; the list is read at once on return. | No effect. |
| The network is lost | "Agents" and "Actions" keep working from the list the page has. "Said in" shows the reason instead ("Can't reach the server.") and is not retried until the query changes. Choosing an agent navigates; its chat then shows what the tab remembers, or "Loading…". | No effect. |
| The sign-in runs out | "Said in" shows the sign-in notice. The page's self-reload does not happen while the cursor is in a field, and the palette's field is one, so it waits until the palette is closed (inference from `useSignInAgain`; not seen). | No effect. |
| Second device or tab, or another member | Each tab has its own palette. An agent archived or renamed elsewhere changes in the results at the next list read. | No effect. |
| The target changes underneath | A result for an agent that was archived meanwhile still opens it (archived agents open). A "Said in" result whose agent is not in the page's list is dropped. A link to a message of a conversation that was since compacted still works (entries never change). | No effect. |
| The window changes | The dialog follows the visual viewport on a phone when the on-screen keyboard opens (its height is `--page-height` minus 16 px). Narrow to wide adds next and previous to the actions. | No effect. |

After a failed action chosen from the palette (for example "Archive" refused), the palette is already closed; the reason shows as the chat's notice above the message box.

## Interactions with other systems

**Access and sharing.** The search of what was said covers the conversations of agents the reader owns. A member does not find what was said in an agent shared with them, although the agent itself is found by name. In a shared agent's chat almost nothing is offered.

**What is kept, and where.** Nothing. The query, the results and the highlight live in the page's memory and are gone when the palette closes. There is no history of searches and no "recently opened". The index of what was said is on the Worker, per owner.

**Parents and children.** Children are first-class results: listed by their own name with nothing that names the parent. "Said in" does not index a child's report inside the parent's conversation ("a child's report is in the child's own conversation"), so the text is found in the child.

**Archived agents.** Left out of "Recent agents"; included in "Agents" and "Said in" with "Archived · ". Opening one does not restore it.

**Offline and reconnection.** See the table. No retry of a failed search.

**Other devices and members.** No effect beyond the list.

**Notifications and unread.** The palette shows no unread or needs-you state and offers no way to reach "what needs me". Opening a result at a message marks the agent as read if the end of the conversation is on screen once the jump has arrived (seen: "Unread 4" became "Unread 3").

**Slack, the command line and Pi.** The CLI has no search of what was said by words; it has `cloud-agents sql` over all transcripts. Slack has none. Pi's own search is in [interfaces/pi-plugin.md](../interfaces/pi-plugin.md). The shortcut set is, by the code's comment, "The shortcuts of Amp's web app".

**Phone and desktop.** A phone can open the palette only from the list and has no shortcuts; each shortcut's substitute is in the table above. Commands that exist only in the palette on wide ("Show changed files", "Show its desktop") are in the bottom sheet on narrow.

**Keyboard and assistive technology.** The field is a combobox that controls a listbox named "Results" with groups "Recent agents" / "Agents", "Actions", "Said in"; the dialog is named "Search"; a hidden status says "*N* results". The key hints beside actions are read as part of the option ("New agent Alt ⏎"). The trigger's keys are hidden from assistive technology.

## Edge cases

- **Words that are not words.** A query with no letter or digit ("--", "?") finds nothing said and is not an error.
- **One hit per agent.** If an agent said "rollback" forty times, the palette offers only the newest; there is no way to see the others or to step through matches inside the chat, and the chat does not highlight the word, only the whole message.
- **The newest match can be the owner's own message**, including one that was a command to the stand-in model (seen offline: the hit for "ferry book" was the owner's `/alert_owner {…}` line).
- **Same name twice.** Two agents with the same name are indistinguishable in the results except by time.
- **"New agent in *project*"** comes from the agents, not from the projects: a project with no agent of the owner's in it is never offered. It appears only after typing.
- **Typing a project's or repository's name** lists every agent in it (12 rows for "weather" in the preview) with no grouping.
- **Enter is always armed.** With a query, Enter opens the first agent whose name, task or line contains the words, which is the most recently changed one, not the best match.
- **A shortcut for a command not offered goes to the browser.** Ctrl+Shift+E while the agent is busy, or on the list, is the browser's (Firefox: the network tools; inference, not tested).
- **Ctrl+Alt+↑ / ↓** are taken by some desktops for switching workspaces or rotating the screen (inference, not tested); the page never sees them there.
- **Archive by shortcut from the message box.** With the cursor in an empty message box, Ctrl+Shift+E archived an agent that was asking a question, at once (seen). One character in the box makes the same press do nothing.

## Open questions and verification

Seen in the preview at 1440×900: opening by Ctrl+K and closing by Ctrl+K and Escape; the empty state (five recent, five actions); "pull" (four agents, "Said in" rows); Enter on a "Said in" row opening `/a/devloop#m6-0` with the outline; the chat's offered commands in the palette (16 actions) with "Archive Ctrl Shift E" and "New agent in weather-app Alt Shift ⏎"; Alt+Shift+Enter going to `/new?project=p-app`; Alt+Enter and Ctrl+Shift+E swallowed with text in the box; Ctrl+K opening from a box with text and focus returning to it; the `/` list, `/us` + Enter opening "Tokens and cost"; Escape then Enter sending "/us"; "/stop" sent as a message; Ctrl+Shift+E from an empty box archiving at once; Ctrl+K swallowed while the bell's popover was open; next and previous doing nothing by keys and from the palette. At 390×844: the magnifier, the placeholder "Search", three actions without next and previous, the cut "Settings…" label, no search button inside a chat. In the preview the excerpt is the whole message (the preview's own stand-in), so the two-line cut hides the match there.

Seen in the offline Worker at 1440×900: the real `/search` answers ("ferry", "ferr hebr", "FERRY timetables", "erry" finding nothing, "a" matching "and"), the excerpt with "…", opening at `#m12` with the outline.

Read only: the focus class "desktop"; closing by a press outside the dialog; held-key repeat; the sign-in case; behaviour on a Mac (the ⌘ names come from `keyNames`); modified clicks.

Looks wrong (each is in [raw/global.md](../raw/global.md)):

- "Next agent in the list" and "Previous agent in the list", and their shortcuts, do nothing.
- A `/` text that matches no command is sent to the agent as a message and starts a run.
- "Archive" by shortcut, palette or `/archive` is immediate, while the button beside it takes two presses.
- Three command surfaces with three different sets; no list of shortcuts anywhere.
- Results show no state, owner, parent or reason for the match; an agent can be listed twice with two times.
- Two matching rules in one field (substring for agents, start of word for what was said).
- What was said in a run still going cannot be found.
- One match per agent, no stepping through matches, no highlight of the word in the chat.
- On a phone the palette is reachable only from the list.
- ⌘K is swallowed silently while any popover is open.
- "Recent agents" means recently changed, not recently opened, and includes children and other people's agents.
- The palette cannot answer "what needs me": it knows nothing of marks or filters.

`main` was looked at for `web/palette.tsx`, `web/shortcuts.ts`, `web/offered.ts`, `web/suggestions.tsx` and `src/said.ts`: unchanged from `503c472` when this was written.

Verified against tmustier/cloud-agents commit `503c472`
