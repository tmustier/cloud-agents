# Composing a message

What the message box holds before the press: text, the four kinds of chip, attachments, `@` and `/`, and the draft that keeps it all. What happens from the press on is in [sending.md](sending.md). The row of buttons above the box is in [next-steps.md](next-steps.md). The new-agent screen uses the same box with different words; what differs is noted here and described in [start/new-agent.md](../start/new-agent.md).

Words in *italics* are in the [glossary](../glossary.md) or in [raw/composing-glossary.md](../raw/composing-glossary.md).

## Summary

The message box is one rounded field at the bottom of the chat: a "+" button ("Attach files") on the left, the text in the middle, one round button on the right that is either Send (an up arrow) or Stop (a square). Its placeholder is "Message this agent", or "Message *Name*’s agent" on an agent shared to prompt; an agent shared to read has no box, only the words "Read-only. This is *Name*’s agent, shared with the workspace to read." On a wide page the model and thinking pickers and the context and cost figures sit under it; on a narrow page nothing does.

The box holds plain text and *chips*. A chip is a small token that stands in the text where the caret was: an attached file, a file of the agent's picked with `@`, a whole answer quoted with "Quote answer", or a comment on a changed line from Changes. Each becomes plain text when the message is sent.

Whatever is in the box is a *draft*. It is kept per agent, in the tab at once and on the Worker 0.7 s after the last change, so it survives a reload and follows the owner to another device. There is one draft per agent and one for the new-agent screen.

