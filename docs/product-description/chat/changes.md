# Changes, the diff and line comments

## Summary

Changes is the page's account of what an agent did to the files in its sandbox: every file that differs from where the agent's own work began, grouped by repository, each with a unified diff. It is reached from a small pill in the chat's title bar that shows the size of the change ("+25 −15"), from the bottom sheet on a narrow page, and from the palette. It opens beside the chat on a page of 1200 px or more and instead of the chat below that. The owner can press any line of a diff, write a comment, and have it added to the message box as a chip; the comment is sent to the agent as text when the message is sent. A member who can open the agent sees the same files and diffs.

Changes is a reading, not a live view. The page reads it when the chat is opened and each time a run starts or ends, and never otherwise. It comes from one of three places: the running sandbox (*live*), what was kept the last time the sandbox was read (*saved*, shown with "as of 4m ago"), or nowhere (*none*).

## The simple case

"Rain alerts" has finished a run. In its title bar, left of the Desktop button, is a pill reading "+25 −15" in green and red (its accessible name is "Changes: 3 files"). The owner presses it. On a 1440 px page the chat narrows to the left half and a "Changes" column opens on the right: a bar with a back arrow, "Changes", and at the far right "as of 4m ago"; then a grey heading "Workspace · rain-alerts"; then three files.

"src/alerts.ts  +2 −1" is open, showing five lines with line numbers, a red line marked "−" and two green lines marked "+". "src/alerts.test.ts  new  +23" and "src/old-alerts.ts  deleted  −14" are closed.

The owner presses the line "3 +   return rain.start - hour;". A box opens under it with a field "Comment on this line", a button "Add to message" (disabled until something is typed) and "Cancel". They type "Use a named constant from config" and press "Add to message". The box closes, a note "Added to your message: Use a named constant from config" stays under the line, and a chip "alerts.ts:3 Use a named constant from config" appears in the message box. They press Send. The conversation shows their message as:

> On \`src/alerts.ts\` line 3:
> ▏return rain.start - hour;
> Use a named constant from config

Seen in the preview at 1440×900; pictures `pictures/header/wide-comment-added-chip-and-note.png` and `pictures/header/wide-comment-sent-code-as-markdown-quote-note-stays.png`.

## The interaction, event by event

There are two interactions: reading the changes, and commenting on a line.

```mermaid
stateDiagram-v2
    [*] --> not_read : the chat opens (any address of this agent)
    not_read --> read : the Worker answers (live, saved, none or runner)
    not_read --> failed_empty : the read fails (notice, nothing else)
    read --> reading_again : a run starts or ends (nothing on screen says so)
    reading_again --> read : the Worker answers (files, counts and "as of" replaced)
    reading_again --> failed_stale : the read fails (notice above the old files)
    failed_empty --> reading_again : a run starts or ends
    failed_stale --> reading_again : a run starts or ends
    read --> [*] : another agent is opened or the page reloads
```

```mermaid
stateDiagram-v2
    [*] --> no_field
    no_field --> field_open : press a line (not a hunk heading, not the "No newline" note)
    field_open --> no_field : Cancel, Escape, or press the same line again (text discarded)
    field_open --> field_open : press another line (the field moves, the text is kept)
    field_open --> field_stale : the changes are read again and the line cannot be found for certain
    field_stale --> field_open : press a line
    field_stale --> noted : "Add to message" (sent as "…, which has changed since")
    field_open --> noted : "Add to message" or ⌘/Ctrl+Enter with text
    noted --> chip_in_box : at the same instant, if there is a message box
    chip_in_box --> sent : the owner sends the message
    chip_in_box --> removed : the owner deletes the chip
    noted --> [*] : the file is folded, Changes is closed, or the page reloads (the note goes; the chip stays)
