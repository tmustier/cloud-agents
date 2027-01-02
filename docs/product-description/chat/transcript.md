# The transcript: what a conversation shows

## Summary

A chat is a history plus the current state of work. The history contains things said, steps, attachments, events and interruptions. An unfinished answer, a tool’s running output and unread inputs waiting to be taken are live data. The page can show the last known conversation before it reconnects.

## The simple case

The owner sends a message. The bubble sits on the right. While the agent works, the owner can see interim prose, open the line of steps and read a running command’s last output. When the run ends at the bottom of the chat, earlier work folds away. The final answer and [things made](made-things.md) remain. The answer can have its own folds, distinct from the work fold.

## The interaction, event by event

### What the rows are

Twelve kinds of row exist. The first nine come from entries; the last three are made by joining.

They have three looks. What a person says is a bubble, what the agent answers is large plain text, and all else is one kind of small grey line, in which the name of what it is about is in the colour of the text. A line with more behind it ends in “›” and opens where it stands, with a rule at the left of what others wrote or of the work. A box is for what the owner is to act on or follow: an approval, a question, the plan.

| Row | Comes from | Looks like | Offers |
| --- | --- | --- | --- |
| **Message** | an entry sent to the agent by a person, or by another agent | From a person: a grey rounded bubble on the **right**, at most 88 % of the column. Top to bottom inside it: a small grey name (only when needed, see below); attached pictures, recordings and files; quoted lines (those starting with "> ") as a grey block with a rule at its left; the text as plain text with line breaks kept (no Markdown); at the bottom right a link sign and the time. From another agent: a grey line “Message from *name* ›” with the first two lines of the message under it. It opens to the whole message as Markdown, in the small size, with the link sign and the time. Single-emoji reactions from the agent attach to the bubble or line (`aria-label="The agent reacted with …"`). | "Copy a link to this message"; the time. On a device without hover the link and time are hidden until the bubble is tapped, and hidden again on the next tap. No copy, no quote. |
| **Answer** | each non-empty text part of an entry by the agent | Markdown prose on the left, full width, no bubble. When only other agents asked for it, a small grey “Reply to *name*” above it links to them: the Worker also sends them that answer. It is left out when a person wrote during the same run, or when the start of the run is not loaded. Under it: "Copy answer", "Read answer aloud", "Quote answer", "Copy a link to this message", the time. | Copy puts the Markdown source on the clipboard. Quote inserts a chip into the message box (label: the first 80 characters with `# * \` > \|` and line breaks removed) and moves the cursor there. The link is `<origin>/a/<agent>#m<entry>-<part>`. |
| **Thought** | each non-empty thinking part | Only ever inside a line of steps: its first words in italics (or "Thinking…" while being written), opening to the whole thought in grey. Thoughts that follow each other share a line. | Nothing. No time. |
| **Call** | a tool call, joined with its result and with what is live about it | One line: a chevron coloured by how it ended, what it came to or what it did, the command or file in monospace, a note. See "A call's line". | Opens to arguments and output, or a diff; "Show all" when shortened. No copy, no link, no clock time. |
| **Picture** | an image part in an entry by the agent | A picture in the grid, as in [made-things.md](made-things.md). Rare: models return text. | Opens the viewer. |
| **Error** | an entry by the agent that failed | An error line: muted after recovery, retry colour while retrying, red at failure. Repeated failures can show the attempt count and interval. If the provider's text contains `"message": "…"`, only that message shows ("Overloaded"); otherwise the raw text. | Nothing. No time. |
| **Marker** | a summary or a reset entry | A grey line "Compacted from *N* tokens ›" (or "Compacted ›") or "New context ›", opening to the summary's text as Markdown. | Time if supplied. |
| **Report** | a child agent's result | A grey line "*Kid one* finished ›" or "*Kid two* ended without an answer ›", the name linked to the child. Opens to the child's last answer as Markdown, or for the second form to the reason in plain words ("failed: The model's provider is overloaded"). | The link to the child. No time, no copy, no quote, no link to itself. |
| **Event** | news from GitHub or Cloudflare, a schedule coming due, a watchdog note or “Run: Stopped” | A grey line "*source*: *first line*" and the time at its right. The source is a link "weather-app#41" (or "repo@abc1234" for a commit) when the news is about a GitHub address, otherwise the word "Cloudflare", "Schedule" or "Watchdog". With one line it is plain text that wraps. With more, the line is a fold ending in "›" that opens to the rest as Markdown; its first line wraps when open. News from a watch is reworded for the reader: “You are no longer watching it”, meant for the agent, is left out, and a commit without checks says “No checks started within 10 minutes, so the agent stopped waiting for them”. | The link to GitHub (new tab). The time. No copy, no link to itself. |
| **Steps** | every run of thoughts and calls between two other rows | A line for each step once opened, and one grey line that sums them up before. See "The line of steps". | |
| **Made** | the calls in one line of steps, or in a whole folded turn | Pairs, pictures, files, maps, live pages and started agents; see [made-things.md](made-things.md). | |
| **Turn** | the work between two things that were said, once folded | One grey line "Worked for *span* ›" that opens. See "Folding". | |