The box grows from one line to 12 lines (or 40 % of the window's height if that is less), then scrolls inside itself.

## The simple case

The owner opens "Rain alerts". The box is empty and says "Message this agent"; the Send button is greyed. They press in the box and type "Use the hourly forecast instead". The Send button turns solid. After 0.7 s without typing the draft is on the Worker (nothing shows this).

They press "+" and pick `forecast.png`. A chip "📎 forecast.png" appears at the caret with a thin line running under it; Send greys again. A second or so later the line goes and Send is solid.

They close the tab, open the page on their phone and open "Rain alerts": the box holds the same text and the same chip.

They press Send. From here see [sending.md](sending.md).

## The interaction, event by event

The "turn" here is one draft: from the first character to the press (or to its being cleared). No agent run happens inside it; the five slots are the phases of the draft.

```mermaid
stateDiagram-v2
    [*] --> empty
    empty --> written : type, paste, drop, attach, @ pick, Quote answer, a line comment, a suggested reply to edit, Stop returns withdrawn messages
    written --> written : edit (kept in the tab at once)
    written --> uploading : a file is attached
    uploading --> written : every file has arrived (chip loses its line)
    uploading --> written : a file fails (its chip is removed, "name: why" above the box)
    uploading --> written : the chip is deleted (its upload is abandoned)
    written --> saved : 0.7 s without a change, or the page is hidden
    saved --> written : edit
    saved --> adopted_elsewhere : another tab or device opens this agent's box untouched
    written --> empty : everything deleted (the Worker forgets the draft 0.7 s later)
    saved --> empty : everything deleted
    written --> leaving : Send (see sending.md)
    saved --> leaving : Send
    leaving --> empty : the Worker took the message and forgot the draft
    leaving --> written : sending failed: the text is back, before anything typed since
```

### Starting

Opening a chat does not put the caret in the box (the new-agent screen does). The box shows what this tab last had for this agent; then the page asks the Worker for its copy, and if that is newer and the owner has not touched the box since it opened, the box is replaced with the Worker's copy. This is how a draft written elsewhere arrives. It happens once, when the box opens; a box that stays open never looks again.

Things that put content in the box without typing:

| Source | What appears | Caret |
| --- | --- | --- |
| "+" ("Attach files"), the system file picker, several files at once | one file chip per file, at the caret | stays |
| Pasting files or pictures while the caret is in the box | the same | stays |
| Dropping files on the box (the rounded field only) | the same | stays |
| `@` at the start of a word, then picking a file | a chip with the file's name | after the chip |
| "Quote answer" (the ↩ under an answer) | a chip in quotation marks with the first 80 characters of the answer | moved into the box |
| "Add to message" on a line in Changes | a chip "*file*:*line* *comment*", cut at 80 characters | not moved |
| A suggested reply other than "Yes"/"No" ([next-steps](next-steps.md)) | its text | moved into the box |
| The Stop button, when messages were withdrawn ([sending](sending.md#stop)) | their text, replacing whatever the box held (it was empty: Stop only shows on an empty box) | not moved |
| A send that failed | its text and chips, before anything typed since, with a blank line between | not moved |
| A reload while a message was on its way | the same | not moved |

### Ending at once

Deleting everything empties the box; 0.7 s later the Worker forgets the draft. There is no "discard" control and no confirmation. Ctrl/⌘+Z brings back what was deleted, chips included, for as long as the box stays open (seen: a deleted line-comment chip returned).

Pressing Enter or Send on an empty box, on a box holding only spaces, or while a file is still uploading does nothing and says nothing.

`/` at the very start of the box opens a list of commands; picking one removes the `/…` text and runs the command at once. Nothing is sent to the agent. See [Slash commands](#slash-commands).

### Becoming a run

The press: Enter (with a pointer) or ⌘/Ctrl+Enter (with touch), or the Send button. At that instant the box's content is turned into text plus a list of file ids ([what each chip becomes](#what-each-chip-becomes)) and the box empties. Everything after is [sending.md](sending.md).

### While the agent works

Composing is the same while the agent works, with two differences. The right-hand button is Stop while the box is empty and becomes Send at the first character, so **a box with anything in it has no Stop button** (see [sending](sending.md#the-send-and-stop-button)). And a message sent now steers the run instead of starting one.

The draft is untouched by anything the agent does: runs starting and ending, approvals, the conversation growing.

### When it ends

A draft ends by being sent (the Worker forgets it as it takes the message), by being emptied, or never: a draft left in a box stays on the Worker indefinitely. Nothing lists drafts, marks an agent as having one, or expires them. An agent with a draft looks like any other in the list.

Source: `web/message-box.tsx`, `web/draft.ts`, `web/chat.tsx` (`quote`, `comment`, `onEdit`, `stop`), `web/suggestions.tsx`, the `Composer` parts of `@earendil-works/elanor-react` (`dist/composer/*.d.ts`, `editor/editor.js`), `src/drafts.ts`, `src/control.ts` (`draft`, `keepDraft`, `dropDraft`), `src/index.ts` (the `drafts` routes).

## The parts in detail

### Text and keys

| Key | With a pointer (`pointer: fine`) | With touch (`pointer: coarse`) |
| --- | --- | --- |
| Enter | sends | new line |
| Shift+Enter | new line | new line |
| ⌘+Enter (Apple) / Ctrl+Enter (others) | does nothing (seen: no send, no new line) | sends |
| Enter or Tab while the `@` or `/` list is open | picks the highlighted item | the same |
| ↑ / ↓ while the list is open | move in the list | the same |
| Escape while the list is open | closes the list; the typed `@…` or `/…` stays as text | the same |
| Escape otherwise | nothing (the caret stays in the box) | the same |
| Backspace beside a chip | first press selects the chip, second deletes it | the same |
| ⌘/Ctrl+Z, Shift+⌘/Ctrl+Z | undo, redo, chips included | the same |
| ⌘/Ctrl+Shift+V | paste as plain text | the same |

"Touch" is the device's main pointer being coarse, read once when the page loads. A phone with a hardware keyboard therefore needs ⌘/Ctrl+Enter; a laptop with a touch screen sends on Enter. Nothing on screen says which applies.

The comment field in Changes uses the opposite rule on a desktop: Enter is a new line and ⌘/Ctrl+Enter is "Add to message".

The text is plain. Markdown typed by the owner is sent as typed and shown as typed in their own bubble (asterisks and backticks stay visible; only lines starting with `>` are drawn as a quotation). Spelling is checked by the browser; page translation is switched off for the box.

While the box holds any non-space character, the page's shortcuts that start, archive or leave an agent are swallowed (the key press does nothing); ⌘K still opens the palette. See [global/palette-and-shortcuts.md](../global/palette-and-shortcuts.md).

While the box holds anything at all, **the whole row of next steps above it is hidden** (suggested replies, "Ship", "Review", "Archive", "Next *name* ›"), by a style rule, not only the "Next" button. One character is enough (seen in the preview: "Use Inter", "Use Literata", "Show me both", "Ship", "Review" all went at the first letter and returned when it was deleted).

Seen at 1440×900 and at 390×844 with touch emulated: Enter, Shift+Enter, Ctrl+Enter and Meta+Enter as in the table; growth to 12 lines = 300 px, then scrolling; at a window 500 px high the box stops at 200 px.

### Attaching files

Three ways in: the "+" button (label "Attach files"; the system picker, any type, several at once; on a phone the system offers camera and photo library), pasting, and dropping onto the box. A file dropped anywhere else in the chat is not taken by the page (seen: the drop event on the conversation is not handled; in a real browser that means the browser opens the file in place of the page; inferred, not seen).

Each file becomes a chip at once, labelled with its name, with a paperclip and an indeterminate line under the label ("Uploading *name*" for a screen reader). Upload starts immediately, all files in parallel, with no time limit ("a phone's connection may be slow"). While any chip is uploading, Send is greyed and Enter does nothing.

Before upload, a picture is made acceptable to a model in the browser: any picture other than GIF or SVG that is wider or taller than 2,000 px, larger than 3.7 MB, or not PNG, JPEG or WebP is redrawn as a JPEG at quality 0.85, at most 2,000 px on its longer side, and renamed to end in `.jpg`. The chip's label changes to the new name when the upload finishes (seen: `wide.png`, 3000×1000, became `wide.jpg`). A picture the browser cannot open goes as it is.

Limits and failures:

- Larger than 25 MB (after any shrinking): refused by the Worker. The chip disappears and a red notice above the box reads "*name*: *name* is larger than 25 MB" (the name twice; seen with `big.bin`).
- Network lost: chip removed, "*name*: Can't reach the server."
- Signed out: chip removed, "*name*: You're signed out." with a "Sign in" button.
- The notice is one line for the box; a second failure replaces the first, and any edit to the box removes it.
- There is no limit on the number of files.

Removing an attachment: put the caret after the chip and press Backspace twice (or select it and delete). **A chip has no ✕**; on a phone the on-screen keyboard's backspace is the only way. Deleting a chip that is still uploading abandons the upload and re-enables Send. Deleting an uploaded chip leaves the file on the Worker; nothing removes it (read: no call is made).

An uploading chip is not part of the draft: the draft is stored "without files still on their way". Reload during an upload and the chip is gone, with no notice.

On an agent shared to prompt, files are stored with the agent's owner, not with the member who attached them.

Seen in the offline Worker at 1440×900: picking three files at once, a pasted file, a dropped file, a 26 MB file refused, a slow upload with Send greyed, deleting an uploading chip. See [the uploading chip](../pictures/composing/wide-uploading-chip-send-disabled.png) and [the 25 MB notice](../pictures/composing/wide-file-over-25mb-notice-names-file-twice.png).

Source: `web/message-box.tsx` (`attach`, `onAttach`), `web/uploads.ts`, `web/api.ts` (`upload`), `src/index.ts` (`uploadFile`, `MAX_UPLOAD_BYTES`), `src/message-images.ts`.

### `@` for the agent's files

Typing `@` at the start of a word (not inside one: `me@example.com` opens nothing; seen) opens a list above the box titled "Files". The first `@` in a chat asks the Worker for the list of files in the agent's workspace, and **that request starts the agent's sandbox if it is asleep**; the list shows "Opening the agent's machine…" until it answers, with no time limit. The list is every file git does not ignore, at most 5,000. It is fetched again each time the `@` list opens.

Typing after `@` filters: files with the typed text in their name first, then files with it elsewhere in their path, at most 30 shown, full paths. "No matching files" when none. Enter, Tab or a click picks; the `@…` text is replaced by a chip labelled with the file's name only (`alerts.test.ts` for `src/alerts.test.ts`), followed by a space.

If the list cannot be read, the reason shows in place of the list (seen in the offline Worker: "This Worker runs without containers, so agents have no sandbox here. An agent on a runner works."). An agent on a runner returns an empty list, so `@` always says "No matching files" there (read). The new-agent screen has no `@` (there is no agent yet).

A path chip looks exactly like an attached-file chip (same paperclip, same shape). Nothing tells the two apart except that one is a file of the owner's and the other a path on the agent's machine.

Seen in the preview at 1440×900: the list ("README.md | src/alerts.ts | src/alerts.test.ts"), filtering, picking with Enter and Tab, the chip.

Source: `web/suggestions.tsx`, `src/agent.ts` (`files`), `src/sandbox.ts` (`listFiles`, `MAX_LISTED`), `src/sharing.ts` (`PROMPTING_READS`).

### Slash commands

`/` as the first character of the box opens a list titled "Commands": the same actions as the ⋯ menu, each as `/name` and its label. Typing narrows by the start of the name. Enter, Tab or a click runs the command at once and removes the `/…` text. `/` anywhere later in the text is just a slash.

| At rest (seen in the offline Worker) | While the agent is busy |
| --- | --- |
| `/rename` Rename | `/rename` Rename |
| `/share` *the sharing label* (only if the workspace has other members or the agent is shared) | the same |
| `/move` Put in a project / Move to another project | the same |
| `/pin` Pin, or `/unpin` Unpin | the same |
| `/unread` Mark as unread | the same |
| `/usage` Tokens and cost | the same |
| `/compact` Compact the conversation | `/stop` Stop it and its agents |
| `/restore` Restore (archived only) | — |
| `/archive` Archive (only when the family can be archived) | — |

On another member's agent the only command is `/usage`. The new-agent screen has none.

Three things follow. `/stop` is "Stop it and its agents" (the agent as a whole: schedules, watches, portals and sandbox go), not the Stop button. `/archive` and `/stop` run with no confirmation, one Enter after two or three letters. And a `/word` that matches no command, or whose list was closed with Escape, is sent to the agent as an ordinary message when Enter is pressed.

Source: `web/suggestions.tsx`, `web/chat.tsx` (`ownItems`, `commands`).

### Quote chips

"Quote answer" under any answer puts a chip in the box holding **the whole answer**, not a selection. The chip shows the first 80 characters with Markdown signs stripped, in quotation marks, and moves the caret into the box. Pressing it twice adds two chips. There is no way to quote part of an answer, a message of the owner's own, or a step.

### Line-comment chips

In Changes, pressing a line number opens a small field ("Comment on this line"); "Add to message" (or ⌘/Ctrl+Enter) puts a chip in the box, labelled "*file*:*line* *comment*" cut at 80 characters, with a speech-bubble icon. Under the line, Changes then shows "Added to your message: *comment*". That note stays even if the chip is deleted from the box (seen), and is gone on reload although the chip (in the draft) is not.

The caret is not moved to the box. On a narrow page Changes replaces the chat, so the chip is added out of sight; the owner sees it only on going back.

The mechanics of picking lines and stale lines are in [changes.md](changes.md).

### What each chip becomes

At the press the content is flattened to one text and a list of file ids:

| Chip | In the sent text | Elsewhere in the message |
| --- | --- | --- |
| Attached file | its name, where the chip stood (`see small.png notes.txt`) | its id in the message's files; the agent is given "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox):" and one line per file; pictures also go to the model directly |
| `@` path | the full path in backticks: `` `src/alerts.test.ts` `` | — |
| Quote | a paragraph of its own: every line of the answer prefixed with `> ` | — |
| Line comment | a paragraph of its own: ``On `src/alerts.ts` line 2 before the change:``, then `> ` and the line's code, a blank line, then the comment. The middle words are "line *N*" for an added or unchanged line, "line *N* before the change" for a removed one, "line *N*, which has changed since" when the file changed after the line was picked | — |

Runs of blank lines are collapsed to one and the whole is trimmed. A message that is only chips is sendable (a quote alone, a file alone: its name is the text).

In the owner's own bubble afterwards, quotes and commented code are drawn as quotations, but everything else is the raw text: `**42 tests**` inside a quoted answer shows its asterisks, a path shows its backticks ([picture](../pictures/composing/wide-sent-quote-and-path-show-raw-markdown-in-own-bubble.png)). The file names in the text stay as words; the files show as cards on the bubble ([transcript.md](transcript.md)).

Source: `web/draft.ts` (`toSend`), `web/line-comment.ts` (`lineWords`), `src/protocol.ts` (`formatDeliveredMessage`), `web/chat-rows.tsx` (`Said`, `quotesOf`), `test/web.test.ts` ("sends a comment on a changed line with the line it is about").

### Drafts

One draft per agent, plus one named `new` for the new-agent screen (one for all projects). A draft is the box's content exactly: strings and chips, including uploaded files' ids and quotes' full text, at most 200,000 characters as stored.

| Moment | What happens |
| --- | --- |
| Any change | Written to the tab's storage at once, with the time. |
| 0.7 s without a change | Given to the Worker. An empty box is sent too, and makes the Worker forget the draft. |
| The page is hidden, closed, or comes back online | Every draft the Worker lacks is sent at once. A draft over 60,000 characters cannot ride on a closing page and is only sent while the page lives. |
| Saving fails | Silent. Tried again at the next change, hide, or return of the network. |
| Opening a box | The tab's copy shows; the Worker's replaces it if it is newer and the box is untouched. |
| Send | Saving pauses; the Worker forgets the draft when it takes the message. |
| Signed out | Drafts the Worker has are removed from the tab; drafts it could not be given stay in the tab. The open box keeps what it shows. |
| The tab is closed | The tab's copy is gone. The Worker's stays. |

What the owner experiences:

- **Reload:** the draft is back, chips and uploaded files included (seen). A file still uploading is not.
- **Another device, or a new tab:** the draft is there on opening the agent, if 0.7 s had passed or the first page had been hidden (seen in the preview with two tabs: "from first tab" appeared in the new tab).
- **Two boxes open on the same agent:** each keeps its own. The second does not see later changes to the first until it is opened again (leaving for another agent and returning is enough; seen). Whoever types last wins on the Worker, whole draft for whole draft; there is no merging. "Newer" compares the clocks of the two devices.
- **A draft sent from one tab stays in the other.** The other tab's box still holds it; after a reload of that tab it is still there, because the Worker has nothing newer to replace it with (seen in the offline Worker: [picture](../pictures/composing/wide-draft-sent-from-other-tab-still-in-this-box-after-reload.png)). If the owner then changes one character, the old text is saved to the Worker again and reappears on every device.
- **Signed out while typing:** the list shows "You're signed out." with "Sign in"; the page does not reload itself while the caret is in a field; the box keeps its text. Sending fails and writes the text back with the same notice inside the box ([picture](../pictures/composing/wide-signed-out-send-text-back-with-sign-in-notice.png)). "Sign in" reloads; the text is back afterwards (seen with a stand-in for the sign-out).
- **Nothing on screen says** a draft is saved, unsaved, adopted from elsewhere, or older than the one on another device.

> Technical note: in the development build (`npm run dev:offline`), a draft adopted from the Worker does not appear in a new tab until that tab is reloaded, because React's strict mode runs the adopting effect twice and the second run finds nothing newer. The production build (the preview) adopts at once. Seen in both.

Source: `web/draft.ts`, `web/device.ts`, `web/kept.ts` (`forgetAll`), `web/hooks.ts` (`useSignInAgain`), `src/drafts.ts`, `src/control.ts` (`keepDraft`: an empty draft deletes rows "WHERE at <= ?", so a sent or emptied draft reads back as `at: 0`), `test/drafts.test.ts`, `test/offline.e2e.test.ts` ("keeps what was written and not sent, the newest of it, until it is sent").

### The on-screen keyboard on a phone

Read from code; the emulated phone has no on-screen keyboard, so none of this was seen.

- The page's height follows the visible area (the visual viewport), so when the keyboard opens the dock with the box sits just above it and the conversation shrinks. The box's 40 % limit is of that shrunken height: with a keyboard open on a phone the box reaches roughly 5 or 6 lines, not 12.
- Pressing anything inside the rounded field that is not the text (the "+", Send, Stop, the padding) does not take the caret out of the text, so the keyboard stays up after a send (seen in emulation: the caret was still in the box after pressing Send).
- Opening the new-agent screen from a press focuses a hidden stand-in field during the press so that the keyboard opens, and the real box takes the caret over when the screen has slid in; the stand-in gives up after 2 s. Opening a chat does not open the keyboard.
- Enter on the on-screen keyboard is a new line. The only way to send is the Send button.
- The box has no swipe-back: a swipe that starts on the box does not go back to the list ([navigation](../foundations/navigation.md)).

Source: `web/main.tsx` (`followKeyboard`), `web/keyboard.ts`, `web/hooks.ts` (`go`), `Composer.InputGroup` and `Composer.Prompt` in `elanor-react` (`40dvh`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: no pickers or figures under the box; Changes covers the chat, so line comments land unseen. Wide: pickers and figures under the box; Changes beside the chat. Touch: Enter is a new line, ⌘/Ctrl+Enter sends. Pointer: Enter sends, ⌘/Ctrl+Enter does nothing. | Width change: the footer appears or disappears; the draft and caret stay. The pointer kind is read once at load; plugging in a mouse changes nothing until reload. |
| The agent's state | Working: the button is Stop until the first character; `/` offers `/stop` in place of `/compact` and no `/archive`. At rest: Send; next steps show above an empty box. Needs you: the same as at rest; with an approval waiting the chat counts as busy (Stop on an empty box). Stopped: as at rest. Archived: the same box and placeholder; nothing says the agent is archived; `/restore` is offered. | The button and the `/` list follow the state live. The draft is untouched. Next steps appear above the box when the run ends and vanish at the first character. |
| Whose agent | Own: everything. Shared to prompt: placeholder "Message *Name*’s agent"; attach, `@`, quote and line comments work; `/` offers only `/usage`; no model pickers. Shared to read: no box; "Read-only. This is *Name*’s agent, shared with the workspace to read." | If sharing changes from prompt to read while a draft is in the box, the box is replaced by the read-only words at the next list read; the draft stays in the tab and on the Worker, unreachable (read). |
| Kind of agent | A child: no difference. On a runner: `@` lists nothing. In no repository: `@` lists whatever is in `/workspace`. | No effect. |
| Keys held | See [Text and keys](#text-and-keys). | No effect. |

## Cancel and interrupt

"Before it becomes a run" is a draft in the box with the agent at rest. "While the agent works" is a draft in the box during a run.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop button exists (agent at rest). `/stop` is not offered. | The Stop button is not on screen while the box holds anything; the owner must empty the box first (the draft is then gone unless undone) or use "Stop it and its agents" in the ⋯ menu, `!stop`, or the CLI. Any of those leaves the draft alone. If Stop is pressed on an empty box and messages are withdrawn, they are written into the box as plain text. |
| Sending another message meanwhile | Sending is the end of composing. What is typed after the press belongs to the next draft. | The same; the message steers. |
| Going elsewhere in the page | The draft stays in the tab and is saved to the Worker within 0.7 s; coming back shows it. An upload in progress is abandoned without notice and its chip is gone on return. The undo history is lost. | The same. |
| The agent finishes, asks or fails meanwhile | Not applicable (at rest). | The box and caret are untouched. The dock grows by the next-steps row only if the box is empty. A message sent after the end starts a new run instead of steering; nothing marks the change. |
| An approval or another agent's question arrives | A card appears in the conversation or above the list; the box is untouched; the caret stays. | The same; an approval makes the chat busy, so an empty box shows Stop. |
| The agent is woken by something else | The agent becomes busy: an empty box would now show Stop; a box with text keeps Send, and the message will steer. Next steps vanish. The draft is untouched. | No effect. |
| Reload | The draft returns, with chips and uploaded files; uploading files and the undo history do not. | The same. |
| The page is hidden or closed and shown again | On hiding, unsaved drafts go to the Worker at once. On return nothing is re-read: a draft changed on another device meanwhile does not appear in an open box. A closed tab's draft is on the Worker and is adopted by the next tab. | The same. |
| The network is lost | Typing works; saving fails silently and is retried on the next change and when the browser reports the network back. An upload fails: chip removed, "*name*: Can't reach the server." `@` shows "Can't reach the server." in its list. | The same. |
| The sign-in runs out | The list shows "You're signed out. Sign in". The page does not reload while the caret is in the box. Saved drafts are dropped from the tab (the Worker has them); unsaved ones stay. The open box keeps its text. Uploads fail with "*name*: You're signed out." | The same. |
| Second device or tab, or another member | Each open box is independent; last writer wins on the Worker; an already-open box never updates. A draft sent elsewhere stays in this box. Another member has their own drafts for the same agent (drafts are per person). | The same. |
| The target changes underneath | Archived: the box is unchanged; the draft stays; sending restores the agent. Renamed, moved: no effect. Sandbox replaced: `@` lists the restored files. Shared to read: the box is replaced by the read-only words. | Stopped by its parent or from elsewhere: the button becomes Send; the draft stays. |
| The window changes | Narrow ↔ wide: the footer under the box appears or goes; content and caret stay. Keyboard opens: the page shrinks to the visible area and the box's maximum height shrinks with it. | The same. |

After any of these the owner is left in the same chat with the box as it was, except: an emptied box (to reach Stop), an abandoned upload, and a box replaced by read-only words.

## Interactions with other systems

**Access and sharing.** A member with prompt access composes with the same box. Their attachments are stored with the agent's owner. Their drafts are their own. With read access there is no box.

**What is kept, and where.** The draft: this tab (session storage, key `draft/<agent id>`) and the Worker (one row per person and agent). Uploaded files: the Worker, from the moment the chip loses its line, whether or not the message is ever sent. The undo history and the "Added to your message" notes: the page's memory. Nothing on the device for good; on start the page moves any draft an earlier release left in the device's lasting storage into the tab and deletes it there.

**Parents and children.** No difference. A child's box composes for the child.

**Archived agents.** The box is the same; see [sending](sending.md#sending-to-an-archived-agent). A draft for an archived agent stays on the Worker.

**Offline and reconnection.** Typing is local and always works. Nothing says the draft is not saved. On reconnection every unsaved draft is sent.

**Other devices and members.** Drafts follow the owner between devices on opening a box, never into an open one. Sent drafts can linger in other open tabs.

**Notifications and unread.** None. Typing does not mark anything read; an agent with a draft is not marked in the list.

**Slack, the command line and Pi.** None of them reads or writes these drafts. Slack and the CLI have no chips: a quote or a path has to be typed. Pi has its own editor and mentions ([interfaces/pi-plugin.md](../interfaces/pi-plugin.md)).

**Phone and desktop.** Differences: Enter (new line with touch, send with a pointer); the footer under the box (wide only); line comments landing out of sight (narrow); chips removable only by backspace (worse without a hardware keyboard); the 12-line maximum effectively halves with the on-screen keyboard open.

**Keyboard and assistive technology.** The box is a `textbox`, multiline, labelled with the placeholder's words. "Attach files", "Send" and "Stop" are labelled buttons; when Send and Stop swap, the new one takes over the focus the old one had. An uploading chip announces "Uploading *name*". The `@` and `/` lists are listboxes named "Files" and "Commands" with a live status. Removing a chip is announced ("Removed *label*"). The failure notice is an alert.

## Edge cases

- **A box holding only chips.** Sendable. A file alone sends its name as the whole text.
- **The same file attached twice.** Two chips, two uploads, two files.
- **A very long paste.** Goes in as text; the box scrolls inside itself after 12 lines. A draft over 200,000 characters is refused by the Worker (silently; it stays in the tab only).
- **`@` in an agent that was never started in a repository, on a cold sandbox.** The first `@` starts the machine; "Opening the agent's machine…" can stay for many seconds.
- **`/` then Escape then Enter.** Sends "/ren" to the agent as a message.
- **Quote of a very long answer.** The chip shows 80 characters; the draft and the sent message carry all of it, each line prefixed.
- **A line comment whose file changed.** The sent words say "which has changed since".
- **Stop returning a message that had chips.** The box gets its flattened text: quotes as `>` lines, paths in backticks, **attached files as bare names with the attachment gone** (seen; see [sending](sending.md#stop)).
- **A suggested reply pressed while a draft exists.** Cannot happen: the next steps are hidden while the box holds anything.
- **Two tabs, both typing.** Each save overwrites the other on the Worker if its clock is later; each open box keeps its own text; the next box to open gets whichever was saved last.

## Open questions and verification

Seen in the offline Worker (real Worker, stand-in model) at 1440×900: placeholder; Send greyed when empty; Enter, Shift+Enter, Ctrl+Enter; growth to 12 lines and the 40 % cap; attaching by picker (three files, one shrunk and renamed), paste and drop (synthetic events on the box), the uploading chip, Send greyed during upload, the 25 MB refusal, deleting an uploading chip; `/` commands at rest and while working; `@` failing with the no-sandbox message; draft back after reload with file chips; the Worker's copy after about a second; a sent draft staying in a second tab through a reload; sign-out while typing (the Worker's answers replaced by 401 in the page); offline typing and the save on return.

Seen in the preview (invented agents, production build) at 1440×900: `@` list, filter, pick; quote chips; a line-comment chip from Changes and its "Added to your message" note; adoption of a draft in a new tab; an open tab not updating until left and re-entered; placeholders for own, shared-to-prompt, and the read-only words; an archived agent's unchanged box. At 390×844 with touch emulated: Enter as new line, Meta+Enter sending, the caret staying in the box after pressing Send, no footer.

Only read: the on-screen keyboard's effect on layout; a real drag from the desktop; dropping outside the box; the camera on a phone; a real sign-out through Cloudflare Access; drafts over 60,000 and 200,000 characters; a runner's empty `@`; sharing changing under an open box; a picture the browser cannot open.

`main` after `503c472` was looked at (`git diff 503c472 origin/main`): `web/message-box.tsx`, `web/draft.ts`, `web/sending.ts`, `web/suggestions.tsx`, `web/uploads.ts` and `src/drafts.ts` are unchanged; `web/chat.tsx` changed only around the model's "speed" and a new "Awaited" line, not composing.

What looks wrong (each is in [raw/composing.md](../raw/composing.md)):

- A draft sent from one tab or device stays in other open tabs, survives their reload, and comes back everywhere if touched.
- A box with anything in it has no Stop button.
- Typing one character hides every next step, including suggested replies and "Archive".
- Chips can only be removed with Backspace; there is no ✕, and a path chip and a file chip look the same.
- `@` starts the agent's machine on a keystroke, with no time limit and no cancel.
- `/stop` means "Stop it and its agents"; `/archive` and `/stop` run on one Enter with no confirmation; an unmatched `/word` is sent to the agent.
- ⌘/Ctrl+Enter does nothing on a desktop, and is the only key that sends on touch; the comment field in Changes uses the opposite rule to the box.
- "Quote answer" quotes the whole answer and the chip gives no hint of its length; there is no partial quote.
- A line comment added on a phone lands in a box that is not on screen; its "Added to your message" note outlives the chip.
- The owner's own bubble shows raw Markdown for what the chips produced.
- Nothing shows that a draft is saved, unsaved, adopted from another device, or that an upload was abandoned by leaving.
- The 25 MB notice names the file twice.
- A file dropped beside the box is not taken.
- Uploaded files are never removed when their chip or draft is.
- The pointer kind is read once at load.

Verified against tmustier/cloud-agents commit `503c472`