```

### Starting

**The stat.** The pill in the title bar exists only when the last reading lists at least one changed file. It shows the lines added and removed across all listed files, "+25" in green and "−15" in red; if both are zero (only binary files, renames or mode changes) it shows "1 file" or "3 files" instead. Its accessible name is always "Changes: 3 files". With no reading yet, a failed first reading, nothing changed, nothing recorded, or an agent on a runner, there is no pill at all, and nothing in its place.

**Ways in.** (1) The stat, on any width. (2) On a narrow page, the "Changes" door in the bottom sheet, always present whatever the reading says. (3) The palette or "/" in the message box: "Show changed files", always present. (4) The address `/a/<id>/changes`. On a wide page an agent with no stat has no visible control that opens Changes.

**Where it opens.** 1200 px and wider: beside the chat, each taking half of what the list leaves. 860 to 1199 px: instead of the chat, with the list still on the left. Under 860 px: instead of the chat, sliding in from the right. Seen at 1440, 1000 and 390 px.

**What is on the screen.** A bar: a back arrow ("Back to the chat"), the heading "Changes", and for a *saved* reading only, "as of 4m ago" (the list's time format: "now", "5m", "3h", "2d"). The bar does not name the agent. Below, in order:

- A red notice if the last read failed.
- "Loading…" before the first answer.
- If no file is listed, one grey sentence (see [the three sources](#the-three-sources-and-their-empty-words)).
- One block per repository, headed by its folder relative to the agent's workspace: "Workspace" when the workspace itself is the repository, otherwise the folder such as "app", and "Files outside a repository" for loose files. A repository on a branch adds " · rain-alerts".
- Under each heading its files in path order. Each file is a line that folds: the path; a grey word "new", "deleted" or "renamed" (nothing for a modified file); "+2" in green and "−1" in red, each left out when zero. The line sticks to the top while its diff scrolls.
- Last, if the reading was cut: "*N* more changed files are not shown."

**A file's diff.** A file starts open if it has a diff of at most 8,000 characters, and closed otherwise. Opened, it shows one row per line: a number (the old number on removed lines, the new one elsewhere), a sign ("+", "−" or nothing), and the text in a monospaced face, wrapped, green or red behind added and removed lines. Hunks are separated by a dashed rule and a grey row holding the hunk's context (usually the enclosing function's first line); the hunk's line ranges are not shown. A file with no diff shows one of three sentences when opened: "Not a text file.", "This diff is too long to show here." or "No change to its text." (a rename, or a change of mode). There is no syntax colouring, no side-by-side view, no way to see the whole file, and no link to GitHub.

**What "changed" means.** For a repository: everything between the commit the agent's first own commit stands on and the files as they are now, so committed, pushed, uncommitted and untracked work all count, and other people's commits that were pulled or rebased onto do not. Files that git ignores are left out. Outside any repository: every file is "new". Folders named `.git`, `node_modules`, `.venv`, `venv`, `__pycache__` and `.cache` are skipped. A renamed file is listed under its new path only; the old path is in the data and is not shown.

> Technical note: the comparison base is found from the repository's own log of where `HEAD` has been (the first `commit`, `cherry-pick`, `revert` or `am`), moved forward to the fork point with `origin/HEAD` when the work was rebased. An agent that never committed is compared with `HEAD`. Limits: 300 files, 60,000 characters per diff, about 700,000 bytes in all, repositories found up to 4 folders deep, 15 seconds to read. Past a limit a diff is dropped ("too long") or a file is counted in "*N* more".

### The three sources and their empty words

| Source | When | Bar | With no files listed |
| --- | --- | --- | --- |
| *live* | the agent's sandbox is running at the moment of the read | nothing | "It hasn't changed any files." |
| *saved* | the sandbox is asleep or gone, and a reading was kept earlier | "as of *time* ago" | "It hasn't changed any files." |
| *none* | the sandbox is not running and nothing was ever kept | nothing | "Nothing recorded yet. Changes are recorded after its next run." |
| *runner* | the agent works on a paired machine | nothing | "This agent works on one of your own machines, so its files are there." |

A reading is kept every time a live one is made (so opening the chat of an agent whose sandbox is awake also refreshes what is saved) and when the sandbox's files are saved at the end of a run. Reading never wakes a sandbox.

> Technical note: a live reading also reports the agent's branches to the list, which is where a row's landing label ("On rain-alerts, not merged") comes from. Opening a chat can therefore change that agent's row.

### Ending at once

- Opening Changes sends nothing; it shows the reading the chat already has.
- "Cancel", Escape in the field, or pressing the same line again closes the field and discards what was typed, without asking.
- "Add to message" with only spaces is disabled.
- Pressing a hunk heading or a "No newline at end of file" row does nothing.
- For a member who can only read, "Add to message" ends here although it looks as if it did not: see [Access and sharing](#interactions-with-other-systems).

### Becoming a run

Commenting never sends anything by itself. At "Add to message" (or ⌘/Ctrl+Enter in the field) three things happen at once: the field closes; a note "Added to your message: *text*" is left under the line; a chip is inserted at the cursor of the message box with the label "*file name*:*line* *text*", cut at 80 characters. From here the comment is part of the draft and is owned by [composing](composing.md): it is kept in the tab and on the Worker, follows to another device, and can be deleted like any chip. The note under the line is separate and does not follow the chip.

When the message is sent, each comment chip becomes this text in its place, with blank lines around it:

```
On `src/alerts.ts` line 3:
> return rain.start - hour;

