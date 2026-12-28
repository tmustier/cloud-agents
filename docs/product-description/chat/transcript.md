# The transcript: what a conversation shows

## Summary

The middle of the chat screen is the *conversation*: one scrolling column, oldest at the top, at most 760 px wide. The page does not draw *entries* one by one. It turns them into **rows** of twelve kinds, joins the agent's tool calls and thoughts between two things it said into one line of **steps**, and folds every finished *turn* down to three things: the message that woke the agent, what the turn *made*, and its last *answer*, with one grey line between them ("Worked for 2 hours 6 min ›") that opens to show the rest. While the agent is *busy*, its newest turn is shown unfolded and updates live.

Under the rows, in this order, the page adds what is not an entry yet: approval cards, messages still waiting, messages being sent, a status line ("Working…"), a retry line, a failure line, a notice, one line for the agents this agent started, and the chips. The view follows the end while the reader is within 60 px of it.

Everything here is derived on each draw from two things the Worker sends (the entries, and one "live" object) plus the list of agents. Nothing about what is folded, opened or scrolled is kept anywhere but in the page's memory.

This document owns rows, folding, the end-of-conversation lines, scrolling, links to a message, copy and quote, time stamps and Markdown. What a turn leaves in view (files, pictures, before and after, started agents) is in [made-things.md](made-things.md). Sending, "Sending…", queued and steered messages are owned by [sending.md](sending.md); approval cards by [approvals.md](approvals.md); the chips by [watches-schedules-portals.md](watches-schedules-portals.md); the buttons above the message box by [next-steps.md](next-steps.md).

## The simple case

The owner opens "Rain alerts", which finished a while ago. The view is at the end. Reading upward from the bottom they see:

- the agent's last answer as plain prose on the page's background, full width, with a row of small grey controls under it: copy, quote (a reply arrow), a link sign, and the time ("8:30 PM");
- above it a grey line "Worked for 6 minutes ›";
- above that their own message in a grey rounded bubble on the right, with a link sign and the time inside it at the bottom right.

They press "Worked for 6 minutes ›". The chevron turns down and, indented behind a thin vertical rule, the turn's inside shows: "Ran a command, made an edit ›". Pressing that shows two lines, "**Ran** `npm test` 8.1 s ›" and "**Edited** `src/alerts.ts` ›". Pressing the first shows a label "command", the whole command in a grey box, and its output in a second grey box. Pressing the second shows the change as a diff with line numbers, removed lines red, added lines green.

They send "And the tests on Windows?". Their bubble appears at the end (greyed, "Sending…" above the text, then solid). Under it a pulsing green dot and "Working…". Then the dot moves into a line that names what the agent is doing ("● **Running** `npm test`"), with the last six lines of the command's output in a grey box under it. Text the agent writes appears word by word as prose with no controls under it. When the agent stops, everything between the owner's message and the final answer collapses into "Worked for 41 seconds ›", the answer gets its controls and time, and the buttons above the message box return.

Seen in the preview and the offline Worker at 1440×900 and 390×844.

## The interaction, event by event

### What the rows are

Twelve kinds of row exist. The first nine come from entries; the last three are made by joining.

| Row | Comes from | Looks like | Offers |
| --- | --- | --- | --- |
| **Message** | an entry sent to the agent by a person, or by another agent | A grey rounded bubble on the **right**, at most 88 % of the column. Top to bottom inside it: a small grey name (only when needed, see below); attached pictures, recordings and files; quoted lines (those starting with "> ") as a grey block with a rule at its left; the text as plain text with line breaks kept (no Markdown); at the bottom right a link sign and the time. | "Copy a link to this message"; the time. On a device without hover the link and time are hidden until the bubble is tapped, and hidden again on the next tap. No copy, no quote. |
| **Answer** | each non-empty text part of an entry by the agent | Markdown prose on the left, full width, no bubble. Under it: "Copy answer", "Quote answer", "Copy a link to this message", the time. | Copy puts the Markdown source on the clipboard. Quote inserts a chip into the message box (label: the first 80 characters with `# * \` > \|` and line breaks removed) and moves the cursor there. The link is `<origin>/a/<agent>#m<entry>-<part>`. |
| **Thought** | each non-empty thinking part | Only ever inside a line of steps: "Thought ›" (or "Thinking…" while being written), opening to grey plain text with line breaks. | Nothing. No time. |
| **Call** | a tool call, joined with its result and with what is live about it | Only ever inside a line of steps, or alone as one line: a bold verb, the call's *gist* in monospace, a note, a chevron. See "A call's seven statuses". | Opens to arguments and output, or a diff; "Show all of it" when shortened. No copy, no link, no clock time. |
| **Picture** | an image part in an entry by the agent | A picture in the grid, as in [made-things.md](made-things.md). Rare: models return text. | Opens the viewer. |
| **Error** | an entry by the agent that failed | One red line, after whatever text that entry had. If the provider's text contains `"message": "…"`, only that message shows ("Overloaded"); otherwise the raw text. | Nothing. No time. |
| **Marker** | a summary or a reset entry | A grey line "Earlier conversation, summarized ›" or "New context ›", opening to the summary's text as Markdown. | Nothing. No time. |
| **Report** | a child agent's result | A grey line "*Kid one* finished ›" or "*Kid two* ended without an answer ›", the name underlined and linked to the child. Opens to the child's last answer as Markdown, or for the second form to the reason in plain words ("failed: The model's provider is overloaded"). | The link to the child. No time, no copy, no quote, no link to itself. |
| **Event** | news from GitHub or Cloudflare, a schedule coming due, a watchdog note | A grey line "*source*: *first line*" and the time at its right. The source is a link "weather-app#41" (or "repo@abc1234" for a commit) when the news is about a GitHub address, otherwise the word "Cloudflare", "Schedule" or "Watchdog". With one line it is plain text that wraps. With more, the line is a fold ending in "›" that opens to the rest as Markdown; its first line is then cut with "…" where it does not fit. | The link to GitHub (new tab). The time. No copy, no link to itself. |
| **Steps** | every run of thoughts and calls between two other rows | One grey line that opens. See "The line of steps". | |
| **Made** | the calls in one line of steps, or in a whole folded turn | Pictures, files and started agents; see [made-things.md](made-things.md). | |
| **Turn** | everything between a waking row and the last answer after it, once folded | One grey line "Worked for *span* ›" that opens. See "Folding". | |