The reader’s own messages need no name. The other person’s name appears even when they are the only author, once the page knows who the reader is. Agent messages link to their sender when identified. A recorded answer can show the question and the answer with “Change” to start a correction in the box. A withdrawn message names its original sender, retains files and does not reach the model. Pressing an attachment or link in a bubble does not toggle its controls.

**Answers that hand work back.** An ordinary answer is Markdown. When the answer includes recognised headings or bold labels, the page separates the result and questions, “Chose for you” and “Left open”, followed by any work tracks. “Change” beside a choice quotes that part for editing. “Checked” and “Not checked” sit behind a line; later detail folds under its section names or “More”, except a part that asks something or names what is not done yet, such as “Next” or “Still to do”. Answers with reference-style links are left intact. Copy and Quote work on the source answer, including folded content. “Read answer aloud” uses the browser’s speech controls; “Stop reading” stops playback, not the agent.

**Agent mentions in prose.** In rendered answers, agent IDs (full UUIDs or 8-character prefixes) appearing in prose, inline code or `/a/<id>` links are recognised and turned into clickable agent chips showing that agent’s name and status without altering Markdown links or code blocks (`web/agent-mentions.tsx`). Links pointing to local files on the agent’s machine render as plain text with the tooltip `"A file on the agent’s own machine"`.

Source: `web/chat-rows.tsx` (`ChatRow`, `Said`, `AnswerRow`, `HandBackAnswer`), `web/agent-mentions.tsx`, `clients/pi-roam/shared/hand-back.ts`, `web/read-aloud.tsx`, `clients/pi-roam/shared/chat-model.ts`, `web/chat.tsx`.

### A call's eight statuses

A call row is built from up to three sources: the call in the agent's entry, its result in a later entry, and a "live tool" in the live object. The status is whichever of these exists.

```mermaid
stateDiagram-v2
    [*] --> writing : the model is writing the call (it is in the answer being written, not in an entry yet)
    writing --> pending : the entry with the call is committed, a live tool exists and has not begun
    pending --> running : the tool begins
    running --> parked : the tool sleeps until an approval, a child agent or a timer
    parked --> running : what it waited for arrives
    running --> done : a result entry arrives, not an error
    running --> failed : a result entry arrives, marked as an error
    running --> stopped : a result entry arrives whose text ends "[error] Tool <name> was aborted"
    parked --> stopped : the same
    pending --> failed_by_default : there is neither a result nor a live tool
    running --> failed_by_default : the same
    parked --> failed_by_default : the same
    failed_by_default --> running : a live tool appears (the live link answers)
```

