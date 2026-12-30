# Composing a message

What the message box holds before the press: text, the five kinds of chip, attachments, `@` and `/`, and the draft that keeps it all. What happens from the press on is in [sending.md](sending.md). The row of buttons above the box is in [next-steps.md](next-steps.md). The new-agent screen uses the same box with different words; what differs is noted here and described in [start/new-agent.md](../start/new-agent.md).

Words in *italics* are in the [glossary](../glossary.md) or in [raw/composing-glossary.md](../raw/composing-glossary.md).

## Summary

The message box is a rounded field at the bottom of the chat: a "+" button ("Attach files") on the left, the text in the middle, voice controls and Send (an up arrow) to the right. While the agent works, Stop (a square) sits before the microphone, even while typing. Its placeholder is "Message this agent", or "Message *Name*’s agent" on an agent shared to prompt; an agent shared to read has no box, only the words "Read-only. This is *Name*’s agent, shared with the workspace to read." On a wide page the model and thinking pickers and the context and cost figures sit under it; on a narrow page nothing does.

The box holds plain text and *chips*. A chip is a small token that stands in the text where the caret was: an attached file, a file of the agent's picked with `@`, a whole answer quoted with "Quote answer", a comment on a changed line from Changes, or an answer picked on a live page or map. The chip’s words become plain text. Uploaded files travel separately by ID.

Whatever is in the box is a *draft*. It is kept per agent, in the tab at once and on the Worker 0.7 s after the last change, so it survives a reload and follows the owner to another device. Each agent and the new-agent screen have their own drafts. Competing edits can leave more than one saved copy.

