# Files and changes

## Summary

Files shows what the agent **sent its owner**, the newest first, and then a reading of what changed in **this agent’s workspace**, not a running count in the chat header. It is not a pull request or the combined work of a family. Reading it needs read access. A line comment is part of a message, so only someone who can write gets the field.

Source: `web/chat.tsx`, `web/changes.tsx`, `src/changes.py`, `src/control.ts` (`sentFiles`), `src/sharing.ts`.

## The simple case

In “Rain alerts”, press “Files” in the bar on a phone, or its button on desktop. Open `src/alerts.ts`, press the line numbered 3, type “Why an hour?” and press “Add to message”. On a phone the chat returns with a chip labelled “alerts.ts:3 Why an hour?”. On a large screen the chat was already beside the file. Nothing has been sent. Delete the chip to take the comment back, or add another instruction and send.

Source: `web/panel.tsx`, `web/chat.tsx`, `web/diff.tsx`, `web/draft.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Closed --> Reading: open
    Reading --> Files: snapshot
    Reading --> Empty: none or runner
    Reading --> Notice: failure, keep previous reading
    Notice --> Reading: read again
    Files --> Reading: new run state or read again
    Files --> Comment: press a line with permission
    Comment --> Files: Cancel
    Comment --> Draft: Add to message
    Draft --> Sent: send
    Draft --> Files: remove chip
```

### Starting

The address ends in `/changes`. Below 1200 px the panel covers the chat and has a back arrow and “Chat”, “Files” and “Desktop”. At 860–1199 the list still shows. From 1200 px the panel shares a column with tabs for other available views, including Desktop. “Close” returns that space to the chat. The wide preference can reopen Changes for another agent that has changed files.