| Status | The line | Note at the right of the gist |
| --- | --- | --- |
| writing | present-tense verb: "**Running** `npm run test:e2e`" | none |
| pending | present-tense verb, identical to running | none |
| running | present-tense verb | none; when it is the line of steps' current call, the last six lines of its output show in a grey box under the line |
| parked | **past**-tense verb or the tool's name: "**agent_start** `Echo this slowly…`" | "waiting" in grey, also on the summary when it is the current call |
| done | past-tense verb, or what it came to | see "A call's line" |
| failed | past-tense verb, or what it came to | why in red: "exit 1", "timeout 600s", the first words of an error; "no matches" in grey, which is no failure |
| declined | past-tense verb | "not approved" in grey |
| stopped | past-tense verb | "stopped" in grey |

**A call's line** follows [Traceline](https://github.com/tmustier/pine-of-glass/tree/main/extensions/pi-traceline), whose `pi-traceline/facts` and `pi-traceline/command` read commands and results. From the left:

- What a shell command provably did, such as “Pushed main · opened PR #41” or “Failed 2 of 95 tests”. Then what the agent said that it does, and the command with `cd` and the like left out. What has no room is left out from the right. In an opened line, a pull request or commit named there is a link.
- A file by its name, with its folder in grey and “+4 −2” for an edit or “18 lines” for a new file.
- For other tools a usual name (“Searched transcripts”, “Linear save issue”) and the *gist*.
- At the right the time from 10 s and the size of the result from 1,000 characters (“8.1k ch”, amber from 10,000 and red from 50,000, as a large result fills the model’s context).

Reads of files in one folder that follow each other share a line, as do identical calls (“×3”).

The *gist* is the first line only of the first of these arguments that exists: `command`, `path`, `file_path`, `url`, `query`, `task`; otherwise of the call's first argument, with a list written out.

Opened, a call shows its command or file in colours, other short arguments as rows with their names, long ones in a grey box, then the output, with JSON indented. A call that returned a patch (an edit) shows the diff, and its output only if it failed. What Pi reports after an output, such as “Command exited with code 1”, stands apart from it.

**What comes with the chat.** A chat brings a line for each step: texts of up to 300 characters and the facts that the line shows, read by the Worker from the whole result (`src/step-facts.ts`). Longer thoughts, arguments, outputs and patches are read from `/agents/:id/entries?ids=…` as their line comes into view in an opened trace, or as a finger lands on it, many in one request (`web/step-details.ts`). So a typical chat of 50 entries takes 12 KB instead of 73 KB. The page asks for this with `?steps=brief`; without it, as for Pi and the command line, `/stream`, `/snapshot` and `/entries` answer as they always did. While a step hasn’t arrived its line says “Loading…”; if that fails, it says why and offers “Try again”.

**Shortened text.** For a tool argument, output or patch longer than 8,000 characters, the Worker sends the first 4,000, a line “… *N* characters left out …”, then the last 4,000 (agent default in `src/timeline-view.ts`). “Show all” appears inside an opened call only when something on display was shortened. A long argument on another call, or output hidden by a successful edit’s diff, does not count. Pressing fetches the entries needed by this call. “Show less” returns to the shorter view without a request. A failed fetch leaves the short text and a notice. Expanding arguments does not freeze running output: live text can still change. If the finished result arrives shortened, “Show all” can fetch that too. The temporary live tail itself cannot be expanded. Messages and answers are not shortened this way.

The tab keeps last known tool statuses, failure and queue, but not the unfinished text or output. A call with neither a result nor a known status still defaults to failed; this is not proof the tool returned an error.

Source: `clients/pi-roam/shared/chat-model.ts` (`callRow`, `expandedCall`, `ABORTED`, `gist`, `isGoing`), `web/step-words.tsx`, `web/steps.tsx` (`CallNote`, `CallDetails`), `web/trace.ts`, `web/step-details.ts`, `src/step-facts.ts`, `src/timeline-view.ts` (`BRIEF_TEXT`, `MAX_TEXT`, `shorten`, `toLiveTool`), `web/kept.ts` (`keep`), `web/diff.tsx`.

### The line of steps and compaction

