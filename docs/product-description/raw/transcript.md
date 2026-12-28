# Raw: the transcript and made things (`transcript` cluster)

Hand-back for [chat/transcript.md](../chat/transcript.md) and [chat/made-things.md](../chat/made-things.md). Pictures are in `pictures/transcript/`. Sizes are 1440×900 (wide) and 390×844 with touch emulated (`agent-browser set device "iPhone 14"`, narrow), on 2026-12-26.

Three things were driven:

- **Preview:** `node scripts/preview-page.mjs 4173`, unchanged.
- **Fixture:** the preview's server copied to `/tmp` and patched there (nothing in the repository changed) to add agents whose conversations hold every row kind, to set the live object by hand over HTTP, to serve pages of earlier entries, whole entries, pictures and two short recordings, and to slow every answer by 4 s on a second port. The page's code is the build of `503c472`. Where a finding depends on a shape only the fixture produced, it says so.
- **Offline Worker:** `npm run dev:offline` at `http://localhost:8788`. Useful recipes: a message of lines such as `/schedule {"action":"list"}` makes one tool call per line; `/send_file {"content":"a,b\n1,2\n","name":"numbers.csv"}` sends a file without a sandbox; `/agent_start {"task":"Echo this slowly w0 w1 … w300","name":"Slow kid","wait":true}` parks the parent for about 10 s (the stand-in model writes a word every 30 ms); a message of 500 words and no tool lines makes an answer that takes 15 s to write, long enough to stop it; the same call five times makes the stand-in watchdog send a real note.

## Triage candidates

### TR-1 An answer cut off by Stop is kept and looks like a finished answer; nothing in the conversation says the run was stopped
- **Where:** the chat, after pressing Stop (or `cloud-agents abort`, or "Stop it and its agents") while the agent is writing.
- **What happens / expected:** the text written so far becomes an ordinary answer row with "Copy answer", "Quote answer", a link and a time, ending mid-sentence. No row, line or word says "stopped", by whom or when. If no call was in flight, a stopped turn is indistinguishable from one that ended by itself. Expected: a cut answer is marked as cut, and a stop leaves a trace.
- **Reproduce:** offline Worker; send a 500-word message with no tool lines; after 4 s `POST /agents/<id>/abort` (or press Stop). The last entry holds 153 of 500 words, no `error`. Picture `wide-stopped-answer-kept-cut-mid-sentence-no-mark.png`.
- **Why:** the harness commits the partial assistant message as an entry with no error; `rowsOf` (`clients/pi-roam/chat-model.ts`) draws every text part as an answer; `web/chat.tsx` suppresses the failure line when `live.failure.reason === "aborted"` and adds nothing in its place.
- **Severity:** medium (a state shown wrongly; the cut answer can be quoted, linked and found by search as if complete). **Fix** for the mark; **product call** for what a stop should leave behind.
- **Status:** seen, offline Worker, wide.

### TR-2 A row that wakes the agent in the middle of a turn splits the turn and leaves an interim sentence standing as its "last answer"
- **Where:** any conversation in which a steer was taken, a watchdog note arrived, a child reported or news came while the agent was working.
- **What happens / expected:** the part before the interrupting row is folded as if it were a finished turn: "Worked for 2 seconds ›", then whatever the agent last said before the interruption ("I'll use schedule.") with full answer controls, then the step that followed it standing alone. The agent's own instruction says its last message is what stays in view; here a sentence it never meant as an answer does. Expected: one turn per run-to-answer, or at least no promotion of an interim sentence.
- **Reproduce:** offline Worker; send forty lines of `/schedule {"action":"list"}`; the stand-in watchdog interrupts after a few. Picture `wide-watchdog-splits-turn-interim-answer-left-standing.png`. Also the preview's "Offline mode" (a report under "Worked for 2 minutes" while still "Working…").
- **Why:** `wakes` in `chat-model.ts` starts a turn at every message, report and event; `folded` takes "the last answer" of each slice with no notion of whether the run went on. The watchdog note is an event row and only ever arrives mid-run.
- **Severity:** medium. **Product call** (what a turn is when the agent is interrupted) then **fix**.
- **Status:** seen, offline Worker and preview, wide.