“Sent” has the pictures an agent sent in a strip, which open in the viewer, and a line for each other file with its kind, size and age, which opens it ([Reading a file](made-things.md#reading-a-file)). It leaves out what went to another agent and what a map or a picture of the desktop is made of. The page can show a recent reading while it fetches another. The round arrow reads again, and its title says how old the reading is: “read” from the running sandbox, or “saved” earlier. A failed request leaves the previous files visible with the notice, if there were any.

### Ending at once

With nothing sent and nothing changed it says “No files yet. What the agent changes or sends you is here.” A runner says “This agent works on one of your own machines, so the files it changes are there.” None of those messages says what a child agent did.

### Becoming a run

No run starts until the message is sent. Repositories have a path, or “Changed” for the workspace itself, and, when known, a branch. Loose files are under “Outside a repository”, or “Changed” where there is no repository. File headers show paths (old → new on rename), status and line counts. Long diffs start folded. Some files show only “Not a text file.”, “This diff is too long to show here.” or “No change to its text.” Additional files beyond the reading’s limit are counted, not listed.

### While the agent works

The panel rereads on changes in working state or list update time, on returning to the page and on explicit refresh. It is not a continuous file watcher. A superseded request cannot overwrite the next result. When a patch changes, an open field follows its line if recognisable by kind, text, uniqueness and a neighbour. Otherwise it moves above the diff and quotes the original line under “The file changed. Your comment is about:”.

### When it ends

The chip is the only record of a comment added to the message; there is no independent receipt beneath the line. Sending expands it into a path, line number, fenced code and the writer’s words. The model gets the original indentation. A deleted line uses its old number. A stale comment includes a qualification rather than claiming the current line is unchanged.

Source: `web/changes.tsx`, `web/diff.tsx`, `web/line-comment.ts`, `web/draft.ts`, `web/page.css`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Below 1200 px covers chat. From 1200 px shows both. | Add to message returns to a covered chat. |
| The agent's state | Working or idle: live if available, otherwise saved or empty. | A new run or its end prompts a read while open. |
| Whose agent | Read-only has no line buttons. Prompt access uses the member’s draft. | Losing write access hides the editor. |
| Kind of agent | Runner has no sandbox diff. Children have separate files. | The next reading reflects the current sandbox. |
| Keys held | In the comment field: Enter makes a new line (on touch and with a pointer alike); ⌘/Ctrl+Enter adds; Escape cancels. On a line: Enter or Space on its number (the number is the button) opens the field. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (Changes open, a field open, or a chip in the box) | While the agent works |
| --- | --- | --- |
| Stop | Cancel or Escape discards a field. Delete a chip to withdraw it. | Stop is a run action; the next snapshot reflects its files. |
| Sending another message meanwhile | Adding text is local. | Sending consumes chips, not unfinished fields. |
| Going elsewhere in the page | Closing the panel or folding a file keeps the field. Leaving the agent loses the field but keeps added chips. | Leaving does not stop the run. |
| The agent finishes, asks or fails meanwhile | An existing field may move. | New reading supersedes the pending one. |
| An approval or another agent's question arrives | No effect. On a narrow page the approval card is in the chat, which is not on screen. | No effect. |
| The agent is woken by something else | The run starting reads the changes again; an open field follows or becomes stale. | Not applicable. A schedule's script that runs without waking the agent can change files with no new reading. |
| Reload | The direct route reopens Changes. Fields and fold choices are lost. | The run continues. |
| The page is hidden or closed and shown again | Foregrounding refreshes the open panel. | A closed tab loses the field. |
| The network is lost | Last snapshot stays with an error. | Returning online triggers a read. |
| The sign-in runs out | A read fails with "You're signed out." and a "Sign in" button in the Changes screen; the page's own reload follows from the list ([navigation](../foundations/navigation.md#sign-in)). | The same. |
| Second device or tab, or another member | Each has its own opened files and fields. | Same workspace, separate readings. |
| The target changes underneath | Archived, restored, renamed, moved: no effect on the reading. Stopped as a whole agent: the sandbox is shut down after its files are saved; the next reading is *saved*. Sandbox replaced: the next live reading is of the restored backup, so work since the last backup is gone from Changes too, with nothing to say why. File changed underneath an open field: stale, as above. | The same. |
| The window changes | Narrow ↔ wide keeps everything. The on-screen keyboard opens over the lower half; the field is focused when opened. A cancelled touch on a line does nothing. Swipe-back does not start from the field. | The same. |

## Interactions with other systems

**Access and sharing.** Read-only members can expand and copy lines. Owners and prompting members can also comment.

**What is kept, and where.** One saved snapshot per agent on the Worker. Recent readings are cached in page memory. One unfinished field per path lives in the mounted chat. An added chip follows normal message drafts.

**Parents and children.** Open each agent to inspect its own files.

**Archived agents.** A saved snapshot can still be read. Sending a comment is sending a message, not just editing the snapshot.

**Offline and reconnection.** The latest reading may remain under a notice. Reconnect or read again.

**Other devices and members.** A typed field is not shared. Added chips are part of the writer’s draft.

**Notifications and unread.** Neither reading nor adding a chip sends an alert. Chat read tracking is separate.

**Slack, the command line and Pi.** `GET /agents/:id/changes` supplies this reading. Pi shares the patch parser; the comment field belongs to the page.

**Phone and desktop.** The breakpoint for two work columns is 1200 px, not the list’s 860 px.

**Keyboard and assistive technology.** “Comment on removed line 2” and “Comment on line 2” identify different buttons. Dragging to select code does not open the comment editor.

Source: `web/chat.tsx`, `web/panel.tsx`, `web/changes.tsx`, `clients/pi-roam/patch-model.ts`.

## Edge cases

Unfinished text follows a deliberate change of target within the same file. Pressing the same line again does not erase it. Opening a different chat or reloading can still lose an unfinished field. The age is a reading time, not a guarantee that a terminal or scheduled script has not changed the sandbox since.

## Open questions and verification

Seen in Chrome preview at 390 px and desktop: read-only lines, separate numbering, folded comment recovery, Ctrl+Enter and return to the message. Live sandbox reads and concurrent patch replacement were traced in code, not tested against a container. See [verdicts](../verdicts/header.md).

Verified against tmustier/cloud-agents commit `f8ff6e2`.