Consecutive calls and thoughts between two things said fold to one line, which says what they came to, such as “Opened PR #41 · ran 5 commands”. It opens to a line for each step. A single finished step appears alone. Inside an opened “Worked for…” all steps show as lines at once. During work the newest three lines show below the one that sums up the rest (agent default). There a running tool takes precedence over one waiting, then over a pending one. A parked call says “waiting”. A running call can show the last six lines of output, an elapsed clock after five seconds and a silence message after a minute. An opened call shows the captured output, not an interactive terminal.

When nothing is being executed the page can say “Working…” or “Compacting the conversation…” (with a dedicated compacting cloud pose) instead of naming the last completed step. If compaction fails, the chat shows `"Couldn’t compact the conversation: <reason>"` until the next compaction or run clears it.

### Folding

Each message, report or event begins a visible section. The first loaded entry may be only part of one. These boundaries are not run IDs: a watchdog or steer can break up one run. The text parts of the final reply usually stay visible. So does what the agent wrote at length on the way, which is anything of more than one paragraph: an answer, a draft or a report. It stands where it was written, with the work before and after it folded apart. Earlier one-paragraph notes and steps lie under a fold, and so does an answer of any length that a second reader sent back: its line then ends in “sent back once”, and opens to that answer and to what the reader missed in it. A section ending in calls, thoughts, a failed reply or an empty reply folds the work rather than presenting a progress sentence as the answer. A final provider error stays visible outside that fold. The things it made are gathered just below the fold. “Run: Stopped” remains as its own timestamped event; a partial answer may still be present.

“Worked for” measures from the waking entry to the last answer timestamp when a second or more separates them. It includes waiting time. A shorter or untimed section summarises actions instead, e.g. “Ran 2 commands”. What the work came to, such as “opened PR #41”, and a count of failed calls are appended. A call its owner did not approve is no failure: it says “not approved”, and what they wrote on its card stands in the chat as their message. The outside line opens the work; each nested call or thought can open separately.

Source: `clients/pi-roam/shared/chat-model.ts` (`withSteps`, `withTurns`, `folded`, `didOf`), `web/chat-rows.tsx` (`workedFor`), `web/steps.tsx` (`StepsRow`, `Trace`, `Elapsed`, `Silence`).

### When the newest turn is open

```mermaid
stateDiagram-v2
    [*] --> Saved: last view available
    Saved --> Following: snapshot
    [*] --> Following: first snapshot
    Following --> AtStart: an answer outgrows the screen
    AtStart --> Following: go to the end
    AtStart --> Reading: scroll
    Following --> Reading: scroll away
    Reading --> Following: return to end
    Following --> Folded: work ends
    Reading --> StillOpen: work ends away from end
    StillOpen --> Folded: return to end
    Folded --> Following: new run
    Following --> Saved: stream lost
```

### Starting

Opening an agent can paint a saved chat or an initial page snapshot. A saved chat still awaiting a current feed after two seconds says “Reconnecting…”, beside a small cloud that gets shocks from two bolts. With no saved chat, the agent’s name and state stand in for it under a cloud that looks at the pointer and hops when poked; the message box works meanwhile. Where the last exchange fits, the chat opens at its end. Where it doesn't, it opens at the start of the last answer, read or not, under the message that asked for it, or the news that woke the agent; of a message too long for that, the last lines show. “Scroll to the end” is there for the rest. Someone who left the chat at its end less than ten minutes ago (`openedAgainMs` in `web/habits/`), or in the middle of it, finds it as they left it, unless something new was said. An agent at work opens at the end. A question or approval can take priority. A specific message link takes precedence over both. An unknown agent address shows “no such agent” instead of a usable composer once the refusal arrives.

### Ending at once

Opening an answer, fold, picture or child link does not prompt the agent. A loaded, current, settled end in view can mark a chat read. Pending messages, work in progress, a link jump or an out-of-date view can delay this.

### Becoming a run

