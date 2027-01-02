# Search, actions and keys

## Summary

Search combines navigation, actions and things said in conversations. It is not a filter on the current project. The message box’s slash list offers a narrower set of commands. The Keys dialog lists single-key shortcuts.

## The simple case

Press Ctrl+K (⌘K on Mac), type “next agent” and choose “Next agent in the list” on a wide screen. The palette closes and the next rendered row opens. A collapsed child is not a stop along the way. On a phone, use Search at the foot of the list or in the menu to look up a name instead.

## The interaction, event by event

### Starting

With nothing typed, “Recent” shows up to five non-archived threads other than the current one, most recently updated first. It leaves out children, and can include shared agents not recently visited. “Actions” includes New thread, Keyboard shortcuts, Focus (`F`), Scheduled, Archive, Models, Cost and Settings, each with an icon and in lighter type, so that it is told apart from a thread. A screen without a pointer that hovers, such as a phone’s, doesn’t offer Keyboard shortcuts; `?` on a connected keyboard still opens them. Next and previous are omitted from the narrow palette. The current chat can add actions such as pinning or unpinning, changing the name, the sharing or the project, showing changed files and opening the desktop. An offered answer, approval or undo can be time-sensitive.

Typing adds each part of Settings (`Settings: Connections`, `Settings: Sandbox`, `Settings: Appearance`, and the rest) and projects with active owned agents (`New thread in …`). Each agent occurs once, in the first of these sections that has it. “Threads” has those whose name has every word, the owner’s own before children, newest first. “Actions” matches label, internal command name and a few other words for the same place, such as “usage” for Models. “Said in” has other threads in which it was said, with a highlighted excerpt that opens at that message, then those that only match by task, activity, project or repository. “Started by agents” has the same for children, each with the agent that started it. A shared agent cannot match on its owner’s private project label; the shared row has no project field.

Results render in batches of 20 as the list scrolls; pressing End or wrapping up from the first item mounts all remaining rows. On a phone Search covers the whole screen, with its field at the foot, right above the keyboard, and a round close button beside it. The results are above the field with the best match nearest it, growing upwards; the action “List results from the top” lists them downwards instead, a short list still resting on the field, and “List results from the bottom” turns that back. The device keeps the choice. A finger that swipes the results puts the keyboard away, and the field then stands at the foot of the screen.

### Ending at once

Escape closes Search. A command without an available target may be absent. In chat a slash at the start opens prefix matches for commands on that chat. Enter accepts a selected command. When keyboard submission would instead send a lone slash word such as `/desktop`, the box says “No command selected. Press Send to send this as text.” It retains the draft. A path with additional slashes or a message with more words is ordinary text. This guard is not on the initial task form.

### Becoming a run

Opening a result navigates; an action runs the same underlying operation as its control. A conversation hit points to a particular row. Picking a slash command removes the matched text, not necessarily the rest of the draft. Merely searching does not start a run.

### While the agent works

Opening Search puts the cursor in its field during the press, so a phone’s keyboard comes up by itself. What was said in the owner’s own threads is searched synchronously on the device in the same frame as each letter from a compact binary inverted index: the page loads stored binary segments off-thread right after first paint, syncs what is new (up to 100 million characters, agent default) and each time Search opens, and forgets all of it when the sign-in ends. After 150 ms without typing the Worker searches too, and adds below what only it has: children, older messages and corrected typos. Names and text match case- and accent-insensitively by word starts (handling Unicode letters and digits consistently) and by common English forms such as “swipe” and “swiping”, rather than arbitrary internal fragments. It returns the newest matching message per agent, for up to 30 threads and 30 children. Threads asked about it at the start, or with it in many of their messages, come first, and a message’s age counts against it. Threads with the words only in separate messages follow. If nothing has the words, a word that nobody said is replaced by the closest common one (within edit distance), and a line says “Nothing has “*query*”. These have “*corrected*”.” A lone letter only matches names. Tool calls, results, private thoughts and parent copies of child reports do not count. Active runs can have text on screen that is not yet in the index.

### When it ends

A result closes Search. “Searching…”, “Nothing found.” or a server problem can occupy the results area. The transcript is not a next/previous match viewer. Next and Previous follow the list’s current ordering and stop at its ends. With no selected rendered row, they start at the first and last respectively.