### TR-3 A turn that ended without an answer folds all but its last step, under a title that counts one too few
- **Where:** a turn that was stopped, failed, or ended silently after two or more steps.
- **What happens / expected:** "Ran 2 commands ›" as a fold, then the third call standing alone ("**Ran** `three` stopped"). A turn of exactly one step shows the step; a turn of two shows a fold titled for one plus one outside. Expected: all the steps together, in or out.
- **Reproduce:** fixture agents "Stopped mid tool" and "Ended failed"; offline Worker, Stop while a parked `agent_start` waits (picture `wide-stopped-run-interim-answer-and-last-call-left-standing.png`). Model run: `withTurns(rowsOf([message, call, call, call]))` gives `message, turn[steps(2)], steps(1)`.
- **Why:** `folded` in `chat-model.ts`: with no answer `findLastIndex` returns −1, and `rows.slice(from, -1)` / `rows.slice(-1)` mean "all but the last" and "the last". The test "shows what a turn did after its last answer…" covers only one step.
- **Severity:** medium (every stopped or failed multi-step turn). **Fix.**
- **Status:** seen, fixture and offline Worker, wide; confirmed by running the model.

### TR-4 In a chat shown from before, calls in flight read "failed" in red, and the failure line, waiting messages and just-started agents are missing
- **Where:** opening a chat this tab has shown before (or fetched ahead) while the live link is still being opened: a fraction of a second on a good connection, seconds on a bad one, indefinitely if the server cannot be reached.
- **What happens / expected:** for a working agent, every call without a result shows "failed" in red inside the steps, the line of steps reads "● **Ran** *last call*", "Sending to the running agent" bubbles are gone, an agent whose `agent_start` has no result yet is gone from the made row. For a failed agent, "The run ended: …" is absent. All of it corrects itself when the snapshot arrives. Expected: unknown shown as unknown, or the last known live state kept.
- **Reproduce:** fixture on the slowed port; open "Live states", open "Ended failed", press "Live states" in the list and open its steps within 4 s. Picture `wide-from-before-running-calls-shown-failed.png`.
- **Why:** `web/kept.ts` `keep` stores `live` as `IDLE` plus `busy`, `model`, `thinking`; `callRow` in `chat-model.ts` uses `live?.status ?? "failed"` for a call with no result.
- **Severity:** medium (false red "failed" on healthy work; a failed run without its reason). **Fix.**
- **Status:** seen, fixture, wide.

### TR-5 "Making room in its memory…" and "Working…" never show while the newest row is a line of steps
- **Where:** a working agent's chat during compaction that starts after a tool call, which is when context usually fills.
- **What happens / expected:** the only sign of life is the line of steps with its pulsing dot and the last call in the past tense ("● **Ran** `echo orphan`"). The compaction phrase does not appear. Expected: compaction is said whenever it is happening.
- **Reproduce:** fixture; set the live object to `busy: true, compacting: true` with a call as the newest row. With an answer as the newest row ("Compacting" agent) the phrase shows.
- **Why:** `web/chat.tsx`: `{busy && lastKind !== "steps" && (… compacting ? "Making room in its memory…" : "Working…")}`.
- **Severity:** medium. **Fix.**
- **Status:** seen, fixture, wide. When a real compaction runs relative to steps: read only.

### TR-6 The "going" line of steps misnames what is happening
- **Where:** the newest line of a working agent.
- **What happens / expected:** (a) with several calls at once it names the last unfinished one, so a pending `read` hides a running `npm test` and its output tail; (b) pending and running are the same words; (c) once every call has a result and the model is being asked, it reads "● **Ran** …", a pulsing dot beside a past tense; (d) a parked call (hours waiting for a child or an approval) shows the tool's name with a pulsing dot and no "waiting" until the line is opened; (e) tools other than `bash`, `read`, `edit`, `write` show raw names such as `agent_start`, `github_watch`, `superhuman__send_email`.
- **Reproduce:** fixture "Live states" with tools set to running, parked, pending (picture `wide-pending-and-running-look-alike-line-names-pending-call.png`); offline Worker, `agent_start` with `wait` (picture `wide-parked-on-child-shows-pulsing-dot-no-waiting.png`).
- **Why:** `StepsRow` in `web/chat-rows.tsx`: `steps.findLast(isGoing) ?? last`; `isGoing` excludes parked; `CallWords` has no word for parked or pending; `callNote` is drawn only on the inner row; `VERBS` has four entries.
- **Severity:** medium. **Fix** for (a), (c), (d); **product call** for names.
- **Status:** (a), (b), (c) seen in the fixture; (d), (e) seen in the offline Worker; wide.