See [sending](sending.md). A local “Sending…” bubble is not yet confirmed. A queued message is drawn as it will be once taken, with “Queued” or what else it waits for beside its sender: a person’s as a bubble, another agent’s as a block on the left, a child’s report as “*Kid one* finished · Queued ›”, news as an event. Once the agent takes the message it is a history entry. Text being written does not yet have the completed answer’s buttons.

### While the agent works

The newest turn opens. New rows and size changes follow the end while the reader stays within 60 px of it, until the answer being written outgrows the screen: the page then stays at its start, with the message above it, and the answer goes on below (`web/exchange.ts`). So an answer that comes while the phone is away is read from its start too. Going to the end follows it again. Scrolling farther away stops following and offers “Scroll to the end”; an upward scroll is preserved even if a new layout lands ahead of its scroll event. What is pressed to open it, such as a step, stays where it is while it grows below, and the end is followed again once the reader goes there. A retry replaces ordinary work status with “Trying again…” or a countdown and can offer “Try now”; the stale retry hint clears as soon as the live run settles. A provider error containing a JSON message can be reduced to its message. An agent can wait on an approval or a child without writing.

### When it ends

Near the end, the work folds and the page tries to keep the answer at the same height. Away from the end, the newest turn stays open until the reader returns. A failed run can show “The run ended:” and “Try again”. A stopped one can have a partial answer and withdrawn bubbles.

- **Silent `NO_REPLY`:** an agent that replies only `NO_REPLY` (ignoring surrounding whitespace) contributes no visible answer, and while streaming, partial prefixes of `NO_REPLY` are suppressed so they do not flash on screen. A line of status before it, after news woke the agent, is dropped as the message is kept.
- **Reactions:** an agent that says only a single emoji reacts instead of posting an answer below. The emoji sits on the corner of the message it answers (between steps or at the end of a turn), deduplicating repeated identical emojis. After news or a child’s report it stays an ordinary answer.

The history is not erased by archiving.

Source: `web/chat.tsx`, `web/hooks.ts` (`useTimeline`, `useSeen`), `web/kept.ts`, `web/settled.ts`, `src/timeline-view.ts`, `src/agent.ts`.

### Earlier messages and cut-off turns

"Show earlier messages" loads the 50 entries before the oldest loaded one and keeps the view where it was (the distance from the end is restored after the rows are added). The button is disabled while any action of this chat is in flight, and stays for as long as older entries exist. There is no count of how many remain and no way to jump to the start.

A page boundary falls wherever the 50th entry is, usually inside a turn. The top of the loaded part then starts with a cut-off turn: a fold with a counting title and no message above it. Opening a cut-off turn fold can load the skipped earlier steps directly (`earlierSteps`); loading the full page before it redraws the turn whole under its “Worked for…” title.

Loaded history is kept while the chat is in the tab's memory. If the live link drops and reconnects after more than a window of new entries, the page keeps only the new snapshot and the earlier loaded pages are dropped.

### Links to a message

“Copy a link to this message” copies `/a/<agent>#m<entry>` or `#m<entry>-<part>` appended to the agent’s address for an answer part. Following it loads older pages if needed, opens an enclosing turn, centres and outlines the row. The outline follows the address. If the target cannot be shown the page goes to the end and says “That message isn’t available.” Steps and most non-speaking rows have no such link.

### Time stamps

Messages, answers, events and dated context markers show local time. A prior date includes the day; hovering exposes the full date and time, including the year. With a touch screen, tap the message or answer to reveal the time, then tap the time itself for those details. Steps show durations, not clock times. Reports have no time control.

Source: `web/chat.tsx`, `web/chat-rows.tsx` (`Clock`, `LinkButton`, `Fold`), `web/hooks.ts` (`useTarget`), `src/agent.ts` (`timelinePage`).

### Markdown

Answers, opened reports, opened events and markers are drawn as Markdown with single line breaks kept. So are messages from other agents. Messages from people are not: their text is shown as typed.