Use a named constant from config
```

The first line says where: the path seen from the agent's folder (a repository's folder is prefixed, "Workspace" and loose files are not), then "line 3", or "line 2 before the change" for a removed line, or "line 3, which has changed since" for a stale comment. The second line is the whole text of the line, as a Markdown quote. Then the comment. Several comments and typed words can be mixed in one message, in the order they stand in the box. Sending itself is in [sending](sending.md): to a working agent the message steers.

### While the agent works

Changes can be open during a run, and a reading taken at the moment the run started is what it shows. It is not read again until the run ends. An agent that works for an hour shows, for that hour, the files as they were when it began (or as they were when the chat was opened mid-run). Nothing on the screen says the reading is old: a *live* reading has no time on it.

Comments can be written and sent during a run; they steer.

### When it ends

When the run ends the page reads the changes again. Files, counts and the stat are replaced in place. For each file still listed:

- An open comment field follows its line if that line can be found again for certain: the same text and kind, exactly once in the new diff, with an unchanged neighbour above or below. Otherwise the field moves to the top of the file's diff and gains the line "The file changed. Your comment is about: `the old line`". A comment added from there is marked stale.
- Notes ("Added to your message") follow their lines by the same rule, and disappear if the line cannot be found.
- A file's fold stays as the owner left it.

A file no longer listed disappears with any field, typed text and notes in it. Chips already in the message box are not touched: they keep the line number and text from when they were made.

Some minutes after the run the sandbox sleeps. Nothing changes on screen then; the next time the chat is opened the reading is *saved* and the bar says "as of *time* ago".

Source: `web/changes.tsx` (`useChanges`, `ChangesStat`, `Changes`, `File`, `EMPTY`, `OPEN_CHARS`), `web/diff.tsx`, `web/line-comment.ts`, `web/chat.tsx` (`comment`, `useChanges(id, String(busy))`), `web/draft.ts` (`toSend`), `src/changes.ts`, `src/agent.ts` (`changes`, `#saveChanges`), `src/sandbox.ts` (`readChanges`, `#askPython`), `container/changes.py`, `clients/pi-roam/patch-model.ts`, `test/changes.test.ts`, `test/web.test.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: Changes replaces the chat; the stat and the sheet's "Changes" door open it; back arrow or swipe from the left returns to the chat; the message box is not on screen while commenting. 860–1199 px: the same, with the list beside it. 1200 px and wider: beside the chat; pressing the stat again closes it. Hovering a line (pointer) draws a blue bar at its left; touch has no such hint that lines can be pressed. | Widening past 1200 px shows the chat beside Changes; narrowing hides the chat. Open fields, notes and folds are kept. |
| The agent's state | Working: the reading is from the start of the run or from when the chat opened. At rest with the sandbox awake: live. At rest, asleep: saved with "as of". Needs you, failed, stopped: no difference. Archived: the saved reading still shows; no stat difference. | A run starting or ending reads again. Nothing else does. |
| Whose agent | Own: everything above. Shared to prompt: the same; the chip goes into the member's own message. Shared to read: the stat, files and diffs; pressing a line still opens the field, and "Add to message" leaves the note but there is no message box to add to. | Access changing while open takes effect at the next list read for the message box, not for the open field. |
| Kind of agent | Sandbox: as above. Runner: no stat; "This agent works on one of your own machines, so its files are there." No repository: files show under "Files outside a repository" or, if the agent made a repository itself, under its folder. A child agent has its own Changes; a parent's Changes does not include its children's. | No effect. |
| Keys held | In the comment field: Enter makes a new line (on touch and with a pointer alike); ⌘/Ctrl+Enter adds; Escape cancels. On a line: Enter or Space on its number (the number is the button) opens the field. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (Changes open, a field open, or a chip in the box) | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. A typed comment is discarded by Cancel, Escape or the same line; an added one is taken back by deleting the chip (the note stays). | Stop ends the run; the page reads the changes again as for any end of run. A comment sent as a steer and not yet taken is withdrawn and returned to the box as plain text, no longer a chip (inferred from `stop` in `web/chat.tsx`, which returns text; see [sending](sending.md)). |
| Sending another message meanwhile | No effect on an open field. Sending the message that holds comment chips empties the box; the notes under the lines stay and still say "Added to your message". | A message sent while it works steers; Changes is not read again because of it. |
| Going elsewhere in the page | Closing Changes (back arrow, the stat, swipe) or folding a file discards every open field with its text and every note, without asking; chips already in the box stay. Opening another agent does the same and reads that agent's changes afresh. | The same. |
| The agent finishes, asks or fails meanwhile | Not applicable at rest. | Changes are read again. An open field follows its line or becomes stale; the stat may change under the pointer. If the earlier read is still in flight (up to 30 s) the new one is skipped and the screen keeps the reading from before the run ended. |
| An approval or another agent's question arrives | No effect. On a narrow page the approval card is in the chat, which is not on screen. | No effect. |
| The agent is woken by something else | The run starting reads the changes again; an open field follows or becomes stale. | Not applicable. A schedule's script that runs without waking the agent can change files with no new reading. |
| Reload | At `/a/<id>/changes` the page comes back to Changes and reads afresh. Open fields, typed comment text, notes and folds are lost. Chips in the box are kept (draft). Back then goes to the chat, not out of the page. | The same. |
| The page is hidden or closed and shown again | Nothing is read again on return (unlike the list and the chat's link). The reading and its "as of" are as old as before; the "as of" text itself counts up. | The same. |
| The network is lost | A read that fails shows "Can't reach the server." above the files it had, or alone. There is no retry control; the next read is at the next start or end of a run, or after opening another agent and coming back. Commenting needs no network until the message is sent. | The same. |
| The sign-in runs out | A read fails with "You're signed out." and a "Sign in" button in the Changes screen; the page's own reload follows from the list ([navigation](../foundations/navigation.md#sign-in)). | The same. |
| Second device or tab, or another member | Each tab has its own reading, fields and notes. A chip follows to the other device with the draft; the note does not. Two members each see the same files; neither sees the other's comments until sent. | The same. |
| The target changes underneath | Archived, restored, renamed, moved: no effect on the reading. Stopped as a whole agent: the sandbox is shut down after its files are saved; the next reading is *saved*. Sandbox replaced: the next live reading is of the restored backup, so work since the last backup is gone from Changes too, with nothing to say why. File changed underneath an open field: stale, as above. | The same. |
| The window changes | Narrow ↔ wide keeps everything. The on-screen keyboard opens over the lower half; the field is focused when opened. A cancelled touch on a line does nothing. Swipe-back does not start from the field. | The same. |

## Interactions with other systems

**Access and sharing.** Reading changes needs only read access, so every member who can open the agent sees the stat, the files and the diffs. Commenting is offered to everyone, including a member with read-only access, for whom it does nothing: the field opens, "Add to message" closes it and leaves "Added to your message: …", and no message exists (seen at 1440×900, `pictures/header/wide-read-only-member-comment-goes-nowhere.png`). A member's read of a running sandbox runs the reading script in the owner's sandbox; it does not wake one.

**What is kept, and where.** The Worker keeps one reading per agent, replaced at every live read and at the end-of-run save; no history. The page keeps the reading in the open chat's memory only: not in the tab's storage, not across agents. Open fields, typed comment text, notes and folds are in the Changes screen's memory and die with it. Comment chips are in the draft (tab at once, Worker after 0.7 s).

**Parents and children.** Each agent has its own sandbox and its own Changes. Nothing sums a family's changes; a parent that delegated all the editing shows "It hasn't changed any files." or no stat.

**Archived agents.** The saved reading stays readable. A comment sent to an archived agent restores it, as any message does.

**Offline and reconnection.** Changes is not part of the chat's live link and is not retried. See the table.

**Other devices and members.** See the table.

**Notifications and unread.** None. Looking at Changes on a narrow or 860–1199 px page hides the chat; whether the end of the conversation still counts as seen while hidden was not tested.

**Slack, the command line and Pi.** `GET /agents/:id/changes` is the same reading; the code that splits a diff into rows is shared with the Pi plugin (`clients/pi-roam/patch-model.ts`). Slack has nothing. Details in the interface documents.

**Phone and desktop.** The differences: where Changes opens (three widths, above); the sheet's "Changes" door exists only on narrow, so on wide an agent with no stat has no button for it; on narrow and at 860–1199 px the comment's chip lands in a message box that is not on screen, and the owner must go back to see and send it.

**Keyboard and assistive technology.** The region is named "Changes". Each commentable line's number is a button named "Comment on line *N*"; a removed and an added line with the same number give two buttons with the same name ("Comment on line 2" twice in the preview). The stat's accessible name gives the file count while its visible text gives lines. File folds are native disclosure elements. The field takes focus when opened; after adding or cancelling, focus is not returned to the line.

Source: `src/sharing.ts` (`READS`), `web/chat.tsx`, `web/changes.tsx`, `web/diff.tsx`, `web/page.css` (`.agent[data-beside]`, `@media (width >= 1200px)`).

## Edge cases

- **Selecting text in a line.** Dragging across part of one line to select it ends as a press on that line: the comment field opens and the selection is lost (seen at 1440×900, `pictures/header/wide-selecting-text-in-a-line-opens-the-comment-field.png`). A selection across several lines is kept.

  > Technical note: the guard `getSelection()?.isCollapsed` is evaluated when the row is drawn, not when it is pressed. If text anywhere on the page was selected when the diff was last drawn, no line responds to a press until the diff is drawn again.
- **"as of now ago".** A saved reading less than a minute old reads "as of now ago".
- **"1 more changed files are not shown."** No singular.
- **The stat counts differently from the screen.** Lines of files whose diff is "too long to show" are in "+25 −15"; files beyond the 300 are in the file count ("Changes: 312 files") but not in the lines.
- **A file that is only renamed** shows "renamed" with no numbers and "No change to its text."; where it came from is not shown.
- **Two comments with the same text on one line** are two chips; their two notes share one identity in the page (keyed by text), so what shows was not tried.
- **A comment on a very long line** quotes the whole line in the message; the chip's label is cut at 80 characters, the sent text is not.
- **The quoted line is Markdown.** It is sent after "> " and not in a code fence, so in the owner's bubble leading indentation is gone ("  return rain.start - hour;" showed flush left) and a line such as `# Title`, `* item` or `__init__` would be formatted (the last three inferred from the format, not tried). The agent receives the raw text.
- **A reading taken while the agent was mid-edit** can list half-written files; there is no notion of a consistent point.
- **Nothing changed since the base but the agent pushed and the branch was merged upstream:** the work still shows ("still shows work after it was pushed", `test/changes.test.ts`).
- **Each press of the stat on a wide page adds a history entry** (open, close, open…); Back then steps through them. Seen: 4 presses took `history.length` from 3 to 7.
- **Folding a file with an open field** discards the typed comment.
- **"Changes are recorded after its next run"** holds only if that run uses the sandbox. An agent that answers from the model alone, however many times, keeps showing the sentence.

## Open questions and verification

Seen in the preview (`scripts/preview-page.mjs`, which always answers a *saved* reading of three files for agents with a repository and *none* for the rest):

- 1440×900: the stat "+25 −15" named "Changes: 3 files"; Changes beside the chat with "as of 4m ago", "Workspace · rain-alerts", one open and two closed files; "This diff is too long to show here." on the two; the comment field, the chip "alerts.ts:3 Use a named constant from config", the note, the sent bubble, the note surviving the send and vanishing when Changes was closed and reopened; the stat toggling and growing history; selection in a line opening the field; the read-only member's comment going nowhere.
- 1000×800: Changes instead of the chat with the list beside it; a comment added with Ctrl+Enter landed in the hidden message box (`pictures/header/1000px-changes-replaces-chat-on-a-wide-page.png`).
- 390×844: the stat in the bar; Changes replacing the chat; the field and note (`pictures/header/phone-changes-comment-form.png`, `phone-changes-comment-added-message-box-not-in-view.png`); back to the chat showing the chip; the *none* words on an agent with no repository (`phone-changes-empty-no-agent-name.png`).

Seen in the offline Worker: `GET /agents/:id/changes` answers `{"state":"none"}` (it runs without containers), so *live* could not be seen.

Read only, not seen: a *live* reading; the re-read at the start and end of a run; a stale field ("The file changed. Your comment is about:"); "*N* more changed files are not shown."; "Not a text file."; "No change to its text."; the runner's sentence; a failed read; several repositories; "Files outside a repository".

Looks wrong:

- A read-only member is told a comment was added to a message that does not exist.
- The reading is refreshed only when a run starts or ends, a live one carries no time, and there is no way to ask for a new one; during a long run Changes shows the state at its start.
- A failed read has no retry, and a first failed read leaves no stat and no sign that anything went wrong unless Changes is opened another way.
- Below 1200 px a comment is added to a box that is not on screen.
- The note "Added to your message" is not tied to the chip: it stays when the chip is deleted or sent and vanishes when the file is folded.
- Closing Changes or folding a file throws away a typed comment without asking.
- Selecting text in a line opens the comment field.
- The stat has two visible forms and an accessible name that says a third thing; it is absent rather than "0" when nothing changed, which on wide leaves no button for Changes.
- The screen never says what the changes are measured against, and the bar does not name the agent.
- A renamed file hides its old name; "as of now ago"; "1 more changed files".
- Every press of the stat adds a history entry.

Looked at `main` (as of `94a8def`): `web/changes.tsx`, `web/diff.tsx`, `web/line-comment.ts`, `src/changes.ts` and `container/changes.py` are unchanged since `503c472`.

Verified against tmustier/cloud-agents commit `503c472`
