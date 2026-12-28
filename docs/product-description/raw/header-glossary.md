# Glossary additions: header cluster

Terms used in [chat/changes.md](../chat/changes.md), [chat/header-and-menu.md](../chat/header-and-menu.md) and [raw/header.md](header.md) that the glossary does not have. Written in the glossary's style, for merging.

**The title bar.** The strip across the top of the chat: on a narrow page a back arrow, then the *title* (the parent's name as a link if there is one, the agent's name, and on a narrow page the *line under the name*), the *Changes stat*, on a wide page the Desktop button, the Archive button, and "More". The code calls it `bar`; Changes, Desktop, a portal, Usage, Settings and the list each have a bar of their own with other contents, and these documents say "the title bar" only for the chat's.

**The line under the name.** On a narrow page only, one grey line under the agent's name that is also a button to the bottom sheet. Once loaded it holds the figures, "477.3K/1M · $12.23 · Opus 5.5 med": context used over the model's window, cost so far, model and thinking level. Before that it holds the row's status line, or the repository. It is cut with "…" when the bar is crowded. The product has no word for it (`under`, `facts`, `figureLine`); its accessible name begins "About this agent:".

**With news.** The page's words, on the back arrow only, for "*needs you* or *unread*": "All agents, 6 with news". Counted per agent other than the open one, archived ones left out, children included. The same set, in the same order (needs you first, then most recently active), feeds "Next *name* ›" in the next steps. It is not the list's filter count, which is per family.

**The menu.** On a wide page, what "More" (⋯) opens: a small popover list of the agent's actions. On a narrow page the same button opens the *bottom sheet* instead. "The menu's items" means the list of actions wherever it is drawn; the palette and "/" in the message box offer the same items under the same words.

**Changes.** The screen at `/a/<id>/changes` and what it shows: the files in the agent's sandbox that differ from where the agent's own work began, by repository, each with a diff. Also the name of the door to it in the bottom sheet, and "Show changed files" in the palette. Not a history: one reading, replaced each time.

**The Changes stat.** The pill in the title bar that opens Changes: lines added and removed ("+25 −15"), or a count of files ("3 files") when no lines are counted. Absent when the reading lists no file. The code says `stat`; its accessible name is "Changes: 3 files".

**Reading (of Changes).** One answer to "what did this agent change", taken at a moment. *Live*: taken from the running sandbox when asked. *Saved*: the last live reading, shown because the sandbox is not running, with "as of *time* ago". *None*: the sandbox is not running and no reading was ever kept ("Nothing recorded yet. Changes are recorded after its next run."). *Runner*: the agent works on a paired machine and has no reading ("This agent works on one of your own machines, so its files are there."). The page takes a reading when a chat opens and when a run starts or ends.

**Workspace (in Changes).** The heading Changes gives a repository that is the agent's working folder itself (`/workspace`); a repository in a subfolder is headed by the folder's name, and files in no repository by "Files outside a repository". Not the *workspace* of members; the product uses the one word for both.

**Line comment.** A comment the owner writes on one line of a diff. It exists in two forms at once: a *chip* in the message box labelled "*file*:*line* *text*", which is part of the draft and is sent as "On \`path\` line *N*:", the line quoted, and the comment; and a note under the line, "Added to your message: *text*", which is only in the Changes screen's memory.

**Stale (comment).** A line comment whose line can no longer be found for certain after Changes was read again: the same text no longer appears exactly once with an unchanged neighbour. The field moves to the top of the file with "The file changed. Your comment is about: …", and the comment is sent as "line *N*, which has changed since".

**Armed.** A control that has been pressed once and will act on the next press, for a short time: the title bar's Archive button (3 seconds, named "Press again to archive") and "Ship" in the next steps ("Press again to ship", 5 seconds). Pressing anywhere else disarms the Archive button.

**Compact** (addition to *Conversation*). "Compact the conversation" in the menu asks the model to summarize the older part of the conversation so that later requests carry the summary instead. Offered only when no run is in progress. Refused with "This conversation is still too short to compact." when there is no older part. The agent also compacts by itself during a run, when it shows "Making room in its memory…".