- Headings are large: a `#` heading in an answer is far bigger than the chat's title.
- Bold, italic, strikethrough, inline code (grey box), ordered and bulleted lists, task lists (drawn as checkboxes), block quotes (a large quotation mark at the left).
- Code blocks: grey box, monospace, not syntax-highlighted, long lines scroll sideways inside the block. A copy button sits in the block's top right corner.
- Tables: header in bold, rules between rows. A table wider than the column scrolls sideways.
- Links and bare web addresses are links. **Pictures written in Markdown are not shown**: `![a picture](https://…)` becomes a link with the picture's description as its words.
- Raw HTML is shown as text (`<details><summary>…`). Formulas are shown as inline code (`a^2+b^2`); no diagrams are drawn.

Source: `web/chat-rows.tsx` (`Answer`, `Clock`), `web/agent-mentions.tsx`, `@earendil-works/elanor-markdown`, `web/main.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | One chat on narrow screens; list beside chat on wide ones. | Columns and wrapping follow width; touch can hide the action strip until tapped. |
| Agent’s state | Working opens the newest turn. Waiting, failure, Stop and archive retain history. | Ending away from the end defers folding. |
| Whose agent | Read access omits quote and correction actions. | Access and author names depend on the current workspace and list. |
| Kind | Same history for parent, child, runner and sandbox. | Child links and reports can arrive later. |
| Keys held | Tab reaches controls; Enter opens a focused fold. | A command typed into the box is distinct from a transcript action. |

## Cancel and interrupt

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Old history is unchanged. | Partial text can remain, followed by a stop event and withdrawals. |
| Another message | A bubble may be local. | A steer can begin another visible section. |
| Leave the chat | Returning can show a saved view first. | Work goes on. The page need not keep open folds. |
| Agent finishes, asks or fails | History can change while being read. | Work folds near the end; a card, answer or failure can appear. |
| Approval or another question | A card is separate from the history. | A parked tool can wait indefinitely for an answer or until its own timeout. |
| External wake | A new event or report appears. | A visible section may end mid-run. |
| Reload | The tab can restore recent entries. | The new snapshot fills in live data. |
| Hidden or closed | Returning can reopen the feed. | A tab cannot show events received after it closed until it reconnects. |
| Network loss | Saved state is not marked seen as current. | The page says “Reconnecting…” two seconds after it detects the loss. It checks a silent link every five seconds against 45 seconds of silence. |
| Sign-in expires | The notice offers sign-in. | A late answer can be visible only after signing in again. |
| Other device or member | Local folds and scroll position are independent. | New messages and queue state are shared. |
| Target changes | Rename or archive preserves the address. | Stopping or machine replacement does not erase earlier entries. |
| Window changes | Wrapping can change the height. | Near the end, resizing follows the new bottom. |

## Interactions with other systems

**Access and sharing.** Names come from the workspace and agent list; otherwise the stored author can appear.

**What is kept, and where.** The Worker keeps entries. The page keeps up to 30 chats in memory and can save six recent chats in tab storage, skipping oversized ones. Open folds are local.

**Parents and children.** A report opens the child’s result. Its name opens the child’s chat.

**Archived agents.** Earlier entries stay visible. Sending can restore an agent.

**Offline and reconnection.** A saved view has no unfinished text or running output. A new snapshot replaces stale live data. If the list cannot refresh, its notice distinguishes an offline browser and can say when it last refreshed.

**Other devices and members.** Stops and withdrawals recorded on the Worker are not tied to the pressing device.

**Notifications and unread.** A visible settled end, not merely loading a stale conversation, can mark it seen.

**Slack, the command line and Pi.** The page’s folds are not part of the agent’s answer. Pi shares the row model; other surfaces have their own renderings.

**Phone and desktop.** A narrow viewport and a coarse pointer are different conditions. A narrow browser with a mouse can still show the hover controls.

**Keyboard and assistive technology.** Folds have summaries; action buttons have labels. Browser find is not a search of unloaded history. Palette search can return message links.

## Edge cases

The 50-entry boundary can split a turn. A missing live tool and missing result can look like failure. A time-based heading measures wall time, not CPU use. A long user message is not folded by length.