Who a message's name line names:

- The owner's own messages carry no name, as long as the reader is the only person who wrote in this conversation.
- When two or more people wrote, every person's message would carry their display name, but the reader's own name is left off. So the owner sees "Grace Hopper" on Grace's and nothing on theirs.
- When exactly one person wrote and it is not the reader (a member reading someone's shared agent), that person's messages carry **no name** and look like the reader's own. Seen in the preview: "Why sign-ups dipped in March", Grace's agent read by Ada, shows Grace's request as an unnamed bubble on the right.
- A message from another agent carries that agent's name (looked up in the list by its id; otherwise the name it sent, or the word "agent"), underlined and linked to it. It is otherwise the same grey bubble on the right.

So a person's message, another member's and another agent's are one shape on one side; only a 13 px grey line tells them apart ([picture](../pictures/transcript/wide-events-and-another-agents-message-as-right-bubble.png)).

> Technical note: the Worker puts a routing line `[source=… author=… requester=…]` above every message that is not from the agent's owner, for the model. The page takes it off again for display, and for a person only if the author named in it is the entry's author. A child's result is recognised by its source and by its exact wording ('Child agent "…" (…) finished operation …:'); another agent that writes the same words stays a message (tested: "takes a report only from a child's result").

Source: `clients/pi-roam/chat-model.ts` (`rowsOf`, `Row`, `reportOf`, `newsOf`, `senderOf`, `writtenBy`, `withoutEnvelope`), `web/chat-rows.tsx` (`ChatRow`, `Said`, `Event`, `Fold`, `errorText`, `quotesOf`, `LinkButton`), `web/chat.tsx` (`quote`, `names`, `reader`), `clients/pi-roam/watch-label.ts`, `web/page.css` (`.said`, `.event`, `.fold`, `.acts`), `clients/pi-roam/test/chat-model.test.ts`.

### A call's seven statuses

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
| parked | **past**-tense verb or the tool's name: "**agent_start** `Echo this slowly…`" | "waiting" in grey, only on the call's own line inside the opened steps |
| done | past-tense verb: "**Ran** `npm test`" | the duration when it took a second or more: "8.1 s", "27.0 s" |
| failed | past-tense verb | "failed" in red |
| stopped | past-tense verb | "stopped" in grey |

Verbs exist for four tools only: `bash` Running/Ran, `read` Reading/Read, `edit` Editing/Edited, `write` Writing/Wrote. Every other tool shows its raw name in bold in every status: "**github_watch** `watch`", "**tool_search** `linear issues`", "**send_file** `/workspace/report.csv`", "**superhuman__send_email** …".

The *gist* is the first line only of the first of these arguments that exists: `command`, `path`, `file_path`, `url`, `query`, `task`; otherwise of the call's first argument. A two-line command "npm test⏎npm run check" reads "**Ran** `npm test`". Long gists are cut with "…" on one line.

Opened, a call shows each argument under its name in a grey monospace box (at most half the window high, scrolling inside), then the output in another. A call that returned a patch (an edit) shows only the diff, not its arguments, and its output only if it failed. Tool output is shown exactly as the model got it, including lines such as `<harness>` / `[error] Command exited with code 1` / `</harness>`.

**Shortened text.** The Worker sends at most 8,000 characters of any one tool argument or result: the first 4,000, a line "… *N* characters left out …", and the last 4,000 (agent default, marked in `src/timeline-view.ts`). A call whose entry had anything shortened gets a centred grey button "Show all of it" at the bottom of its opened row. Pressing it fetches the whole entry (and the result's entry), replaces arguments, output and diff with the full text, and removes the button; there is no way back to the short form short of leaving the chat. A failure shows as a red notice in the row. Running tools' live output is shortened the same way with no button. Answers and messages are never shortened.

> Technical note: "failed_by_default" is the same word and colour as a real failure. The page's memory of a chat (see [navigation](../foundations/navigation.md#what-is-kept-and-where)) keeps no live tools, so in a chat shown *from before* every call that is in flight shows as "failed" in red until the live link answers. Seen: [picture](../pictures/transcript/wide-from-before-running-calls-shown-failed.png). The same default labels the last call of a run that died under it ("Ended failed" in the fixture: "**Ran** `make most` failed" for a call that never returned).

Source: `clients/pi-roam/chat-model.ts` (`callRow`, `ABORTED`, `gist`, `isGoing`), `web/chat-rows.tsx` (`CallRow`, `CallWords`, `callNote`, `VERBS`, `unclipped`), `src/timeline-view.ts` (`MAX_TEXT`, `shorten`, `toLiveTool`), `web/kept.ts` (`keep`), `web/diff.tsx`.

### The line of steps

Thoughts and calls that lie between two other rows are one row.

- **One step, not the newest row of a busy agent:** the step itself, with no summary: "**Ran** `curl signups` ›" or "Thought ›".
- **Several steps, at rest or not the newest row:** a sentence counting what was done, in this fixed order, each part only if not zero: "Ran a command" / "Ran *N* commands", "read a file" / "read *N* files", "made an edit" / "made *N* edits" (`edit` and `write`), "used a tool" / "used *N* tools" (everything else), first letter capitalised: "Ran 4 commands, read a file, made an edit, used 2 tools". If nothing was called: "Thought". After it, in red, "*N* failed" when any call's status is failed (stopped calls are not counted). Opens to one line per step in order ([picture](../pictures/transcript/wide-open-turn-steps-diff-show-all-of-it.png)).
- **The newest row of a busy agent ("going"):** a pulsing green dot, then the *current* step in place of the count: the last call that is writing, pending or running; if there is none, the last step whatever it is. A thought shows as "Thinking…". The failed count is hidden. If the current call is running and has output, its last six lines show in a grey box under the line. The line still opens to every step.

What "current" comes to in practice, all seen:

- Several calls at once: the line names the **last unfinished** one. With `npm test` running and a later `read` still pending, it says "● **Reading** `README.md`" and shows no output, although the test is what is producing output ([picture](../pictures/transcript/wide-pending-and-running-look-alike-line-names-pending-call.png)).
- Every call finished and the model being asked again: "● **Ran** `echo orphan`", the pulsing dot beside a past tense, for as long as the model takes to begin its reply.
- A parked call last (waiting hours for a child agent or an approval): "● **agent_start** `Echo this slowly…`" with the pulsing dot. "waiting" shows only after opening the line ([picture](../pictures/transcript/wide-parked-on-child-shows-pulsing-dot-no-waiting.png), offline Worker).

The steps line keeps its place and identity as steps are added (its key is the row before it), so it stays open if the reader opened it while the agent goes on adding steps.

Source: `clients/pi-roam/chat-model.ts` (`withSteps`, `didOf`, `DID`), `web/chat-rows.tsx` (`StepsRow`, `StepRow`, `didWords`, `plural`), test "joins the steps between two answers, under a key that lasts as steps join".

### Folding

A **turn** starts at every message, report and event (the first loaded row also starts one, whatever it is) and runs to the row before the next such row. Each turn except the newest one of an open chat is folded like this:

1. The waking row stays.
2. Find the last answer in the turn. Step back over any answers directly before it: a run of answers at the end all stay.
3. Everything between the waking row and those answers goes behind one line: interim answers, lines of steps, error rows.
4. What that inside *made* (and any pictures the agent posted) is gathered into one made row and stays in view after the line.
5. The trailing answers stay, with their controls.
6. Anything after the last answer stays too: a line of steps (work done after the last thing said), what it made, an error.

If nothing lies between the waking row and the last answer, there is no line: message, then answer.

The line's words:

- "Worked for *span*" when both the waking row and the last answer carry a time and at least one second lies between them. The span is "1 second" / "*N* seconds" under a minute; "1 minute" / "*N* minutes" under an hour (rounded); then "1 hour" / "*N* hours", plus " *M* min" when not zero: "Worked for 2 hours 6 min". It is the time from the waking message to the **timestamp of the last answer**, not time spent working.
- Otherwise (under a second, or a time missing) the same counting sentence as a line of steps, over every step inside: "Used 2 tools", "Ran 2 commands", or "Thought".

So the same fold has two kinds of title: a long turn says how long and not what, a quick one says what and not how long. A folded turn never shows a failed count; failures inside are visible only after opening.

Opened, the inside is indented 14 px behind a 2 px rule. If the inside is exactly one line of steps, its steps are listed directly; otherwise each inner row is drawn as it would be outside (interim answers with their own copy, quote, link and time).

What folding does with turns that do not fit the pattern (model run on the code, and seen where noted):

| The turn is | Shows as |
| --- | --- |
| message, steps, answer | message · "Worked for…" · (made) · answer |
| message, answer | message · answer |
| message, interim answer, steps, answer | message · "Worked for…" [answer, steps] · answer |
| message, steps, answer, answer | message · fold · both answers |
| message, steps, answer, more steps, error | message · fold · answer · the later steps as their own line · the error |
| message, one step, **no answer** (stopped, failed, or ended silently) | message · that step alone |
| message, three steps, **no answer** | message · a fold titled for **two** ("Ran 2 commands ›") · the **third step standing alone** after it. Seen: "Stopped mid tool" and "Ended failed" in the fixture; a stopped run in the offline Worker ([picture](../pictures/transcript/wide-stopped-run-interim-answer-and-last-call-left-standing.png)). |
| a turn **interrupted by a row that wakes** (a steer the agent took, a watchdog note, a child's report, news) | Two turns. The first half ends at whatever the agent last said before the interruption, so an interim sentence such as "I'll use schedule." is left standing as that half's "last answer" with full controls, the line above it reads "Worked for 2 seconds" (measured to that sentence), and the step after it stands alone. Seen in the offline Worker with a real watchdog note ([picture](../pictures/transcript/wide-watchdog-splits-turn-interim-answer-left-standing.png)). |
| the first loaded rows are the middle of a turn (its message is in an earlier page) | a fold with a counting title, then the answer; no message above it |

> Technical note: for a turn with no answer the code's "last answer" index is −1, and "everything before the last answer" becomes "everything but the last row". That is why exactly one step is left outside. Nothing in the tests covers a no-answer turn with more than one step.

### When the newest turn is open

The newest turn is drawn unfolded (every interim answer with its controls, every line of steps, each made row where it was made) while a page flag, *open*, is set. The flag follows whether the agent is busy, with one exception:

```mermaid
stateDiagram-v2
    [*] --> folded_at_end : chat opened, agent at rest
    [*] --> open_at_end : chat opened, agent busy
    folded_at_end --> open_at_end : the agent becomes busy
    folded_away --> open_away : the agent becomes busy (opens even though the reader is elsewhere)
    open_at_end --> folded_at_end : the agent stops being busy (the turn folds at once)
    open_away --> open_away_at_rest : the agent stops being busy (nothing moves)
    open_away_at_rest --> folded_at_end : the reader comes within 60 px of the end, or presses "Scroll to the end" (the turn folds at that instant)
    open_away_at_rest --> open_away : the agent becomes busy again
    folded_at_end --> folded_away : the reader scrolls more than 60 px from the end
    folded_away --> folded_at_end : the reader returns
    open_at_end --> open_away : the reader scrolls away
    open_away --> open_at_end : the reader returns
```

Seen in the offline Worker at 1440×900:

- At the end throughout: when the run ended the turn collapsed to "Worked for 11 seconds", the content became 108 px shorter, and the view stayed pinned to the end.
- Scrolled 300 px up when the run ended: the turn stayed open, the "Scroll to the end" button stayed ([picture](../pictures/transcript/wide-run-ended-while-scrolled-away-turn-stays-open.png)). Pressing the button scrolled down **and folded the turn in the same instant**: the content became 278 px shorter and the interim rows the reader had been looking at were behind "Worked for 8 seconds". The same happens on scrolling down by hand, at the moment the view comes within 60 px of the end.

Consequences:

- "Busy" here is the agent's own, once the live link has answered: it includes waiting for an approval. Until then (no link yet, or a chat *from before*) it is the list's `running`, which excludes it. A chat opened on an agent that waits for approval is first drawn folded and at rest, then unfolds.
- Opening and folding re-create the rows: any line of steps or call the reader had opened inside the newest turn is closed when the turn folds, and the fold itself starts closed.
- When the agent is woken without a new row (an approval decided, the run continued), "newest turn" is the last one already on screen, and it unfolds in place.
- A report, an event or a steer starts a new turn, so while the agent is still in the same run the part before it is already folded (seen in the preview's "Offline mode": "Worked for 2 minutes ›" above a child's report, with "Working…" below).

Source: `clients/pi-roam/chat-model.ts` (`withTurns`, `folded`, `wakes`, `gathered`, `lasts`), `web/chat-rows.tsx` (`workedFor`, `spanWords`, `Fold`, the `turn` case), `web/chat.tsx` (`isOpen`, `away`, `busy`, `AT_END`), `web/page.css` (`.turn`), tests "folds a finished turn…", "shows what a turn did after its last answer…", "keeps files, pictures and started agents out of the fold", "shows news as one line…".

### Starting

The owner opens a chat (a row in the list, a link, a notification, the palette). At that instant:

- If this tab showed the chat before, or fetched it ahead, its rows are drawn at once *from before*: entries as last seen, with everything live removed except whether the agent was busy and its model. If not, the conversation area shows one grey word, "Loading…", until the first snapshot.
- The snapshot brings the newest 50 entries (about 25 tool calls with their results) and the live object. If older entries exist, a centred grey button "Show earlier messages" is the first thing in the column.
- The view is put at the **end**, unless the address names a message (`#m12`, `#m12-0`); see "Links to a message".
- Whether the newest turn is open is decided from "busy" as above.
- Once the chat is *settled* and the end marker has been in view in a visible page, the entry is reported as *seen* ([agent-states](../foundations/agent-states.md#unread-and-needs-you)). Landing at the end means that opening an unread chat whose last answer fits on screen marks it seen at once.

Landing at the end means a long last answer is opened at its **last lines**; the reader scrolls up to find where it begins. Nothing marks where the last answer starts or what is new since the reader was last here.

### Ending at once

- **Nothing to show.** An agent with no entries shows an empty column above the message box.
- **An address for an agent that does not exist or cannot be read.** The title is "Agent", a red notice above the message box carries the Worker's words ("no such agent"), the conversation is empty with no "Loading…", and the message box is still offered. The page retries the link forever. Seen in the offline Worker.
- **A link to a message that cannot be shown.** See "Links to a message": the view goes to the end and says nothing.

### Becoming a run

A run shows in the conversation when one of three things appears at the end:

- the owner's own bubble, greyed with "Sending…" ([sending.md](sending.md));
- a message, report or event row that woke the agent from elsewhere;
- no new row at all (an approval was decided), in which case only the status line changes.

From that moment the newest turn is open, the buttons above the message box are gone, and the status line shows. The chat is no longer *settled*, so nothing is marked seen until the run ends.

### While the agent works

**Live rows.** After the committed rows the page draws what the model is writing now, in the order it writes: a thought ("Thinking…" as the line of steps, with the pulsing dot), an answer (Markdown growing a few words at a time, drawn at most every 80 ms, with **no** controls and no time under it), a call being written (status writing). When the entry is committed, the live rows are replaced by the committed ones: the answer gains its controls, time and a linkable id. A reader who had selected text in the live answer loses the selection at that moment (inference from the row being re-created under a new key; not tested).

**After the rows**, top to bottom ([picture](../pictures/transcript/wide-queued-bubbles-and-retry-line-with-raw-json.png)):

1. Approval cards for this agent ([approvals.md](approvals.md)).
2. One bubble per message the agent has not taken yet, with a small grey line above its text: "Sending to the running agent" (a steer) or "Queued". The sender is not named even when it is another agent or member, and files attached to a waiting message are not shown.
3. One greyed bubble per message this page is still sending: "Sending…".
4. The status line, grey, with the pulsing dot: "Working…", or "Making room in its memory…" while the conversation is being compacted. It shows **only when the newest row is not a line of steps**. When it is, the line of steps carries the dot instead and neither phrase appears. Seen in the fixture: with compaction under way and a call as the newest row, the chat read "● **Ran** `echo orphan`" and never said "Making room in its memory…".
5. A red line "The model failed, trying again: *error*" while the model's provider is being retried. The error is the provider's raw text (seen in the fixture as `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`; an error **row** would show the same failure as "Overloaded"). The Worker also sends when the next try is due; the page does not show it. "Working…" can show at the same time.
6. (At rest only) the failure line.
7. A red notice for the last action in this chat that failed (loading earlier messages, a menu action).
8. One line for the agents this agent started, with their marks: "? ◌ 2 agents · 1 working · 1 for you ›" ([child-agents.md](../list/child-agents.md)).
9. The chips for watches, schedules and portals.

**Following the end.** While the view is within 60 px of the end, every change to the rows, every resize of the column or its content (the keyboard opening, a picture loading), and every message sent scrolls it to the exact end. Farther away than 60 px nothing moves, and a round button with a down arrow ("Scroll to the end", 36 px) floats at the right above the dock. Sending a message from this chat always returns to the end.

> Technical note: the rows are rebuilt whenever the list of agents is read (every 5 s), because agents' names are an input. A rebuild counts as a change. So a reader resting 1 to 60 px above the end is pulled to the exact end within 5 seconds although nothing in the conversation changed. Seen in the fixture: 50 px away for 4 s, then 0.

**What the reader can do meanwhile**: open and close any fold; scroll; copy, quote or link any committed answer, including interim ones; load earlier messages; open pictures; follow links. All of it is local and none of it affects the run.

### When it ends

At the moment the agent stops being busy:

- The newest turn folds (if the reader is at the end; see above). Interim answers go inside; the last answer stays with its controls.
- The status line goes. Queued bubbles go (taken, or withdrawn by a stop).
- **Answered:** the buttons above the message box return when the list has caught up ([next-steps.md](next-steps.md)); the entry is marked seen if the end is in view.
- **Failed:** a red line "The run ended: *detail*" appears after the rows, unless the newest row is already a red error row. With no detail the line carries the code's reason word ("turn_limit", "nothing_to_answer", "reset", "faulted"); for a host that kept stopping it reads "Probably out of memory; the agent was shut down on every try, and going over its 128 MB limit is the usual cause." plus what was cut off. The line is part of the live object, not an entry: it is not in a chat shown *from before* (seen: the "Ended failed" chat showed no failure line for the 4 s the slowed link took), it has no time, and it is replaced by the next run's state.
- **Stopped:** nothing is added. Calls that were in flight read "stopped". **An answer that was being written is kept as far as it had got** and becomes an ordinary answer with copy, quote, link and time; nothing marks it as cut short. Seen in the offline Worker: an answer stopped at word 153 of 500 ([picture](../pictures/transcript/wide-stopped-answer-kept-cut-mid-sentence-no-mark.png)). There is no row, line or word in the conversation that says the owner stopped the run, or when.

Where the owner is left: at the end, with the last answer's last lines in view, the turn folded, and the message box.

Source: `web/chat.tsx` (the block after `rows.map`, `toEnd`, `AT_END`, `post`), `web/hooks.ts` (`useTimeline`, `DRAW_MS`, `useEndSeen`), `web/kept.ts` (`keep`), `src/timeline-view.ts` (`toTimelineLive`), `src/protocol.ts` (`explainRunFailure`, `OUT_OF_MEMORY`), `node_modules/@earendil-works/pi-durable/dist/harness/live.d.ts` (`RunFailureReason`), `web/settled.ts`.

### Earlier messages

"Show earlier messages" loads the 50 entries before the oldest loaded one and keeps the view where it was (the distance from the end is restored after the rows are added). The button is disabled while any action of this chat is in flight, and stays for as long as older entries exist. There is no count of how many remain and no way to jump to the start.

A page boundary falls wherever the 50th entry is, usually inside a turn. The top of the loaded part then starts with a half turn: a fold with a counting title and no message above it. After loading the page before it, the same turn is re-drawn whole, under a new title ("Worked for…"), closed.

Loaded history is kept while the chat is in the tab's memory. If the live link drops and reconnects after more than a window of new entries, the page keeps only the new snapshot and the earlier loaded pages are dropped (read from `joinKnown` and `applyTimelineEvent`; not seen).

### Links to a message

Messages and answers have addresses: `#m<entry>` for a message, `#m<entry>-<part>` for an answer. Thoughts, calls, reports, events, markers and errors have none.

```mermaid
stateDiagram-v2
    [*] --> no_target : address without #m…
    [*] --> looking : address with #m… (or it changes while the chat is open)
    looking --> loading_earlier : the row is not on the page and older entries exist at or after that entry number
    loading_earlier --> looking : a page of 50 arrived
    loading_earlier --> stuck : the request failed (red notice; no retry until the entries change)
    looking --> arrived : the row is on the page; folds that hold it open; it is centred and outlined
    looking --> gave_up_at_end : the row is not on the page and nothing older could hold it
    arrived --> no_target : the address loses its #m…
    gave_up_at_end --> no_target : the same
```

- **Arrived:** the row is scrolled to the middle of the view and outlined in the focus colour (2 px, 6 px away) for as long as the address names it. A linked message's link and time are shown without a tap. If the row is inside a folded turn, the turn opens (seen: `#m5-0`, an interim answer). The view is now away from the end, so "Scroll to the end" shows and nothing is marked seen until the reader goes there.
- **Loading:** pages are fetched one after another with nothing on screen to say so. Seen in the fixture: a link to the third entry of a 40-entry chat loaded every page in turn.
- **Gave up:** a link to an entry that does not exist, or to a row with no address (seen: `#m9999`, and `#m3-1`, a call), puts the view at the end with **no notice**. The address keeps the `#m…`.
- **The same link again:** following a link that the address already names does nothing, even if the reader closed the fold or scrolled away since (seen).

Search results in the palette link this way ([palette-and-shortcuts.md](../global/palette-and-shortcuts.md)).

Source: `web/chat.tsx` (the effect on `target`, `loadEarlier`, `reached`, `arrived`), `web/hooks.ts` (`useTarget`, `earlier`), `web/reveal.ts`, `clients/pi-roam/chat-model.ts` (`joinKnown`, `withPage`), `src/agent.ts` (`TIMELINE_PAGE`, `timelinePage`), `web/page.css` (`[data-linked]`), test "opens a fold for each new link into it…".

### Time stamps

Only messages, answers and events show a time. It is the browser's short local time ("8:30 PM"); on any day but today it is preceded by the day ("26 Dec, 8:30 PM"). Hovering shows the full local date and time. "Today" is decided when the row is first drawn, so a chat left open past midnight keeps showing yesterday's rows without a day. Steps show durations of a second or more and never a clock time. Reports, markers and errors show none, although their entries have one.

### Markdown

Answers, opened reports, opened events and markers are drawn as Markdown with single line breaks kept. Messages from people and agents are not: their text is shown as typed.

Seen in the fixture at both sizes ([picture](../pictures/transcript/narrow-markdown-table-events-reports-markers.png)):

- Headings are large: a `#` heading in an answer is far bigger than the chat's title.
- Bold, italic, strikethrough, inline code (grey box), ordered and bulleted lists, task lists (drawn as checkboxes), block quotes (a large quotation mark at the left).
- Code blocks: grey box, monospace, **not coloured**, long lines scroll sideways inside the block. A copy button sits in the block's top right corner (seen on touch).
- Tables: header in bold, rules between rows. A table wider than the column scrolls sideways; at 390 px a four-column table is cut at the right edge with a thin scroll bar under it.
- Links and bare web addresses are links. **Pictures written in Markdown are not shown**: `![a picture](https://…)` becomes a link with the picture's description as its words.
- Raw HTML is shown as text (`<details><summary>…`). Formulas are shown as inline code (`a^2+b^2`); no diagrams are drawn.

Source: `web/chat-rows.tsx` (`Answer`, `Clock`), `@earendil-works/elanor-markdown` (README: no engines are given, `imageLinks`), `web/main.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | The same rows on both. Narrow: the column is the screen's width; before-and-after pairs that are wider than tall stack; "Scroll to the end" floats over the right edge of the last rows; folds' first lines are cut earlier, and an opened event keeps its first line cut ("Cloudflare: Worker weather-api failed: T…") with no way to read the rest ([picture](../pictures/transcript/narrow-opened-event-title-stays-cut.png)). Touch (no hover): a person's message hides its link and time until tapped; answers always show theirs. Wide: the column is centred at 760 px; all controls always show. | Crossing 860 px re-lays the column; the view is put back at the end if it was within 60 px of it, otherwise left where the browser leaves it. Fold and viewer state survive. |
| The agent's state | Working: newest turn open, live rows, status line or dot. At rest: every turn folded. Needs you with an approval: busy for the chat once the link is live, so the turn is open and the parked call is the current step; the card follows the rows. Failed: "The run ended:" line. Stopped: no sign. Archived: the conversation is identical; nothing in it says archived. | See "When the newest turn is open". A change of state never moves the reader unless they are at the end. |
| Whose agent | Own: everything above. Shared to read or to prompt: the same rows, copy, quote (to prompt only; to read there is no box to quote into, the button is still drawn) and links; files are fetched by way of the agent; no approval cards' buttons, no chips. Names on messages follow the rule in "What the rows are", which leaves the owner's messages unnamed for a lone reader. | Access taken away while open: the link fails and the notice shows the Worker's words; rows already drawn stay. |
| Kind of agent | A child's conversation starts with its parent's message as a bubble with the parent's name linked. A parent's has reports and the started-agents line. On a runner or in a sandbox, in a repository or not: no difference to rows. An agent woken by schedules or watches is mostly events and answers with no bubbles at all. | A child started during the turn appears in the made row first as a bare name with no link, then (after the next list read) as a linked line with its mark. |
| Keys held | Folds are native disclosure elements: Tab reaches each line, Enter or Space toggles. ⌘/Ctrl-click on an agent's name opens it in a new tab. Escape closes the picture viewer. No key scrolls to the end, loads earlier messages, or moves between messages. | No effect. |

## Cancel and interrupt

"Before it becomes a run" is the reader in a conversation at rest (reading, a fold open, scrolled somewhere, a link followed). "While the agent works" is the same reader while rows are arriving.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. | Live rows freeze into entries: calls in flight read "stopped"; an answer being written is kept as far as it got, unmarked; waiting bubbles vanish (returned to the box, [sending.md](sending.md)); the status line goes; the turn folds if the reader is at the end. A turn with no answer leaves its last step outside the fold. "Stop it and its agents" looks the same in this conversation. Children the stopped run had started go on working after the Stop button: their line still shows the spinner (seen). |
| Sending another message meanwhile | The reader is taken to the end; the bubble appears; the turn opens. An open fold elsewhere stays open. | The message waits as "Sending to the running agent". When the agent takes it, it becomes a message row and **starts a new turn**: everything before it folds, leaving an interim sentence as that part's answer. |
| Going elsewhere in the page | Scroll position, open folds, the loaded "whole" text of calls and the viewer are forgotten. The rows are kept in the tab's memory (up to 30 chats) with any earlier pages that were loaded. Coming back lands at the end with everything folded. | The same; and what was live (current step, output, waiting bubbles, retry and failure lines) is not kept, so coming back shows calls in flight as "failed" until the link answers. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not applicable. | At the end: the turn folds under the reader and the view stays pinned to the end. Away: nothing moves until they return, then it folds at that instant. An opened step inside the turn closes either way. |
| An approval or another agent's question arrives | A card appears after the rows of this agent's chat only; if at the end the view follows. Nothing in the conversation shows other agents' questions. | The card appears between the rows and the waiting bubbles; the current step is the parked call. |
| The agent is woken by something else | A message, report or event row appears at the end and the turn after it opens. If away, nothing moves; "Scroll to the end" is the only sign and it does not say there is news. | The waking row splits the turn (see folding table). A watchdog note does the same. |
| Reload | The chat comes back with "Loading…", then the newest 50 entries at the end, everything folded, earlier pages gone, `#m…` honoured again. | The same; live rows come back with the snapshot (seen in the offline Worker: the parked step line returned after about a second). |
| The page is hidden or closed and shown again | Nothing is marked seen while hidden. On return the link is reopened if it has been silent for 5 s; the conversation is redrawn from the snapshot. Folds and position survive a hide; they do not survive a close. | Rows that arrived while hidden are simply there on return; if the reader was at the end the view is at the new end, not where the new rows began. |
| The network is lost, the server can't be reached, or the stream goes silent | The rows stay. A stream that only went silent shows nothing. A request that failed shows "Can't reach the server." above the message box. | The same, and the last live state stays on screen as if current: the dot keeps pulsing, the current step keeps its present tense, Stop is still offered (seen with the server killed). Nothing says the conversation is out of date. On return a snapshot replaces it. |
| The sign-in runs out | The tab's kept chats are forgotten; the page reloads itself unless a field has focus ([navigation](../foundations/navigation.md#sign-in)). The conversation on screen stays until then, with the notice "You're signed out." and a "Sign in" button. | The same. |
| The same agent is open on a second device or tab, or another member prompts it | Each page has its own folds, position and viewer. A message from the other place appears here as a row (the owner's own as an unnamed bubble, indistinguishable from one sent here; a member's with their name). | The same. Both pages show the same live rows; each folds on its own rule, so one can be folded and the other open. |
| The target changes underneath | Archived, restored, renamed, moved: no change to the rows. Its sandbox replaced: only a tool result says so. Compacted: a "Earlier conversation, summarized ›" marker appears at the point of compaction and earlier rows stay. | Stopped by its parent: as Stop. |
| The window changes | Resize, the keyboard opening or closing: the view is put back at the end if it was within 60 px, otherwise the browser decides, and a reader in the middle of a long answer can lose their place when the keyboard opens (inference; not tried). A cancelled touch on a bubble does not toggle its controls. | The same. |

## Interactions with other systems

**Access and sharing.** A member sees the same rows as the owner. Files and pictures a person attached are read through the agent for a member. "Quote answer" is drawn for a member with read access although there is no message box to receive the quote. Names on messages depend on how many people wrote and on who is reading; see "What the rows are".

**What is kept, and where.** Entries: the Worker, forever. The live object: the Worker, only while true. Rows, folds, scroll position, the "whole" text of a shortened call, the outlined target, whether the newest turn is open: this page's memory only. Up to 30 chats' entries (with loaded earlier pages, without live state except "busy", model and thinking level): this tab's memory. Nothing on the device.

**Parents and children.** In a parent: a made row where children were started, a report row when each ends, one summary line at the very end. In a child: the parent's task as a named bubble. A report starts a turn of the parent. The child's name in a report is the name it had when it reported; the link goes to the child by id. More in [child-agents.md](../list/child-agents.md).

**Archived agents.** The conversation reads the same. Sending restores the agent ([archiving.md](archiving.md)).

**Offline and reconnection.** See the interrupt table. A reconnect that still overlaps what the page has keeps loaded history; one that does not replaces it.

**Other devices and members.** Nothing is shared between pages but entries and the live object. There is no "someone else is reading" or "sent from Slack" on a row: a message from the owner's phone, from Slack or from the command line is the same unnamed bubble.

**Notifications and unread.** The conversation has no "new since you were here" line and no unread divider. Seen is reported from the end marker only ([agent-states](../foundations/agent-states.md#unread-and-needs-you)).

**Slack, the command line and Pi.** Slack gets only the last answer of a run; the CLI's `transcript` prints entries as lines with no folding; Pi draws the same rows through the same model (`clients/pi-roam/chat-rows.tsx` is its own drawing of them). See the `interfaces/` documents.

**Phone and desktop.** One layout. Differences: controls on a person's bubble need a tap on touch; the truncation of fold lines; stacked before-and-after; the place of "Scroll to the end".

**Keyboard and assistive technology.** Each fold is a `details`/`summary`. Icon buttons are named "Copy answer", "Quote answer", "Copy a link to this message" (on answers too), "Scroll to the end". The pulsing dot is hidden from assistive technology, so "Working…" is read but the going line of steps is read as just "Ran npm test". New rows are not announced. The outlined target is a visual outline only.

## Edge cases

- **Several answers in one entry.** Each text part is its own answer row with its own controls and its own link (`-0`, `-2`).
- **An entry with text and a failure.** The text shows as an answer with controls, then the red line: "Bumping" / "Overloaded".
- **A very long message from a person.** Shown whole, never folded or cut: a 400-word task fills two screens of bubble while the agent's hours of work above it are one line (seen in the offline Worker).
- **Messages with no text.** A message that is only files shows the files in the bubble and no text.
- **A picture sign in text.** For a message with pictures and no file records (from another interface), each picture leaves a "🖼" in the text, which the page removes for messages; in a report or event it would stay.
- **Quoting in a bubble.** Only lines starting "> " or exactly ">" are quoted; anything else Markdown-like is literal.
- **A call with no call.** A result whose call is in an earlier, unloaded page shows as a call row with no arguments.
- **"Show all of it" on calls with nothing cut.** A call is offered the button when its entry had *anything* shortened, so sibling calls written in the same model message all get it (seen in the fixture: "42 passed" with "Show all of it" under it).
- **Thought-only turn.** A turn of one thought and an answer under a second apart shows "Thought ›" between message and answer.
- **Time zone and locale** come from the browser; two devices can show different times and formats for the same row.

## Open questions and verification

Seen, with what and where:

- The stock preview (`scripts/preview-page.mjs`) at 1440×900: opening at the end; "Offline mode" (running, a report splitting the turn, "Working…"); a member's views; the unnamed owner bubble in "Why sign-ups dipped in March".
- A fixture made for this pass: the preview's server with added agents whose conversations hold every row kind, live states set by hand, pages of earlier entries, pictures and recordings (kept outside the repository; it changes nothing in the page's code). At 1440×900 and at 390×844 with touch emulated: every row kind; each call status; the steps line at rest and going; "Show all of it"; waiting bubbles; the retry line; compaction with a steps row newest; the failure line; from-before with the link slowed by 4 s; the server killed; links to messages; earlier pages; the 60 px rule and the 5-second snap.
- The offline Worker (`npm run dev:offline`) at 1440×900: real entries and live state for tool calls, a parked `agent_start` with `wait`, a real watchdog note, Stop while parked and while writing, reload mid-run, a run ending at the end and away from it.

Read only: a hidden page; sign-in running out; a reconnect that drops loaded history; the keyboard on a real phone; the shape of a real provider error in the retry line (`live.generation.retry.error` is the provider's `errorMessage`, the same string an error row cleans); "The run ended:" for reasons other than the one faked; a picture row in an agent's own entry; selection loss when a live answer is committed; what a screen reader says.

Looks wrong (each is an entry in [raw/transcript.md](../raw/transcript.md)):

1. A stopped run leaves no trace of being stopped, and an answer cut off by Stop looks complete.
2. A row that wakes the agent mid-turn (steer, watchdog, report, news) splits the turn and promotes an interim sentence to "last answer".
3. A turn with no answer folds all but its last step under a title that counts one too few.
4. In a chat from before, calls in flight read "failed", the failure line and waiting bubbles are missing.
5. "Making room in its memory…" and "Working…" are suppressed whenever the newest row is a line of steps.
6. The going line misnames what is happening: a pending call over the running one, past tense under a pulsing dot, no "waiting".
7. The turn folds at the instant the reader returns to the end.
8. Within 60 px of the end the view snaps to the end every 5 s.
9. A chat opens at the last lines of the last answer; nothing marks where new things begin.
10. A link to a row that cannot be shown lands at the end silently; most row kinds cannot be linked.
11. Owner, member and agent messages are one bubble on one side; a lone other author is unnamed.
12. An opened event's first line stays cut on a narrow page.
13. The retry line shows raw provider JSON; "The run ended:" can show a code word.
14. Copy, quote, link and time exist on some rows and not others, with no pattern a reader could guess.
15. Waiting messages show neither sender nor files.
16. "Worked for" measures to the last answer's timestamp and hides what was done and whether anything failed.
17. Frozen live state looks live when the server cannot be reached.

`main` moved during this pass (16 commits ahead of `503c472` when last fetched). Three touch this area, none the row model or the folding: commit `1beb197` adds a "waiting" mark and a line under the rows, where "Working…" is, for an agent at rest that waits for a watch or schedule to go on, and moves those watches and schedules out of the chips; started agents' lines take that mark; the live object gains the model's speed. Everything described here is `503c472`.

Verified against tmustier/cloud-agents commit `503c472`