| Keys | What they do when offered |
| --- | --- |
| ? | Show Keyboard shortcuts: Navigate, Answer, Organise. |
| J / K, Ctrl+Alt+↓ / ↑ | Next / previous rendered agent; on Focus, the next / previous card. |
| N, Alt+Enter | New thread. With an available queue, Alt+Enter in a written message queues it instead. |
| Alt+Shift+Enter | Start in this owned chat’s project, including explicitly no project. |
| F | Open Focus. |
| C / R | Show or hide changed files / focus the message box, or on Focus open the card’s reply. |
| 1–9 / Enter | Pick an answer / send selected answers. Enter on a focused button belongs to it. |
| Y / D | Approve / refuse an offered decision. |
| E, Ctrl or ⌘+Shift+E | Archive. |
| P | Pin or unpin the open chat. |
| H / U / Z | Hide until later / mark unread / undo the latest available held action. |

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Searching: search or shortcut
    Searching --> Searching: type
    Searching --> Closed: dismiss
    Searching --> Chat: agent or excerpt
    Searching --> Action: choose
    Action --> Closed: finish
```

Source: `web/palette.tsx`, `web/command-icon.tsx`, `web/shortcuts.ts`, `web/keys.tsx`, `web/message-box.tsx`, `web/suggestions.tsx`, `web/chat.tsx`, `clients/pi-roam/shared/agent-groups.ts`, `src/said.ts`, `src/search-excerpt.ts`, `src/search-words.ts`, `web/said-here.ts`, `web/said-worker.ts`, `web/said-texts.ts`, `web/said-store.ts`, `src/agent.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Wide field, or narrow magnifier and menu | The same shortcut opens Search at either width. |
| The agent’s state | Working affects available commands | Stop and compact can trade places. |
| Whose agent | Shared agent | Fewer actions; an inaccessible hit is omitted. |
| Kind of agent | Projects, children and repositories can match | Project actions follow the list. |
| Keys held | Letters need page focus | Held-key actions can work in an empty box; dialogs and remote desktop take precedence. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Searching is not a run | Stop is an offered command when applicable. |
| Another message | A draft survives opening Search | New text can take time to index. |
| Go elsewhere | Escape closes without navigation | Choosing a hit changes the open conversation. |
| Agent finishes, asks or fails | Offers can change | A new answer need not appear in an existing query. |
| Another approval or question | A decision may be offered | Availability follows the active cards. |
| Another wake | Other work can change Recent | The running agent’s name can already match. |
| Reload | The query is not an address | A chosen message can be linked by its fragment. |
| Hide and return | The query lives in the page | On return local agent data can refresh. |
| Network loss | Cached names can still match | The server search can report failure. |
| Sign-in ends | Available data can disappear | Sign in before retrying. |
| Another device or member | Someone else can change names | Old excerpts can refer to earlier text. |
| Target changes | Archived matches are labelled | A stale command can be refused. |
| Window or touch changes | Width affects actions shown | Keyboard use is not limited to wide screens. |

## Interactions with other systems

**Access and sharing.** The known agent list gates which text hits can be displayed.

**What is kept, and where.** The current query is local. Indexed text is stored per owner. A result can point to a particular message.

**Parents and children.** A child can have its own match even when collapsed.

**Archived agents.** Excluded from empty-query Recent, included in all matches and labelled “Archived”. The archive has no search of its own: on a phone it has the Search button of Threads, and on a wide screen Search stands in the list beside it.

**Offline and reconnection.** Local actions and remote text results are separate. Late responses to old queries are ignored.

**Other devices and members.** Recent means updated, including activity from another device.

**Notifications and unread.** Choosing a hit is not a blanket read of every answer. A notification press closes Search.

**Slack, the command line and Pi.** These are page shortcuts, not CLI or Slack command syntax.

**Phone and desktop.** A wide list row can replace history; a normal palette link opens a new entry.

**Keyboard and assistive technology.** Escape leaves the message box unless first used to close suggestions. Search works while composing, not when a dialog or the agent desktop has the keyboard.

## Edge cases

A matching agent and a matching message are separate destinations even under the same name. Some popovers have a dialog role, so Ctrl+K can be unavailable until dismissed. The Keyboard shortcuts dialog (`?`) lists Navigate, Answer and Organise single-key shortcuts (`J`, `K`, `N`, `C`, `1`–`9`, `Enter`, `Y`, `D`, `R`, `E`, `P`, `H`, `U`, `Z`), and omits `F` (Focus), `?` itself, and modified shortcuts.