### TR-7 The newest turn folds at the instant the reader returns to the end
- **Where:** a reader who scrolled up while the agent worked, after the run ended.
- **What happens / expected:** the turn stays open while they are away; pressing "Scroll to the end", or scrolling down to within 60 px of the end, folds it in the same instant: 278 px of rows they were reading vanish behind "Worked for 8 seconds" and any step they had opened is closed. Expected: content does not change because the reader scrolled.
- **Reproduce:** offline Worker; send the `wait` message; scroll up 300 px; wait for the run to end (picture `wide-run-ended-while-scrolled-away-turn-stays-open.png`); press the round arrow. Scroll height went 3305 → 3027.
- **Why:** `web/chat.tsx`: `if (isOpen !== busy && (busy || !away)) setOpen(busy)` runs during the render caused by `setAway(false)` in `onScroll`.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline Worker, wide.

### TR-8 Within 60 px of the end the view snaps to the exact end every time the list is read
- **Where:** any chat, reader resting a little above the end.
- **What happens / expected:** scrolled 50 px up, the view jumped back to the end after 4 s with nothing new in the conversation. Expected: the view moves only when the conversation does.
- **Reproduce:** fixture; scroll the chat to the end, then up 50 px; sample the distance every 0.5 s: 50 ×8, then 0.
- **Why:** `names` in `web/chat.tsx` is rebuilt whenever `agents` is (a new array every 5 s), which rebuilds `said` and `rows`; `useLayoutEffect(toEnd, [toEnd, rows, …])` then runs, and `toEnd` acts while `atEnd` (≤ 60 px). The same rebuild re-derives every row of the conversation every 5 s.
- **Severity:** low. **Fix.**
- **Status:** seen, fixture, wide.

### TR-9 A chat opens at the last lines of the last answer, and nothing marks what is new
- **Where:** opening any chat, especially an unread one with a long final answer.
- **What happens / expected:** the view is at the very end: the reader sees the end of the report and scrolls up to find its beginning. There is no "new since you were here" line. If the answer fits, being at the end marks it seen at once. Expected: land where reading starts.
- **Reproduce:** preview, "overnight-devloop".
- **Why:** `atEnd` starts true without a `#m` target (`web/chat.tsx`); `useEndSeen` watches the end marker.
- **Severity:** medium. **Product call.**
- **Status:** seen, preview and fixture, both sizes.

### TR-10 A link to a row that cannot be shown lands at the end without a word; most rows cannot be linked at all
- **Where:** `/a/<id>#m…` from a copied link, a search result or a notification.
- **What happens / expected:** `#m9999` (no such entry) and `#m3-1` (a call) put the view at the end with no notice and leave the `#m…` in the address. Reports, events, markers, errors, steps and made rows have no address. A link to an old message loads every page of 50 between with nothing on screen to say so. Following the same link again after closing the fold or scrolling away does nothing. Expected: "that message is not here" and a target that can be re-found.
- **Reproduce:** fixture; "Long conversation" with `#m3` (loads all pages, arrives), then `#m9999`; "Every kind of row" with `#m5-0` (opens the fold), close the fold, set the same hash again.
- **Why:** the `target` effect in `web/chat.tsx` (`element === null` → `atEnd = true; toEnd()`); only `Said` and the answer `div` get an `id`; `revealed` in `web/reveal.ts` acts on a change of target only (tested as intended).
- **Severity:** medium. **Fix** for the silence; **product call** for which rows have addresses.
- **Status:** seen, fixture, wide.

### TR-11 The owner's, a member's and another agent's messages are one bubble on one side; a lone other author is unnamed
- **Where:** any conversation with more than one sender; a member reading a shared agent.
- **What happens / expected:** all three are the same grey bubble on the right; a 13 px grey name line is the only difference. When exactly one person wrote and the reader is someone else, the name is left off, so a member reading Grace's agent sees Grace's request as if it were their own. A message of the owner's sent from Slack, the CLI or another device is indistinguishable from one typed here. Expected: who said it is visible without reading small print.
- **Reproduce:** preview as Ada: "Why sign-ups dipped in March" (unnamed), "Plan the offsite" (named). Fixture picture `wide-events-and-another-agents-message-as-right-bubble.png`.
- **Why:** `rowsOf`: `from: own && people.size === 1 ? undefined : from`; `ChatRow` draws every message with `Said`.
- **Severity:** medium. **Product call.**
- **Status:** seen, preview and fixture, both sizes.