Once the words no longer fit on one line beside the buttons, the text takes the full width and the controls move underneath. The box grows to 12 lines (or 40 % of the window's height if that is less), then scrolls inside itself. Shorten the text to fit beside the controls and they return to one line (`web/roomy.ts`).

## The simple case

The owner opens "Rain alerts". The box is empty and says "Message this agent"; on a desktop the Send button is greyed; on touch the phone button occupies its place. They press in the box and type "Use the hourly forecast instead". The Send button turns solid. After 0.7 s without typing the draft is on the Worker (nothing shows this).

They press "+" and pick `forecast.png`. A chip with a small picture, "Photo" and a × appears at the caret, with a thin line under it that fills as the upload goes. Send stays solid: pressed now, the message goes once the picture is there.

They close the tab, open the page on their phone and open "Rain alerts": the box holds the same text and the same chip.

They press Send. From here see [sending.md](sending.md).

## The interaction, event by event

The "turn" here is one draft: from the first character to the press (or to its being cleared). No agent run happens inside it; the five slots are the phases of the draft.

```mermaid
stateDiagram-v2
    [*] --> empty
    empty --> written : type, paste, drop, attach, @ pick, Quote answer, a line comment, a suggested reply to edit, dictation or a choice in a live page
    written --> written : edit (kept in the tab at once)
    written --> uploading : a file is attached
    uploading --> written : every file has arrived (chip loses its line)
    uploading --> written : a file fails (its chip offers Retry, "name: why" above the box)
    uploading --> written : the chip is deleted (its upload is abandoned)
    written --> saved : 0.7 s without a change, or the page is hidden
    saved --> written : edit
    saved --> adopted_elsewhere : another tab or device opens this agent's box untouched
    written --> empty : everything deleted (the Worker records the clearing 0.7 s later)
    saved --> empty : everything deleted
    written --> leaving : Send (see sending.md)
    saved --> leaving : Send
    leaving --> empty : the Worker took the message and forgot the draft
    leaving --> written : sending failed: the text is back, before anything typed since
```

### Starting

Opening a chat does not put the caret in the box (the new-agent screen does). The box starts with this tab’s copy. On opening, focus and a change of the latest message receipt, an untouched box can take a saved revision from the Worker. An unsaved edit stays in place.

Things that put content in the box without typing:

| Source | What appears | Caret |
| --- | --- | --- |
| "+" ("Attach files"), the system file picker, several files at once | one file chip per file, at the caret | stays |
| Pasting files or pictures while the caret is in the box | the same | stays |
| Dropping files anywhere on the page | the same | stays |
| `@` at the start of a word, then picking a file | a chip with the file's name | after the chip |
| "Quote answer" (the ↩ under an answer) | a chip in quotation marks with the first 80 characters of the answer | moved into the box |
| "Add to message" on a line in Changes | a chip "*file*:*line* *comment*", cut at 80 characters | not moved |
| A suggested reply other than "Yes"/"No" ([next-steps](next-steps.md)) | its text | moved into the box |
| "Finish" after dictation or recording | editable text, or a WAV attachment on Astra | in the box |
| Picking in a live page or map | the page’s answer chip, replacing its previous one | no typing needed |
| "Change" under a recorded answer | “Not ‘…’ to ‘…’, but:” for the owner to complete | moved into the box |
| A send that failed | its text and chips, before anything typed since, with a blank line between | not moved |
| A reload during a send | missing messages only, once the chat can be compared with the tab | not moved |

### Ending at once

A blank message does not send. Closing a suggestion list is not sending. Deleting a chip removes that part of the draft, not a file already uploaded. Stop does not write in the box.

### Becoming a run

Typing is local. A draft save and an upload are network requests, not runs. [Sending](sending.md) hands the message to the agent; dictation and live calls differ here.

### While the agent works

A second draft can be started immediately. Send steers by default. Hold it, right-click or use Alt+Enter on desktop for "Queue after this run". Stop remains available with a draft.

### When it ends

Sending clears the box. On a failed send the original parts go back ahead of later typing, unless the page has seen the message arrive. The next draft survives the agent finishing, failing or being stopped.

Source: `web/message-box.tsx`, `web/chat.tsx`, `web/draft.ts`, `web/live-answers.ts`.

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

### Dictation, recordings and calls

The microphone and phone are different ways to speak:

- **"Dictate message"** asks for microphone access, shows "Recording", interim words when available, "Cancel" and "Finish". Finishing inserts text at the caret. If streaming transcription is unavailable the browser sends recorded chunks for transcription. The owner edits and sends the result.
- **"Record voice message"** appears instead for GPT-6.3 Astra. Finishing uploads a WAV as a file chip. Its label is not inserted into the message text. With no other words, the text is "Listen to the attached voice message." Switching away from Astra blocks Send until the chip is removed or the model switched back. Over 25 MB (8 min 40 sec) is refused. Where the recording could be recovered, "Save recording" and "Discard" are offered after failure.
- **Tap the phone in chat** to speak with the agent. The box shows "You" and "Agent" captions, listening and speaking status, mute, "End" and, if needed, "Enable sound". Pressing the speaking orb interrupts playback. Completed speech goes to the agent without a separate press of Send; this is not text being appended to the draft.
- **Hold the phone for 450 ms or Shift-click** for Codex Live. Its captions say "You" and "Codex". Codex can pass tasks to the agent and hear progress and answers back. "Hang up" ends the call. On the new-agent screen a tap starts this kind of call directly; it can carry into the chat it starts. Navigating elsewhere or leaving the page ends it. In the touch layout a draft or the Stop button hides the phone.

Recording disables Send; cancelling it leaves existing words alone. A failed microphone request is not a sent message. See [sending](sending.md) for which of the spoken paths can steer.

Source: `web/voice.tsx`, `web/voice/speech-session.ts`, `web/voice-replies.ts`, `web/live-call.ts`, `web/dictation.ts`, `web/record.ts`, `web/page.css`.

### Attaching files

Three ways in: the "+" button (label "Attach files"; the system picker, any type, several at once; on a phone the system offers camera and photo library), pasting, and dropping anywhere on the page. While files are over it, "Drop to attach" covers the chat they are for.

Each file becomes a chip at once, where the caret is. A picture's has a thumbnail that opens it in the viewer, and the word "Photo"; any other file's, and a picture the browser can't open, has a paperclip and its name. All have a ×, and a line that fills as the upload goes ("Uploading *name*" for a screen reader). Upload starts immediately, all files in parallel, with no time limit ("a phone's connection may be slow"). A message can be sent meanwhile: it shows with its pictures and "Uploading…", and leaves once they have arrived, before any message sent after it. Only a voice recording holds Send back until it is uploaded.

Before upload, a picture is made acceptable to a model in the browser: any picture other than GIF or SVG that is wider or taller than 2,000 px, larger than 3.7 MB, or not PNG, JPEG or WebP is redrawn as a JPEG at quality 0.85, at most 2,000 px on its longer side, and renamed to end in `.jpg`. The chip's label changes to the new name when the upload finishes (seen: `wide.png`, 3000×1000, became `wide.jpg`). A picture the browser cannot open goes as it is.

Limits and failures:

- Larger than 16 MB (after any shrinking): goes up in parts of that size, three at a time. A part whose connection went is sent again by itself, for a minute; **Retry** after that sends only what is missing. There is no limit on its size.
- Network lost: "*name*: Can't reach the server."
- Signed out: "*name*: You're signed out." with a "Sign in" button.
- The chip of a file that failed turns red and offers "Retry". It stays, and holds Send back, until the file is uploaded or the chip removed. The notice is one line for the box, about the first such file.
- A message sent before its file failed comes back to the box, with "Retry" on that chip. If its chat was left, a notice says so.
- There is no limit on the number of files.

Removing an attachment: press its ×, or put the caret after the chip and press Backspace twice. Deleting a chip that is still uploading abandons the upload; after an undo it offers "Retry". Deleting an uploaded chip leaves the file on the Worker; nothing removes it (read: no call is made).

An upload goes on when its chat is left, and its file is in the draft on return. It ends with the page: after a reload, or on another device, the chip says "Not uploaded", to remove or add again.

On an agent shared to prompt, files are stored with the agent's owner, not with the member who attached them.

Seen in the offline Worker at 1440×900: picking three files at once, a pasted file, a dropped file, a 26 MB file refused, deleting an uploading chip. Seen there at 402×874: a slow upload, a send during it, a failure before and after sending, and leaving the chat meanwhile.

Source: `web/message-box.tsx` (`attach`, `onAttach`), `web/file-chip.tsx`, `web/file-drop.ts`, `web/uploads.ts`, `web/api.ts` (`upload`), `src/index.ts` (`uploadFile`, `MAX_UPLOAD_BYTES`), `src/message-images.ts`.

### `@` for the agent's files

Typing `@` at the start of a word (not inside one: `me@example.com` opens nothing; seen) opens a list above the box titled "Files". The first `@` in a chat asks the Worker for the list of files in the agent's workspace, and **that request starts the agent's sandbox if it is asleep**; the list shows "Opening the agent's machine…" until it answers, with no time limit. The list is every file git does not ignore, at most 5,000. It is fetched again each time the `@` list opens.

Typing after `@` filters: files with the typed text in their name first, then files with it elsewhere in their path, at most 30 shown, full paths. "No matching files" when none. Enter, Tab or a click picks; the `@…` text is replaced by a chip labelled with the file's name only (`alerts.test.ts` for `src/alerts.test.ts`), followed by a space.

If the list cannot be read, the reason shows in place of the list (seen in the offline Worker: "This Worker runs without containers, so agents have no sandbox here. An agent on a runner works."). An agent on a runner returns an empty list, so `@` always says "No matching files" there (read). The new-agent screen has no `@` (there is no agent yet).

A path chip looks exactly like an attached-file chip (same paperclip, same shape). Nothing tells the two apart except that one is a file of the owner's and the other a path on the agent's machine.

Seen in the preview at 1440×900: the list ("README.md | src/alerts.ts | src/alerts.test.ts"), filtering, picking with Enter and Tab, the chip.

Source: `web/suggestions.tsx`, `src/agent.ts` (`files`), `src/sandbox.ts` (`listFiles`, `MAX_LISTED`), `src/sharing.ts` (`PROMPTING_READS`).

### Slash commands

`/` as the first character of the box opens a list titled "Commands": the same actions as the ⋯ menu, each as `/name` and its label. Typing narrows by the start of the name. Enter, Tab or a click selects a command and removes the `/…` text. `/` anywhere later in the text is just a slash.

| At rest (seen in the offline Worker) | While the agent is busy |
| --- | --- |
| `/rename` Rename | `/rename` Rename |
| `/share` *the sharing label* (only if the workspace has other members or the agent is shared) | the same |
| `/move` Put in a project / Move to another project | the same |
| `/pin` Pin, or `/unpin` Unpin | the same |
| `/unread` Mark as unread | the same |
| `/usage` Tokens and cost | the same |
| `/compact` Compact the conversation | `/stop` Stop this agent and those it started |
| `/restore` Restore (archived only) | `/restore` if archived |
| `/archive` Archive unless archived | the same, with the busy-family choice |
| `/later` Hide until later… or Show in the list again, for active top-level agents | the same |


On another member's agent the only command is `/usage`. The new-agent screen has none.

The `/stop` action is the family action in the menu, not the square in the composer. The available commands track the menu; see [header and menu](header-and-menu.md) and [shortcuts](../global/palette-and-shortcuts.md) for confirmation and dismissal.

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
| Live answer | full text picked, not the chip’s 60-character summary | the state for restoring the page stays in the draft, not in the message |
| Attached file | a mark where the chip stood: `[Image 1]` for the first picture, `[notes.txt]` for another file | its id in the message's files; the agent is given "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox):" and one line per file; pictures also go to the model directly |
| `@` path | the full path in backticks: `` `src/alerts.test.ts` `` | — |
| Quote | a paragraph of its own: every line of the answer prefixed with `> ` | — |
| Line comment | a paragraph of its own: ``On `src/alerts.ts` line 2 before the change:``, then `> ` and the line's code, a blank line, then the comment. The middle words are "line *N*" for an added or unchanged line, "line *N* before the change" for a removed one, "line *N*, which has changed since" when the file changed after the line was picked | — |

Runs of blank lines are collapsed to one and the whole is trimmed. A message that is only chips is sendable (a quote alone, a non-voice file alone: its mark is the text).

In the owner's own bubble afterwards, quotes and commented code are drawn as quotations, but everything else is the raw text: `**42 tests**` inside a quoted answer shows its asterisks, a path shows its backticks ([picture](../pictures/composing/wide-sent-quote-and-path-show-raw-markdown-in-own-bubble.png)). The file names in the text stay as words; the files show as cards on the bubble ([transcript.md](transcript.md)).

Source: `web/draft.ts` (`toSend`), `web/line-comment.ts` (`lineWords`), `src/protocol.ts` (`formatDeliveredMessage`), `web/chat-rows.tsx` (`Said`, `quotesOf`), `test/web.test.ts` ("sends a comment on a changed line with the line it is about").

### Drafts

A separate set of drafts per agent, plus one set named `new` for the new-agent screen (one for all projects). A draft is the box's content exactly: strings and chips, including uploaded files' ids and quotes' full text, at most 200,000 characters as stored.

| Moment | What happens |
| --- | --- |
| Any change | Written to the tab's storage at once, with an edit ID and the ID of the saved version it started from. |
| 0.7 s without a change | Given to the Worker. An empty box removes only the version it was edited from. |
| The page is hidden, closed, or comes back online | Every draft the Worker lacks is sent at once. A draft over 60,000 characters cannot ride on a closing page and is only sent while the page lives. |
| Saving fails | Silent. Tried again at the next change, hide, or return of the network. |
| Opening a box | The tab’s saved revision is preferred if still available; an untouched box can adopt another. |
| Send | Saving pauses; accepting the message removes just the submitted revision. |
| Signed out | Drafts the Worker has are removed from the tab; drafts it could not be given stay in the tab. The open box keeps what it shows. |
| The tab is closed | The tab's copy is gone. The Worker's stays. |

What the owner experiences:

- **Reload:** the draft is back, chips and uploaded files included (seen). A file still uploading then says "Not uploaded".
- **Another device, or a new tab:** the draft is there on opening the agent, if 0.7 s had passed or the first page had been hidden (seen in the preview with two tabs: "from first tab" appeared in the new tab).
- **Two boxes open:** on focus, on opening and when the latest message receipt changes, an untouched box can adopt a newer draft, including an empty one. An edited box is not overwritten. If two devices change the same revision, the Worker keeps both new versions. Neither device’s clock decides which one wins. “2 drafts saved” and “Switch drafts” appear above the box. Switching saves the current draft first and cycles through the copies. Sending or clearing one leaves the other available with “1 draft saved” and “Open draft”. No automatic merge.
- **Signed out while typing:** the list shows "You're signed out." with "Sign in"; the page does not reload itself while the caret is in a field; the box keeps its text. Sending fails and writes the text back with the same notice inside the box ([picture](../pictures/composing/wide-signed-out-send-text-back-with-sign-in-notice.png)). "Sign in" reloads; the text is back afterwards (seen with a stand-in for the sign-out).
- **A single draft** normally has no save indicator. If a switch cannot save the current draft, the box keeps its text and reports the failure.

Source: `web/draft.ts`, `web/message-box.tsx`, `web/kept.ts`, `src/drafts.ts`, `src/control.ts` (`draftVersion`, `editDraft`, `dropDraft`), `test/drafts.test.ts`.

### The on-screen keyboard on a phone

Read from code, from two recordings of an iPhone, and tried on an iPhone simulator with iOS 27.2, also in a test app that has iOS misreport its keyboard. The emulated phone of the tests has no on-screen keyboard.

- While something is written, the page's height follows the visible area (the visual viewport), so when the keyboard opens the dock with the box sits just above it and the conversation shrinks. The box's 40 % limit is of that shrunken height: with a keyboard open on a phone the box reaches roughly 5 or 6 lines, not 12.
- An iPhone can take its keyboard for one as high as the screen, whether it is open or gone ([WebKit 323322](https://bugs.webkit.org/show_bug.cgi?id=323322) is a like fault). It then says that less than nothing is left (−62 px). With a box focused the page leaves room for the keyboard as high as this phone last measured it, or half of the page before it ever has. With none focused no keyboard counts, so one that has gone, or that another app opened, takes no room.
- iOS moves the whole page to show a box that takes the focus, and to the caret at each key where it takes that to be under the keyboard. The page is laid out above the keyboard by itself, so it would jump there and back. The page is therefore fixed (`#root`), and on an iPhone or iPad a message box or a text field is focused without scrolling, with the caret where it was pressed. Coming back to the app with the box still focused, the page keeps the room that it left for the keyboard for a second, as iOS opens it again a moment later. iOS itself can still scroll the box to the middle then, which the page takes back in 10 to 40 ms (seen in about half of the tries on the simulator). Focusing the box again without scrolling prevents that, but then the keyboard often stays away.
- With the keyboard over the page iOS also lets a finger push all of it, up to the height of the keyboard, when there is nothing to scroll under that finger: the top bar, the card of a new agent, the box itself. It goes on for about a second after the finger lets go, and the page shook as it was put back in every frame. While something is written the page therefore takes such a move from iOS (`holdStill` in `web/keyboard.ts`). What scrolls still scrolls, and what a finger drags still follows it.
- Only other browsers are asked to lay the page out above their keyboard (`interactive-widget`): on an iPhone that left a page of no height, which heard no touch.
- Pressing anything inside the rounded field that is not the text (the "+", Send, Stop, the padding) does not take the caret out of the text, so the keyboard stays up after a send (seen in emulation: the caret was still in the box after pressing Send).
- Opening the new-agent screen from a press focuses a hidden stand-in field during the press so that the keyboard opens, and the real box takes the caret over when the screen has slid in; the stand-in gives up after 2 s. Opening a chat does not open the keyboard.
- Enter on the on-screen keyboard is a new line. The only way to send is the Send button.
- A right swipe can go back from an unfocused box, but not from the box being edited ([navigation](../foundations/navigation.md)).

Source: `web/main.tsx` (`followKeyboard`), `web/keyboard.ts`, `web/hooks.ts` (`go`), `Composer.InputGroup` and `Composer.Prompt` in `elanor-react` (`40dvh`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: no pickers or figures under the box; Changes covers the chat, so line comments land unseen. Wide: pickers and figures under the box; Changes beside the chat. Touch: Enter is a new line, ⌘/Ctrl+Enter sends. Pointer: Enter sends, ⌘/Ctrl+Enter does nothing. | Width change: the footer appears or disappears; the draft and caret stay. The pointer kind is read once at load; plugging in a mouse changes nothing until reload. |
| The agent's state | Working: Stop stays beside the editor; `/` offers `/stop` in place of `/compact`. At rest: Send; next steps show above an empty box. Needs you: the same as at rest; with an approval waiting the chat counts as busy (Stop remains available). Stopped: as at rest. Archived: the same box and placeholder; nothing says the agent is archived; `/restore` is offered. | The controls and the `/` list follow the state live. The draft is untouched. Next steps appear above the box when the run ends and vanish at the first character. |
| Whose agent | Own: everything. Shared to prompt: placeholder "Message *Name*’s agent"; attach, `@`, quote and line comments work; `/` offers only `/usage`; no model pickers. Shared to read: no box; "Read-only. This is *Name*’s agent, shared with the workspace to read." | If sharing changes from prompt to read while a draft is in the box, the box is replaced by the read-only words at the next list read; the draft stays in the tab and on the Worker, unreachable (read). |
| Kind of agent | A child: no difference. On a runner: `@` lists nothing. In no repository: `@` lists whatever is in `/workspace`. | No effect. |
| Keys held | See [Text and keys](#text-and-keys). | No effect. |

## Cancel and interrupt

"Before it becomes a run" is a draft in the box with the agent at rest. "While the agent works" is a draft in the box during a run.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Not offered at rest. | The square stops this run. Family Stop also ends background work. The square puts what you had sent and the agent had not read back in front of the draft, with its files. Withdrawn messages also stay in the chat. |
| Sending another message meanwhile | Sending is the end of composing. What is typed after the press belongs to the next draft. | The same; the message steers. |
| Going elsewhere in the page | The draft stays in the tab and is saved to the Worker within 0.7 s; coming back shows it. An upload in progress goes on. The undo history is lost. | The same. |
| The agent finishes, asks or fails meanwhile | Not applicable (at rest). | The box and caret are untouched. The dock grows by the next-steps row only if the box is empty. A message sent after the end starts a new run instead of steering; nothing marks the change. |
| An approval or another agent's question arrives | A card appears in the conversation or above the list; the box is untouched; the caret stays. | The same; an approval makes the chat busy, so Stop shows. |
| The agent is woken by something else | The agent becomes busy: Stop appears alongside the other controls, and the message will steer. Next steps vanish. The draft is untouched. | No effect. |
| Reload | The draft returns, with chips and uploaded files; an uploading file's chip says "Not uploaded", and the undo history is gone. | The same. |
| The page is hidden or closed and shown again | On hiding, unsaved drafts go to the Worker at once. On focus, an untouched box checks for a newer draft. A closed tab's draft is on the Worker and is adopted by the next tab. | The same. |
| The network is lost | Typing works; saving fails silently and is retried on the next change and when the browser reports the network back. An upload fails: its chip offers "Retry", "*name*: Can't reach the server." `@` shows "Can't reach the server." in its list. | The same. |
| The sign-in runs out | The list shows "You're signed out. Sign in". The page does not reload while the caret is in the box. Saved drafts are dropped from the tab (the Worker has them); unsaved ones stay. The open box keeps its text. Uploads fail with "*name*: You're signed out." | The same. |
| Second device or tab, or another member | An untouched box can adopt another device’s changes. Edits do not merge. Another member has their own drafts for the same agent (drafts are per person). | The same. |
| The target changes underneath | Archived: the box is unchanged; the draft stays; sending restores the agent. Renamed, moved: no effect. Sandbox replaced: `@` lists the restored files. Shared to read: the box is replaced by the read-only words. | Stopped by its parent or from elsewhere: Stop disappears; the draft stays. |
| The window changes | Narrow ↔ wide: the footer under the box appears or goes; content and caret stay. Keyboard opens: the page shrinks to the visible area and the box's maximum height shrinks with it. | The same. |

After any of these the owner is left in the same chat with the box as it was, except: an emptied box (to reach Stop), and a box replaced by read-only words.

## Interactions with other systems

**Access and sharing.** A member with prompt access composes with the same box. Their attachments are stored with the agent's owner. Their drafts are their own. With read access there is no box.

**What is kept, and where.** The draft: this tab (session storage, key `draft/<agent id>`) and the Worker (one row per active revision for this person and agent). Uploaded files: the Worker, from the moment the chip loses its line, whether or not the message is ever sent. The undo history and the "Added to your message" notes: the page's memory. Nothing on the device for good; on start the page moves any draft an earlier release left in the device's lasting storage into the tab and deletes it there.

**Parents and children.** No difference. A child's box composes for the child.

**Archived agents.** The box is the same; see [sending](sending.md#sending-to-an-archived-agent). A draft for an archived agent stays on the Worker.

**Offline and reconnection.** Typing is local and always works. Nothing says the draft is not saved. On reconnection the page tries to save unsaved drafts, not send them as messages.

**Other devices and members.** Drafts follow the owner between devices on opening and refocusing an untouched box.

**Notifications and unread.** None. Typing does not mark anything read; an agent with a draft is not marked in the list.

**Slack, the command line and Pi.** None of them reads or writes these drafts. Slack and the CLI have no chips: a quote or a path has to be typed. Pi has its own editor and mentions ([interfaces/pi-plugin.md](../interfaces/pi-plugin.md)).

**Phone and desktop.** Differences: Enter (new line with touch, send with a pointer); the footer under the box (wide only); line comments landing out of sight (narrow); chips other than files removable only by backspace (worse without a hardware keyboard); the 12-line maximum effectively halves with the on-screen keyboard open.

**Keyboard and assistive technology.** The box is a `textbox`, multiline, labelled with the placeholder's words. "Attach files", "Send" and "Stop" are labelled buttons. An uploading chip announces "Uploading *name*". The `@` and `/` lists are listboxes named "Files" and "Commands" with a live status. Removing a chip is announced ("Removed *label*"). The failure notice is an alert.

## Edge cases

The save limit counts the stored representation, not just visible text. Quotes, files and saved live-page state can push it over the limit. A failed draft save does not remove the tab’s copy. A reload cannot reconstruct audio still being recorded or a file still uploading.

## Open questions and verification

Seen on the offline Worker at 390 and 1440 px: Stop while typing, microphone and phone controls, a draft adopted on first opening a second tab, then cleared in both tabs after sending. On the offline Worker, two Chrome clients at 390 and 1280 px with clocks one day behind and ahead switched between conflicting drafts, sent one and opened the other. Earlier preview pictures show December 26, not the present controls. Voice provider behaviour and hardware keyboards were read from code, not exercised on a physical phone. [Finding decisions](../verdicts/composing.md).

Verified against tmustier/cloud-agents commit `899fe9d`.
