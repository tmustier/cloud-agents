# Made things: what a turn leaves in view

## Summary

When a finished *turn* is folded to "Worked for 2 hours 6 min ›", several kinds of thing the agent produced stay in view between that line and the last answer: **before-and-after pairs**, **pictures its tools returned**, **files it sent**, **live pages and maps**, and **agents it started**. The page calls this one row ("made"). These remain separate from any checks, choices or other parts of the final answer.

The row is not something the agent composes. The page finds these things by reading the turn's tool calls: a finished `send_file` or `ui` call, a finished `send_file` with `before`, any tool result that carried pictures, and any `agent_start` call. The agent's own answer cannot place a picture: a picture written in Markdown shows as a link ([transcript.md](transcript.md#markdown)).

This document also covers what a file attached by a person looks like in their message, the picture viewer that every picture in a chat opens in, and how anything is downloaded. Attaching a file is in [composing.md](composing.md). The line "*N* agents · 1 working" at the very end of a conversation and the list's side of child agents are in [child-agents.md](../list/child-agents.md).

## The simple case

The owner asked for a change to a page. The agent's finished turn reads, top to bottom:

- the owner's message;
- "Worked for 12 minutes ›";
- a caption in medium weight, "The list, with a row open", and under it two pictures side by side with small grey labels "Before" and "After";
- a file card: a document icon, "report.csv" as a link, "5 KB";
- the agent's answer.

The owner presses the "After" picture. The page goes dark and shows the picture alone, fitted to the window, with "After" at the top left and a download arrow and a cross at the top right. The right arrow key shows "Before"; Escape closes. Pressing "report.csv" downloads it under that name.

Example from the December 26 fixture at 1440×900 and 390×844.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> nothing : the turn begins
    nothing --> named_only : an agent_start call is committed (the child is not in the list yet): a bare name
    named_only --> linked_line : the list is read and has the child: mark, name, status line, time
    nothing --> shown_where_made : a send_file call finishes, or a tool result carries pictures (the turn is open: the thing shows right after the line of steps that made it)
    linked_line --> shown_where_made
    shown_where_made --> gathered : the turn folds: everything the turn made becomes one row after "Worked for…"
    gathered --> shown_where_made : the agent is woken with no new row and the turn unfolds again
    gathered --> viewer : a picture is pressed
    shown_where_made --> viewer
    viewer --> gathered : Close, Escape
```

### What is found, and how each looks

| Thing | Found when | Looks like |
| --- | --- | --- |
| **Before and after** | a `send_file` call with `before` has finished (its result ends "Before it: Uploaded file … / Shown before and after: *what*"); also old conversations' `show_change` calls | A caption (the call's `note`, with runs of white space made single spaces), then two halves labelled "Before" and "After" in 13 px grey. Each half is a picture (a button; bordered, corners rounded, at most 480 px high) or a recording. The pair is at most 960 px wide. |
| **Tool pictures** | any tool result that carried pictures: a `read` of an image file, a screenshot a tool returned | A single low strip: each picture scaled to 96 px high (a 1280×800 screenshot is 152×96), in one row that scrolls sideways however many there are. A picture more than 1.875 times as wide as high is cut at its sides to 180 px; a tall one is not cut and becomes a sliver (a 1280×5000 full-page capture would be 25 px wide; from the style sheet, not seen). No caption, no tool name, no time. |
| **Sent pictures** | a finished `send_file` without `before` whose type is `image/…` | A grid of pictures at reading size (one picture: about 290 px wide on a wide page, the column's width on a phone). |
| **Sent recordings** | the same, type `video/…` | A player of the page's own, muted: a still of its first frame with a play button, and while it plays only a line that says how far it is. At most 640 px wide and 480 px high. The still is cut by Cloudflare when the recording is sent, or when one is first looked at (`src/stills.ts`); without one, such as of a WebM, the browser draws the first frame where it does so by itself. |
| **Live page** | HTML sent by the agent | The page itself, sized to its contents. A selection can put a chip in the message box. |
| **Map** | a native map view from `ui` or an older map call | Places, pins and optional photos, filters and routes. A newer version can replace the expanded view with an “Updated below” line. |
| **The desktop** | `ui` with kind `desktop` | The agent’s screen as it was at the call, with its time and the agent’s note. While the agent works, the newest one in sight is live. A press opens the Desktop. A member sees the picture only. |
| **A file of the workspace** | `ui` with kind `file` | Its first 12 lines, or the first of what changed in it, with “Show all *N* lines” under them; Markdown is laid out. What changed opens Files. A newer version with the same id leaves a line, “Updated below”, in place of the old one. |
| **Other sent files** | a sent file of another type, including audio | A card one line high: a document icon, the file's name, which opens it in the page (long names cut with "…"), and the size: "1 KB" at least, whole kilobytes under a megabyte ("5 KB"), then one decimal ("2.4 MB"). |
| **Started agents** | an `agent_start` call exists and is not still being written; not when it failed, unless its failure is a child's report | One agent: one line. Two or more: a fold "Started *N* agents ›" that opens to a line each. A line is the list's row in small: the *mark*, the name (bold if unread), the *status line* in grey, and the time since it last did something (no time while it works); the whole line is a link to the child. Until the child is in the list the line is only the name the agent gave it (or the first 60 characters of its task), with no mark and no link. |

Inside one made row the order is fixed by kind, not by when things were made: every before-and-after pair, then the strip of tool pictures, then sent pictures, sent recordings, other files, maps, desktops and workspace files as they were shown, live pages, then started agents ([picture](../pictures/transcript/wide-made-row-order-strip-pictures-recording-file-agents.png)).

**The shape of a pair.** A pair is laid out by the shape of its pictures: a *strip* (at least three times as wide as high) is always one above the other; *wide* (wider than high) is side by side on a wide page and one above the other on a narrow one; *tall* is always side by side. The shape is unknown until a picture has loaded, and starts as tall; each picture that loads sets it, so the last to load decides. Seen: an 800×600 pair side by side at 1440 px and stacked at 390 px; a 1500×300 pair stacked at both; a 390×844 pair side by side at both.

**Recordings in a pair** play together: starting one starts the other from the same moment, pausing one pauses the other (unless it had ended), and dragging along the line of one moves both. The button in the corner of a paused one opens the browser's own player over the whole screen, with sound. Seen: both at 1.5 s after starting "Before"; both paused at 2.0 s after pausing "After". A recording outside a pair plays alone. All recordings are muted.

**Notes.** A note on a single sent file, picture, recording or live page appears with it, even after the work folds. [A file with its note](../pictures/current/file-note.png), from the offline Worker. A before-and-after pair retains its own joint caption. A tool screenshot does not gain a caption by inference. A file sent to another agent (`toAgent`) shows in the sender's made row like any other; the receiving agent's conversation gets a message bubble from the sender, "Sent file "*name*": *note*", with the file inside it. Nothing is de-duplicated: a file sent twice shows twice.

Source: `clients/pi-roam/chat-model.ts` (`Made`, `madeBy`, `gathered`, `madeRow`, `sentFile`, `sentChange`, `shownChange`, `startedAgent`, `namedFile`, `SENT_BEFORE`), `web/chat-rows.tsx` (`MadeRow`, `Files`, `StartedAgents`, `AgentLines`, `size`, `shotOf`), `web/work-views.tsx`, `src/work-views.ts`, `web/before-after.tsx`, `web/pictures.tsx` (`Pictures`, `PictureStrip`, `Recording`), `web/page.css` (`.made`, `.change`, `.sides`, `.strip`, `.recording`, `.sub`), `src/protocol.ts` (`formatSentFile`, `formatSentBefore`, `parseBefore`), `src/agent.ts` (the `send_file` tool), test "keeps files, pictures and started agents out of the fold".

### Starting

Nothing the owner does starts this. A made row exists because of calls in the conversation; it is recomputed on every draw.

### Ending at once

A turn whose calls produced none of these has no made row. A `send_file` that failed (a missing path, "Say in `note` what the two show.", "Show two pictures or two recordings, not one of each.") makes nothing and shows only as a failed call inside the steps.

### Becoming a run

Not applicable to the row itself: there is no request. The moments that matter are the agent's: a file or pair exists for the page from the instant its `send_file` call has a result; a started agent from the instant the call is committed.

### While the agent works

The newest turn is unfolded, so each made row sits **directly after the line of steps whose calls made it**, between the agent's interim answers. A turn can have several. In the offline Worker a child started with `agent_start` showed first as the bare name "Slow kid", then within the next list read as a linked line with a spinner mark ([picture](../pictures/transcript/wide-parked-on-child-shows-pulsing-dot-no-waiting.png)). While the turn is open the same child is on screen three times: in the call's own line ("**agent_start** `Echo this slowly…`"), in the made row, and in the "*N* agents · 1 working" line at the end of the conversation.

A picture an agent posts as an image in its own entry (rare) shows at reading size where it was said while the turn is open.

### When it ends

When the turn folds, every made row inside it is taken out and joined into **one** row placed after "Worked for…" and before the last answer. Pictures the agent posted in its own entries join the front of the strip (shrinking from reading size to 96 px). Opening the fold afterwards shows the steps and interim answers **without** the made things: the place in the work where each was made is no longer shown, only the call ("**send_file** `/workspace/report.csv`").

If the section ends in a call rather than an answer, the interim prose folds too. The results still stay out.

The row has no heading, no time and no address: it cannot be linked to, and no control copies or quotes it.

## Live pages and maps

**An HTML file sent by the agent** runs in a frame inside the chat. It is not an ordinary download card. It can run its own scripts, not reach the network or storage. The frame reports its height to the chat, up to 8,000 px. An HTML file attached by the reader is still an attachment, not a live page.

A page can offer a sentence and a saved selection. Its sentence appears as an answer chip; the owner can add words, change the selection, remove it or press Send. A new choice replaces only this page’s earlier chip. An empty answer removes it. A saved draft can restore the selection when the page loads again. On Send the page is told its answer was sent, before network confirmation; a returned draft can restore it again after failure. The state is for the page; the agent gets the words. Read-only chats have no answer channel.

> Technical note: the frame uses `pi.answer(text, state)`, `pi.onRestore` and `pi.onSent`. The host checks the frame that sent the message and ignores answers longer than 20,000 characters including serialised state. A page that does not implement restoration cannot redraw its own controls from a restored draft.

**A map** can show places or a day-by-day itinerary. Tap a pin or place, open details or a photo, filter by day and tags where supplied, expand the map, or open the place in Google Maps. When picking is enabled, “Picked” and a count with names follow the selection. Clearing removes the selection. Sending shows “Sent your selection to the agent.” in the map. The map’s picks use the same draft mechanism as a live page. On an updated map the previous version says “Updated below”: “Latest” jumps to the new one, “Show” reveals the old one. Escape returns from a detail to an expanded map or closes the sheet.

Source: `web/chat-rows.tsx` (`MadeRow`), `web/map-view.tsx`, `web/live-page.tsx`, `web/live-answers.ts`, `src/ui-views.ts`, `src/live-page.ts`, `web/draft.ts`.

## The picture viewer

One viewer per chat. From an expanded map, a tap on a [place photo](../pictures/current/place-photo.png) opens the viewer above the map. Closing it returns to the same place and keeps the selection. Any picture (in a person's bubble, a sent picture, a strip picture, either half of a pair) opens it.

- The window goes dark; the picture is fitted to it. Top right: "Download" and "Close". Top left, when there is more than one: "2 of 6", or for a pair the word "Before" or "After".
- It holds only the pictures **that sat together**: the same grid, the same strip, or the two halves of one pair. It does not step from a pair to the next pair or from the strip to a sent picture.
- "Previous image" and "Next image" step through them and wrap around (seen: Next on "After" shows "Before"). Arrow keys do the same (seen). On a 390 px touch page no arrows are visible; the buttons exist for assistive technology. Swiping was not tried.
- Zooming is switched on in the component; not exercised.
- Escape and "Close" close it. It is not in the address, so the browser's Back leaves the chat instead of closing the picture ([navigation](../foundations/navigation.md#addresses)).
- "Download" saves under the picture's description: the file's name for a sent or attached picture, "Before: *what*" or "After: *what*" for a pair, and the bare word "Picture" for every tool picture.

Pictures further along a strip may not have loaded when the viewer opens (they load lazily); the viewer then assumes they have the pressed picture's proportions.

Source: `web/pictures.tsx` (`PictureViewer`, `open`, `Place`), `web/chat.tsx` (`<PictureViewer />`).

## A file attached by a person

In the person's bubble, above the quoted lines and the text, in this order whatever order they were attached in: pictures as a grid, recordings as players, other files as cards (name as a download link, size). A message that is only files is a bubble of only those. Seen: a picture, a recording and "spec with a very long file name that goes on and on and on.pdf" (cut with "…", "2.4 MB") above a quote and a sentence ([picture](../pictures/transcript/narrow-made-things-four-screens-between-fold-and-answer.png), first screen).

A picture also stands small between the words, where its chip was in the message box; not in a message without words. A temporary bubble shows the same, with “Uploading…” and then “Sending…” below. If Stop withdraws it, a “Withdrawn” record keeps the files with the original text and author. It is not a new prompt.

On touch, tapping a picture in a person's bubble opens the viewer without toggling the bubble’s link-and-time line.

> Technical note: a picture a person attaches is also given to the model as an image when it is a PNG, JPEG, GIF or WebP of at most 3.7 MB and 2,000 px a side; otherwise the agent has to read the file with its tools. The bubble looks the same either way.

Source: `web/chat-rows.tsx` (`Brought`, `Files`, `Said`), `src/timeline-view.ts` (`filesOf`, `withoutFiles`, `toQueued`), `web/chat.tsx` (the `queued` bubbles), `src/message-images.ts`.

## Reading a file

A file opens in the page at `/a/<agent>/file/<id>`, with “Back” at the top left. Text, code, Markdown, CSV and JSON are laid out. A PDF shows page under page and gets larger with two fingers or a trackpad; all of one up to 20 MB is fetched while its first pages show, and the parts of a larger one as they are needed. A Word file shows as text with its headings, lists, tables and pictures, without its page layout, headers and footers. A spreadsheet shows each visible sheet as a table with the numbers written as in the file, the first 2,000 rows and 100 columns of it. A zip shows the names and sizes of what is in it. Another kind of file, one that is locked or broken, or a packed one of over 30 MB, shows its name and a button to save it.

A press on a paragraph, row or line, or a selection of words, offers “Comment”. On a page of a PDF without text there, such as a scan or a picture, the comment is about that spot. Comments gather in the message box, each with the file, the place (page, row or heading) and the words it is about, and go out with the message. One can be opened again by pressing its mark in the file, to change or remove it.

## Downloads

| Thing | How it is saved |
| --- | --- |
| A file card (the agent's or a person's) | Press the name, then the button at the top right: “Download”, or the share sheet on an iPhone or iPad. |
| A picture | Open it, then "Download" in the viewer. |
| A recording | Only through the browser's own player menu, over the whole screen. |
| A tool picture | The viewer; the file is called "Picture". |

Files are read from `/api/files/<id>`; for a member reading someone else's agent, by way of that agent. Tool pictures are read from the entry that carried them. Files are never deleted. There is no place that lists every file an agent has sent: a file from an old turn is found by scrolling to that turn (or loading earlier pages until it appears).

Source: `web/api.ts` (`fileUrl`, `imageUrl`), `web/chat-rows.tsx` (`useFileUrl`), [objects.md](../foundations/objects.md#lifetimes).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: *wide* pairs stack; everything is the column's width. A turn with four pairs, six tool pictures, a sent picture, a recording, a file and two agents put 2,394 px, close to three screens at 390×844 (2,284 px at 1440×900), between "Worked for…" and the answer, none of it foldable ([picture](../pictures/transcript/narrow-made-things-four-screens-between-fold-and-answer.png)). Wide: pairs up to 960 px, wider than the 760 px column allows, so they fill the column. | Crossing 860 px re-lays *wide* pairs between side by side and stacked. |
| The agent's state | Working: rows where made, inside the open turn. At rest: one gathered row per turn. Failed or stopped turn: files already sent still show; a started agent shows unless its start call has no result (then it is read as failed and dropped). Archived: unchanged. | See the diagram. |
| Whose agent | Own or shared: the same row. A member's file requests go through the agent. Started agents' lines show the mark as the reader would see it in the list (a member never sees "?" or the unread dot). | No effect. |
| Kind of agent | Only agents with a sandbox or runner can send files from a path; any agent can send text as a file. A child's files stay in the child's conversation; the parent sees the child's report, not its files. | No effect. |
| Keys held | ⌘/Ctrl-click on a started agent's line opens it in a new tab. Arrow keys and Escape in the viewer. Tab reaches each picture button, file link and agent line. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (looking at made things of a finished turn) | While the agent works |
| --- | --- | --- |
| Stop | No effect. | Files sent so far stay. A `send_file` cut off makes nothing. A started child keeps working after a run-only Stop and its line keeps its spinner (seen). An `agent_start` cut off before its result is dropped from the row. |
| Sending another message meanwhile | No effect on existing rows. | If the agent takes it mid-turn, the turn splits ([transcript.md](transcript.md#folding)): things made before the message are gathered into the first half's row. |
| Going elsewhere in the page | The viewer closes; recordings stop. Coming back, pictures load again, except those the page still has in memory (`web/media.ts`): what the first three cards in Focus show is read ahead. | The same. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not applicable. | The turn folds: rows the reader was looking at move and merge into one; a recording that was playing is re-created and stops (inference from the row being re-made; not tried). An open viewer stays open (it is outside the rows). |
| An approval or another agent's question arrives | No effect. | No effect. |
| The agent is woken by something else | A new turn starts below; existing rows do not move. | As "sending another message". |
| Reload | Rows are recomputed from the entries; identical. | The same, once the snapshot arrives. |
| The page is hidden or closed and shown again | No effect. A playing recording keeps playing while hidden (browser behaviour; not tried). | Started agents' lines catch up with the next list read. |
| The network is lost, the server can't be reached, or the stream goes silent | Pictures and recordings not yet loaded show the browser's broken-picture sign with their description; nothing retries them. A pair whose pictures never load stays laid out as *tall*. | The same. Started agents' lines stop updating with the list. |
| The sign-in runs out | File and picture requests fail as above until the page has signed in again. | The same. |
| The same agent is open on a second device or tab, or another member prompts it | Each page has its own viewer and players. | The same. |
| The target changes underneath | A started child renamed: its line shows the new name (the fold title and a bare name do not change). A child archived: still linked, its line as the list has it. Sandbox replaced: sent files are unaffected (they are stored on the Worker, not in the sandbox). | The same. |
| The window changes | Pairs re-lay at 860 px. The viewer refits. | The same. |

## Interactions with other systems

**Access and sharing.** Members see the same made things through the agent. A read-only member cannot put selections in a draft.

**What is kept, and where.** Files: the Worker's file store, for good. Tool pictures: inside the entry that returned them. Which things a turn made: nowhere; it is read from the calls' results each time, using the exact wording of `send_file`'s result ("Uploaded file "…" (… bytes, …). fileId=…"). The viewer, players and open folds: this page's memory.

**Parents and children.** `agent_start` is the only link from a made row to a child. The child is found by a request id derived from the parent and the call, so a child started some other way (by a person, by `agent_send` to a new agent) is not in any made row.

**Archived agents.** Unchanged.

**Offline and reconnection.** No retry of a picture that failed to load.

**Other devices and members.** Viewer state is local. Saved answer chips can restore picks for the same person, not another member.

**Notifications and unread.** A sent file does not notify. The agent is told that `send_file` makes its owner "see it in this conversation" and that a before-and-after pair should be sent "before your last message" ([agent-instructions.md](../interfaces/agent-instructions.md)).

**Slack, the command line and Pi.** Slack gets the last answer's text, not the made things. The CLI prints the calls. Pi shares the row model, not necessarily the page’s interactive renderers.

**Phone and desktop.** One design; pairs stack by shape and width.

**Keyboard and assistive technology.** Pictures are buttons that announce a dialog; a pair's pictures are described "Before: *what*" and "After: *what*"; tool pictures are all described "Picture"; a recording is labelled with its file name or "Before: *what*". The strip is a plain scrolling row with no label.

## Edge cases

- **A picture sent with `send_file` and also read by a tool** shows twice: once in the strip, once at reading size.
- **Every screenshot the agent looked at** during a turn lands in the strip, in call order, whether or not it was meant for the owner. At 96 px high they are too small to tell apart without opening each.
- **A pair of one tall and one wide picture** is laid out by whichever loads last.
- **A mixed pair** (one picture, one recording) is refused by the tool, so it cannot occur in new conversations.
- **An `agent_start` with `wait`** that ends "ended unanswered" is marked as an error, and still counts as a started agent.
- **A started agent with an empty name** is named by the first 60 characters of its task.
- **A conversation loaded from the middle** (earlier pages not loaded): a file whose `send_file` call is on an unloaded page is not shown until that page is loaded.
- **The fold "Started *N* agents"** counts calls; the line at the end of the conversation counts the whole family below (children's children too), so the two numbers differ as soon as a child starts a child of its own (read from `startedWords`; in the fixture both said 2).

## Open questions and verification

The December 26 fixture illustrated pairs, strips, recordings, files and child agents. In the current offline Worker, checked a queued text file at 390 px, stopped while drafting and saw the same file in the withdrawn bubble on both narrow and wide screens. Map update and live-answer rules are from code and tests, not a physical-phone pass. Plain-file descriptions and the order and size of the gathered row remain open; see [finding decisions](../verdicts/transcript.md).

Verified against tmustier/cloud-agents commit `899fe9d`.