### TR-12 On a narrow page an opened event keeps its first line cut, and the rest of that line cannot be read
- **Where:** events with more than one line (a failing Worker, a schedule with its footer, a watchdog note, a GitHub comment) at 390 px.
- **What happens / expected:** "Cloudflare: Worker weather-api failed: T… 7:53 PM ⌄" and under it only the later lines. The first line, which carries the news, has no full form anywhere. One-line events wrap. Expected: the opened fold shows the whole line.
- **Reproduce:** fixture at 390×844; open the Cloudflare and Schedule events. Picture `narrow-opened-event-title-stays-cut.png`.
- **Why:** `.gist` is `white-space: nowrap; text-overflow: ellipsis` in every fold's summary; `Event` puts only `row.more` inside the fold.
- **Severity:** medium on a phone. **Fix.**
- **Status:** seen, fixture, narrow.

### TR-13 The retry line shows the provider's raw text, and "The run ended:" can show a code word
- **Where:** under the rows while a model request is retried; after a failed run.
- **What happens / expected:** "The model failed, trying again: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}" where an error row prints the same failure as "Overloaded". The time of the next try is sent and not shown. "The run ended: " is followed by `turn_limit`, `nothing_to_answer`, `reset` or `faulted` when there is no detail.
- **Reproduce:** fixture "Live states" with `retry` set. Picture `wide-queued-bubbles-and-retry-line-with-raw-json.png`.
- **Why:** `web/chat.tsx` prints `live.retry.error` and `live.failure.detail ?? live.failure.reason` as they are; `errorText` in `chat-rows.tsx` is applied to error rows only. `retry.error` is the provider's `errorMessage` (`pi-durable` `generation.js`), the same string an entry's `error` carries.
- **Severity:** low. **Fix.**
- **Status:** the look seen in the fixture; the real string's form read only.

### TR-14 Copy, quote, link and time are on some rows and not on others
- **Where:** every conversation.
- **What happens / expected:** answers: copy, quote, link, time. Messages: link and time only (no copy, no quote), hidden until tapped on touch. Events: time only. Reports: nothing, although they hold a child's whole answer. Markers, errors, steps, made rows: nothing. Steps show durations but no clock time, so "when did it run that" has no answer. The link's name is "Copy a link to this message" on answers too. A member with read access gets a "Quote answer" button that does nothing.
- **Reproduce:** fixture "Every kind of row"; preview "Why sign-ups dipped in March" for the dead quote button.
- **Why:** each case of `ChatRow` builds its own controls; `Fold` takes no time for reports and markers; `onQuote` calls `composer.current?.insert`, and there is no composer for `access === "view"`.
- **Severity:** medium (inconsistency), low for the dead button. **Product call**; **fix** for the button.
- **Status:** seen, fixture and preview, both sizes.

### TR-15 A message that waits shows neither who sent it nor its files
- **Where:** the bubbles "Queued" and "Sending to the running agent" under a working agent's rows.
- **What happens / expected:** a queued message from another agent or member is an unnamed bubble like the owner's own; a waiting message's attached files are not drawn. Both appear when the agent takes the message. Expected: the same content before and after.
- **Reproduce:** fixture "Live states" with three queued messages, one from an agent, one with a file.
- **Why:** `web/chat.tsx` draws `live.queued` with `Said text={withoutEnvelope(message.text)}` and no children; `QueuedMessage.files` is sent and unused.
- **Severity:** medium. **Fix.**
- **Status:** seen, fixture, wide. (Stop then returns only the reader's own waiting messages to the box, [sending.md](../chat/sending.md).)

### TR-16 "Worked for" measures to the last answer's timestamp and hides what was done and whether anything failed
- **Where:** every folded turn.
- **What happens / expected:** long turns are titled by duration only; turns under a second, or with a time missing, by what was done ("Used 2 tools"). The duration runs from the waking message to the last answer's timestamp, including time parked on an approval or a child, and after a split (TR-2) to an interim sentence. A folded turn never shows "*N* failed". Expected: one kind of title; failures visible without opening.
- **Reproduce:** offline Worker (a quick turn reads "Used 2 tools", a slow one "Worked for 11 seconds"); fixture.
- **Why:** `workedFor` in `chat-rows.tsx`; `folded` computes `ms` from the first row's and the last answer's `at`.
- **Severity:** low. **Product call.**
- **Status:** seen, offline Worker and fixture, wide.

### TR-17 When the server cannot be reached the last live state stays on screen as if current
- **Where:** a working agent's chat with the connection gone.
- **What happens / expected:** "Can't reach the server." shows above the message box (and above the list), while the dot keeps pulsing, the current step keeps its present tense and Stop is still offered. A stream that merely went silent shows no notice at all for up to 45 s. Expected: stale shown as stale.
- **Reproduce:** fixture; open "Live states"; kill the server.
- **Why:** `useTimeline` keeps `timeline` on failure and exposes `fresh`, which `web/chat.tsx` uses only for *settled*.
- **Severity:** medium. **Product call** (already P1 in `state-machines.md`; this is the seen evidence).
- **Status:** seen, fixture, wide.

### TR-18 Made things cannot be folded and are ordered by kind, not by when they were made
- **Where:** a finished turn that sent several pairs, files or screenshots.
- **What happens / expected:** between "Worked for…" and the answer sit every pair at full size, then the strip, sent pictures, recordings, files, agents: 2,394 px at 390×844 and 2,284 px at 1440×900 in the fixture's turn of four pairs. The order in which the agent produced them is gone, and opening the fold shows the steps without them. Expected: a bounded summary, in the agent's order.
- **Reproduce:** fixture "Every kind of row". Pictures `narrow-made-things-four-screens-between-fold-and-answer.png`, `wide-made-row-order-strip-pictures-recording-file-agents.png`.
- **Why:** `gathered` and `MadeRow` (`chat-model.ts`, `chat-rows.tsx`); `folded` filters made rows out of the turn's inside.
- **Severity:** medium. **Product call.**
- **Status:** seen, fixture, both sizes.

### TR-19 Every picture any tool returned is shown to the owner, uncaptioned, and saved as "Picture"
- **Where:** the strip in a made row.
- **What happens / expected:** each screenshot the agent took to look at something, and each image file it read, is in the strip at 96 px high with the description "Picture"; nothing says which call it came from; the viewer's Download names every one "Picture". A picture that was also sent with `send_file` appears twice. Expected: what the agent chose to show, named.
- **Reproduce:** fixture "Every kind of row" (six tool pictures).
- **Why:** `madeBy` takes `call.pictures` from every call; `shotOf` sets `alt: "Picture"`; `open` in `web/pictures.tsx` uses `alt` as the file name.
- **Severity:** low. **Product call.**
- **Status:** seen, fixture, both sizes; the saved file's name read only.

### TR-20 A plain sent file shows no note
- **Where:** file cards and sent pictures in a made row.
- **What happens / expected:** the card is name and size. The `note` the agent wrote ("Optional short description of the file") is visible only by opening the turn, the steps and the call. For a pair the note is the caption. Expected: the description beside the file.
- **Reproduce:** fixture, "report.csv" sent with note "The numbers".
- **Why:** `formatSentFile` in `src/protocol.ts` does not carry the note; `namedFile` reads name, size, type and id.
- **Severity:** low. **Fix.**
- **Status:** seen, fixture, wide.

### TR-21 A started agent is shown up to three times, first as a bare unlinked name
- **Where:** a parent's chat while it works.
- **What happens / expected:** the call line, the made row and the "*N* agents" line at the end all show the same child. In the made row it is only a name, with no mark and no link, until the next list read finds it (up to 5 s; permanently if the list never has it).
- **Reproduce:** offline Worker, `agent_start` with `wait`. Picture `wide-parked-on-child-shows-pulsing-dot-no-waiting.png`.
- **Why:** `StartedAgents` matches by `deriveChildRequestId(parent, callId)` against the polled list; `Below` in `web/chat.tsx` is drawn after everything.
- **Severity:** low. **Product call.** (For [list/child-agents.md](../list/child-agents.md).)
- **Status:** seen, offline Worker, wide.

### TR-22 "Show all of it" is offered on calls with nothing cut, and cannot be undone
- **Where:** opened calls.
- **What happens / expected:** the button appears on every call of an entry in which anything was shortened; pressing it on a call whose own text was whole changes nothing but removes the button. After pressing there is no way back to the short form (a 26,689-character output stays).
- **Reproduce:** fixture (its tool entry holds eight results, which the real Worker does not do; in the real Worker the case is sibling calls in one model message, one of which has a long argument).
- **Why:** `rowsOf`: `clipped = entry.clipped === true ? [entry.id] : []` for every call part of the entry; `CallRow` hides the button once `full` is set.
- **Severity:** low. **Fix.**
- **Status:** seen in the fixture's shape; the real shape read only.

### TR-23 A person's long message is never folded while hours of the agent's work are one line
- **Where:** a long task or pasted text.
- **What happens / expected:** a 400-word message is two screens of grey bubble, in full, every time the conversation is scrolled. Expected: a product call on symmetry.
- **Reproduce:** offline Worker, any long message. Visible in `wide-stopped-run-interim-answer-and-last-call-left-standing.png`.
- **Why:** `Said` draws all of `text`.
- **Severity:** low. **Product call.**
- **Status:** seen, offline Worker, wide.

### TR-24 The first rows after "Show earlier messages" can be half a turn
- **Where:** long conversations; every chat opened on an agent with more than 50 entries in its last turn.
- **What happens / expected:** the loaded part starts mid-turn: a fold titled by a count, no message above it. Loading the page before re-draws that turn under a different title, closed. The button says nothing about how much is left.
- **Reproduce:** fixture "Long conversation" (first page starts with an answer); model run "page starts mid-turn".
- **Why:** pages are 50 entries (`TIMELINE_PAGE`, `src/agent.ts`); `withTurns` treats row 0 as a turn start; the fold's key is its first row's.
- **Severity:** low. **Fix** or **product call**.
- **Status:** the half turn seen in the fixture; the re-titled fold from the model run.

### TR-25 An address for an agent that does not exist shows an empty chat with a working message box
- **Where:** `/a/<unknown id>`.
- **What happens / expected:** title "Agent", notice "no such agent", message box offered, the link retried forever. Expected: a dead end that says so and offers the way out.
- **Reproduce:** offline Worker, `/a/nope`.
- **Why:** `Chat` renders for any id; `useTimeline` loops while mounted.
- **Severity:** low. **Fix.** (For [foundations/navigation.md](../foundations/navigation.md).)
- **Status:** seen, offline Worker, wide.

### TR-26 On touch, tapping a picture or a name inside a person's bubble also toggles its link-and-time line
- **Where:** a person's or agent's message with a picture or a linked name, on a phone.
- **What happens / expected:** the tap opens the viewer (or the agent) and flips the bubble's controls.
- **Reproduce:** fixture at 390×844, tap the attached picture.
- **Why:** `Said` has `onClick` on the whole bubble and nothing stops the press from reaching it.
- **Severity:** low. **Fix.**
- **Status:** seen, fixture, narrow.

### TR-27 Pictures the agent writes in Markdown are links; code is not coloured; raw HTML and formulas show as text
- **Where:** answers.
- **What happens / expected:** `![…](…)` is a link named by its description. An agent that wants to show a picture must use `send_file`, and then the picture is not beside the words about it. Headings in an answer are much larger than anything else on the page.
- **Reproduce:** fixture, the Markdown answer. Picture `narrow-markdown-table-events-reports-markers.png`.
- **Why:** `Answer` passes `components={imageLinks}` and no engines (`@earendil-works/elanor-markdown`).
- **Severity:** low. **Product call.**
- **Status:** seen, fixture, both sizes.

### TR-28 Find-in-page does not see anything inside a fold
- **Where:** the browser's own find (⌘F / Ctrl+F) in a conversation.
- **What happens / expected:** the inside of a closed fold is not on the page at all, so interim answers, commands, outputs, a child's report and an event's later lines cannot be found until each fold is opened by hand. The palette's search covers messages and answers only, never steps or reports.
- **Reproduce:** not tried.
- **Why:** `Fold` in `web/chat-rows.tsx` renders `{open && <div className="inside">…}`; `saidIn` in `src/said.ts` indexes people's and agents' messages and the agent's text.
- **Severity:** low. **Product call.**
- **Status:** read only.

## State machines

### T-A ★ The status of a call
- **Where:** `clients/pi-roam/chat-model.ts` `callRow`, `rowsOf` (the `live.partial` loop), `ABORTED`, `isGoing`; `src/timeline-view.ts` `toLiveTool`; `web/chat-rows.tsx` `CallWords`, `callNote`.
- **States:** writing, pending, running, parked, done, failed, stopped.
- **Made from:** whether a result entry exists; its `isError`; a regular expression on the end of its text ("[error] Tool … was aborted"); whether a live tool with that call id exists and its status (pi's `sleeping` and `waiting` both become `parked`); whether the call is still in `live.partial`.
- **Moves on:** entries arriving, the live object changing, the page keeping the chat (which deletes live tools).
- **Smells:** "no result and no live tool" is drawn as `failed`, which covers three unlike things: unknown (from before), the run died under the call, and a result on a page not loaded. `stopped` is told from `failed` by matching English text of the harness. `pending` and `writing` have no look of their own. → TR-4, TR-6.

### T-B ★ The newest turn: open or folded (refines P2)
- **Where:** `web/chat.tsx` `busy`, `away`, `isOpen` (set during render), `atEnd` (ref); `chat-model.ts` `withTurns`, `folded`, `wakes`.
- **States:** {folded, open} × {at the end, away} × {busy, at rest}; diagram in [chat/transcript.md](../chat/transcript.md#when-the-newest-turn-is-open).
- **Made from:** `busy` (itself one of two sources: the list's `status === "running"` until the live link answers, then `live.busy`), `away` (state) mirrored by `atEnd` (ref), `isOpen` (state).
- **Moves on:** busy changing (opens always; folds only if not away), a scroll event crossing 60 px, any wake row (moves which turn is "newest").
- **Smells:** opening ignores `away`, folding respects it (P2's rule says both do). The fold fires from a scroll handler. "Which turn is newest" changes when a wake row arrives mid-run, so the open turn can become a folded one while busy. `busy` has two definitions that disagree for `waiting_approval`. Folding re-creates rows under other keys, dropping every inner fold's state. → TR-2, TR-3, TR-7.

### T-C ★ Following the end, and going to a linked message
- **Where:** `web/chat.tsx` `atEnd`, `away`, `toEnd`, the `target` effect, `reached`, `arrived`, `isJumping`, `loadEarlier`; `web/hooks.ts` `useTarget`, `useEndSeen`.
- **States:** following (≤ 60 px from the end); away; looking for a target; loading earlier pages for it; arrived (outlined); gave up (at the end); plus "seen" allowed or not (`isJumping` blocks it).
- **Made from:** one ref and one state for the same fact (`atEnd` / `away`), `location.hash`, `reached` (ref), `arrived` (state), `action.pending`.
- **Moves on:** scroll events; any change of `rows` identity (including the 5-second list read); resize of the scroller or its content; sending; the hash changing; a page of entries arriving.
- **Smells:** the list poll is an input to scrolling (TR-8). `atEnd` and `away` can differ for a frame. Loading for a target shares the chat's single action slot, so "Show earlier messages" and menu actions are disabled meanwhile, and a failure leaves the jump stuck until entries change. "Gave up" is not a state anyone sees (TR-10). A target stays outlined for as long as the hash stays.

### T-D ★ The lines under the rows
- **Where:** `web/chat.tsx`, the block after `rows.map`.
- **States:** which of these show: approval cards, waiting bubbles, sending bubbles, "Working…" / "Making room in its memory…", the retry line, "The run ended:", the action notice, the started-agents line, the chips; and above the dock, the link's notice.
- **Made from:** `busy`, `lastKind` (the kind of the newest non-made row), `live.compacting`, `live.retry`, `live.failure`, `action.problem`, `problem`, `live.queued`, `onTheirWay`.
- **Smells:** the status phrase depends on what kind of row happens to be newest (TR-5). The retry line and "Working…" can both show. The failure line depends on `lastKind !== "error"` and on live state that is not kept (TR-4). Three different red texts (retry, run ended, notice) and two notices (the action's inside the column, the link's above the dock) have no order of importance.

### T-E A fold
- **Where:** `web/chat-rows.tsx` `Fold`; `web/reveal.ts` `revealed`.
- **States:** closed; open by hand; opened by a link (`target` inside it); closed by hand after a link opened it.
- **Made from:** `{open, target}` kept per fold, compared with the current target during render.
- **Smells:** state lives in the component, so it is lost whenever the row is re-keyed (turn folds, an earlier page loads). The inside is not rendered while closed, so in-page find does not see folded text.

### T-F A shortened call
- **Where:** `web/chat-rows.tsx` `CallRow` (`full`, `useAction`), `unclipped`; `src/timeline-view.ts` `shorten`.
- **States:** whole already; shortened; fetching; whole; failed (notice, button back).
- **Smells:** per row, lost when the row is re-created; no way back; the flag is per entry, not per call (TR-22).

### T-G What the page knows of a conversation
- **Where:** `web/hooks.ts` `useTimeline` (`timeline`, `known`); `chat-model.ts` `joinKnown`, `withPage`; `src/timeline.ts` `applyTimelineEvent`; `src/timeline-view.ts` `TimelineFeed`; `pi-durable` view window (newest 50 entries, growing to 100, then cut back to 50).
- **States:** nothing; a window with or without "earlier"; a window plus loaded earlier pages; after a reconnect either joined (the snapshot's `earlier` is an entry the page has) or replaced (loaded pages dropped).
- **Smells:** two copies of the entries (`timeline.entries` and `known.entries`) with different joining rules. Replacement after a long disconnect moves the reader with no sign. The page never drops entries while a chat stays open, so a day-long chat holds everything.

### T-H A before-and-after pair
- **Where:** `web/before-after.tsx` (`shape`, `playTogether`, `pauseTogether`).
- **States:** shape tall (also "unknown"), wide, strip; for recordings: both paused, both playing, one ended.
- **Smells:** "unknown" and "tall" are one value; the last picture to load decides the shape for both.

### T-I The picture viewer
- **Where:** `web/pictures.tsx` (`viewer` handle, `open`).
- **States:** closed; open on picture *i* of the group it was opened from.
- **Smells:** the group is whatever shares a DOM parent, so it is defined by layout. Not in the address or history.

### T-J A person's bubble on touch
- **Where:** `web/chat-rows.tsx` `Said` (`showsActs`), `web/page.css` (`@media (hover: none)`).
- **States:** controls hidden; shown by a tap; shown because linked.
- **Smells:** any tap inside toggles (TR-26); answers have no such state.

## Corrections

- **foundations/turn-model.md, "Stop":** "the turn's partial answer is lost". Seen otherwise in the offline Worker: the text written so far is committed as an entry and shows as an ordinary answer (TR-1). The table "What the owner is left with" should add, for Stopped, "the answer as far as it was written, unmarked".
- **state-machines.md, P2 rule:** "the newest turn opens when the agent becomes busy and folds when it stops, but only if the owner is at the end". Only the folding waits for the owner to be at the end; opening happens wherever they are (`busy || !away`).
- **glossary.md, "Turn":** "only the waking message, what the turn *made*, and the last answer stay in view". Also staying: every answer directly before the last one, anything after the last answer (steps, their made things, an error), and, for a turn with no answer, its last step. A turn also starts at every report and event, including a watchdog note that arrives mid-run, so "between one thing that wakes an agent and the last answer to it" is not what the page folds when the agent is interrupted.
- **glossary.md, "Step":** "Steps between two answers show as one line ("Ran 3 commands, read 2 files…") that opens". A single step shows as itself with no summary; the newest line of a working agent shows the current step in place of the count.
- **glossary.md, "Message":** six kinds are listed as shown differently. On the page there are three looks: a bubble (the owner's, a member's, another agent's, differing only in a name line), a report line, and an event line (GitHub, Cloudflare, schedule and watchdog alike).
- **glossary.md, "Entry":** "Links to a message (`#m12`)… are entry numbers". Only messages (`#m<entry>`) and answers (`#m<entry>-<part>`) can be linked; a link to any other entry lands at the end.
- **foundations/objects.md, "Parents and children":** "under the turn that started them, a "Started *N* agents" fold and a live line per child". With one child there is no fold, only the line; the fold appears from two. The live summary line ("*N* agents · 1 working") is at the very end of the conversation, not under the turn.
- **foundations/agent-states.md, run state table, `failed`, "In the chat":** add that the line is not shown in a chat *from before* (it is live state, which the tab does not keep).
- **foundations/navigation.md, "Staying up to date":** "A notice shows above the message box only for an error that was not the page's own doing" is right; worth adding that the notice sits beside a conversation whose live rows still look live (TR-17), and that an unknown agent's address keeps a message box (TR-25).
