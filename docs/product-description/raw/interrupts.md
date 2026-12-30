# Raw: interrupts (the hands-on, cross-cutting pass)

From driving the page with `agent-browser` in the offline Worker (`npm run dev:offline`, real Worker, stand-in model at 30 ms a word) and the preview (`node scripts/preview-page.mjs`, also with `PREVIEW_SLOW_MS=800`), at 1440×900 and 390×844. The rows are in the long form of `cross-cutting/interrupts.md` on the `product-description` branch; row numbers below ("row 4.4") point there. What became of each entry is in [verdicts/interrupts.md](../verdicts/interrupts.md). The phone-and-desktop half of this cluster is in [raw/phone-and-desktop.md](phone-and-desktop.md) (PD-1 to PD-31, PD-M1 to PD-M8).

Where another cluster already filed the same thing, the entry says so and gives only what this pass adds. Entries marked **new** were not found in any other raw file when this was written.

Recipes used throughout:

- A long run: send a message of *N* words; the stand-in answers "You said: …" at 30 ms a word (1,500 words is 45 s).
- An approval: a message with the two lines `/tool_search {"query":"superhuman send email"}` and `/superhuman__send_email {"to":"a@example.com","body":"Hello"}`.
- A child: `/agent_start {"task":"<900 words>","wait":true}`.
- A schedule: `/schedule {"action":"add","in_minutes":1,"message":"Time for tea"}`.
- Server gone: `kill -TERM` the `node offline/start.ts` process; back: `npm run dev:offline` again (state is kept in `.cloudflare/offline`).
- Server silent: `kill -STOP` the `workerd serve` process; `kill -CONT` to thaw.
- Signed out: in the page, `window.fetch = async () => new Response("", { status: 401 })`.
- Hidden: `agent-browser tab new` / `tab t1` (the other tab's `visibilityState` does become "hidden").

## Triage candidates

### IN-1 Suggested replies arrive after "Ship", "Review" and "Next" and take their places
- **Where:** the next steps above the message box, in the seconds to a minute after a run ends in an agent with changes in a repository.
- **What happens / expected:** the row is built in three steps. Measured at 390 px: during the run "Next *name* ›" alone at x 62–366; when the run ends "Ship" 12–70, "Review" 78–171, "Next" 179–483; when the list brings the judge's replies "Yes" 12–81, "No" 89–154, "Ship" 171–229, "Review" 237–331, "Next" gone. "Yes" (sends at one press) is where "Ship" (arms only) was; "No" is where "Review" was; "Review" (sends at one press) is where "Next" (navigates) was. Expected: a button does not change into another under a finger.
- **Reproduce:** `PREVIEW_SLOW_MS=800 node scripts/preview-page.mjs 4174`; 390×844; open `/a/asks`; send any message; watch the row for 6 s. Pictures `../pictures/interrupts/next-steps-before-replies-narrow.png`, `next-steps-after-replies-narrow.png`.
- **Why:** `web/next-steps.tsx` renders `offered` (replies) first, then Archive, Ship, Review, `onward`; `web/chat.tsx` gives it `replies={repliesAt(read, agent)}`, which needs the list's `saidThrough` (5 s poll) and the judge (up to a minute), while `lands` only needs `!busy` from the stream and `next` needs nothing.
- **Severity:** high (one press doing another thing; sends without confirmation). **Fix.**
- **Status:** seen, slow preview, 390×844 (positions logged every 50 ms) and the same order at 1440×900. Same as NS-1 in `raw/approvals.md`; this adds the third step ("Next" first, during the run) and the measured positions.

### IN-2 When a run ends under the open bottom sheet, "Archive" lands where "Stop it and its agents" was
- **Where:** the bottom sheet (⋯) on a narrow page, open while the agent works.
- **What happens / expected:** while working the items' tops are Rename 602, Put in a project 648, Pin 694, Mark as unread 740, Stop it and its agents 786. When the run ends the sheet grows one row and everything moves up 50 px: Rename 552, Put in a project 598, Pin 644, Mark as unread 690, Compact the conversation 736, Archive 786. So a press aimed at "Stop it and its agents" archives (one press, no confirmation, and the page leaves for the list); one aimed at "Mark as unread" compacts the conversation; one aimed at "Pin" marks unread and leaves for the list. Expected: an open sheet keeps its items in place.
- **Reproduce:** offline, 390×844; send 1,500 words; press ⋯; wait for the end. Pictures `sheet-while-working-narrow.png`, `sheet-after-run-ended-items-moved-narrow.png`.
- **Why:** `web/chat.tsx` `ownItems`: `busy ? [stop] : [compact]`, then `mayArchive ? [archive] : []`, with `mayArchive = !archived && !busy && canArchive(...)`; the sheet is anchored at the bottom, so one more item moves all the others.
- **Severity:** high (one action doing another; archive and compact are not undone in place). **Fix.**
- **Status:** seen, offline, 390×844. `raw/header.md` H-4 has the Stop/Compact swap in one slot; this adds that at the end of a run every item moves and which lands where.

### IN-3 Stop leaves a waiting approval behind; the agent can then be neither stopped nor archived
- **Where:** the Stop button, and "Stop it and its agents", on an agent parked on an approval.
- **What happens / expected:** the tool line gains "stopped"; the card "Waiting for your approval … Approve / Refuse" stays; the row stays "? … Waits for your approval" and counts in "Needs you". After the Stop button the list still says `waiting_approval`, the box shows a greyed Send (nothing to stop), there is no Archive, and `POST /agents/<id>/archive` answers "still running: *name*". Expected: the approval ends with the run.
- **Reproduce:** offline; start the approval recipe; open the agent; press Stop. Pictures `stop-leaves-approval-card-narrow.png`, `stopped-agent-still-waits-for-approval-wide.png`.
- **Why:** `src/agent.ts` `abort` and `stop` only call `harness.abort()`; nothing touches `Control`'s `approvals` table. `src/control.ts` `reportAgentState` paints `waiting_approval` whenever an undecided approval exists and the report is not `stopped`. `clients/pi-roam/shared/agent-tree.ts` `canArchive` counts `pendingApprovals > 0` as busy.
- **Severity:** high (a dead end for up to 24 hours). **Fix.**
- **Status:** seen, offline, both sizes, both kinds of stop. Same as AP-1, SE-17, L2.

### IN-4 "Approve" on the card left by a stop is accepted and nothing happens
- **Where:** the card of IN-3.
- **What happens / expected:** "Approve" removes the card; 5 s later the row loses its "?"; the conversation's last line is still the call marked "stopped" (transcript: "Tool superhuman__send_email was aborted"). No email, no word. Expected: to be told the approval did nothing, or no card.
- **Reproduce:** continue IN-3; press "Approve".
- **Why:** `web/approvals.tsx` `decide` posts and hides; the Worker records the decision for a call that no longer waits.
- **Severity:** high (silently different from what was confirmed). **Fix.**
- **Status:** seen, offline, 1440×900. Same as AP-2. Not checked: the stand-in mail server's own record of what was sent.

### IN-5 Stop in one tab takes the other tab's unsent message into its own box; the other tab is told nothing (**seen with two tabs**)
- **Where:** the same working agent open in two tabs or on two devices, each with a steer waiting.
- **What happens / expected:** after Stop in tab one its box holds "steer from tab one", a blank line, "steer from tab two". In tab two both waiting messages vanish from under the conversation, "Working…" goes, the box is empty with a greyed Send. Expected: each device gets back what was written on it, or the other is told where its message went.
- **Reproduce:** offline, two tabs on one agent; send 1,500 words; send one short message from each tab while it works; press Stop in tab one; look at tab two.
- **Why:** `web/chat.tsx` `stop` reads `live.queued` (every waiting message of the conversation) and returns all of the owner's to the `MessageBox` that pressed; `src/agent.ts` withdraws them for everyone.
- **Severity:** medium (work moves to another device without a word; lost if that device is then closed before saving). **Fix / product call.**
- **Status:** seen, offline, 1440×900, two tabs. `raw/composing.md` SE-2 and SE-16 state it from the code and the CLI; this is the two-tab sighting.

### IN-6 An action that ends in a move moves the page from wherever the owner has gone since (**new**)
- **Where:** starting a new agent; archiving from the title bar. By the same code, read only: "Mark as unread" (goes to `/`), "Archive" among the next steps (goes to the next agent with news).
- **What happens / expected:** (a) at `/new`, Enter, then a click on another agent 0.3 s later: the other chat shows, and about 2 s later the page jumps to the new agent, replacing that history entry. (b) archive icon pressed twice, then a click on another agent and typing in its box: 2.5 s later the page is at `/` ("New agent" on wide) with the cursor in "Describe a task"; the half-typed text is off screen (kept as that agent's draft). Expected: to stay where they went.
- **Reproduce:** slow preview (`PREVIEW_SLOW_MS=800`), 1440×900. (a) `/new`, type a task, Enter, click "Trains to Lisbon" at once. (b) open "Compare hosting prices", press the archive icon twice (more than 250 ms apart), click "Trains to Lisbon" at once, type.
- **Why:** `web/new-agent.tsx` `send`: `await api.start(...)`, `await onStarted()`, `go(\`/a/${id}\`, true)` with no check that the screen is still shown. `web/chat.tsx` `archive`: `await api.archive(id); await refresh(); toList()`; the unread item: `await api.seen(id, 0); go("/")`; next steps' `onArchive`: `go(...)` after two awaits.
- **Severity:** medium (yanks the owner out of what they are doing; with typing in progress the cursor lands in a different box). **Fix.**
- **Status:** (a) and (b) seen, slow preview, 1440×900; the other two read only.

### IN-7 A server that has gone silent is never mentioned in the chat, and is "signal timed out" in the list after half a minute (**new as seen**)
- **Where:** any open chat while the Worker accepts connections and does not answer.
- **What happens / expected:** for 25 s nothing changes: "Working…" pulses, the row spins, Stop is offered, the answer stands still. Between 25 and 40 s the list shows a red "signal timed out". The chat shows nothing for the whole 85 s tried (its stream is reopened silently at 45 s and again). Expected: within seconds, in words a person wrote, in the place the owner is looking.
- **Reproduce:** offline, 1440×900; send 2,500 words; after 5 s `kill -STOP $(pgrep -f "workerd serve")`; watch 85 s; `kill -CONT`. Picture `server-silent-70s-nothing-says-so-wide.png`.
- **Why:** `web/hooks.ts` `useTimeline`: silence aborts `attempt`, and `if (!attempt.signal.aborted) setProblem(...)` skips the notice for the page's own aborts; `SILENT_MS = 45_000`. `problemOf` turns only `TypeError` into "Can't reach the server."; `AbortSignal.timeout` (30 s, `web/api.ts`) raises a `TimeoutError` whose message is shown as it is.
- **Severity:** high (state shown wrongly, affects every chat on a bad connection). **Fix** (copy) and **product call** (what "cut off" looks like).
- **Status:** seen, offline, 1440×900. `raw/transcript.md` TR-17 and `raw/list.md` L28 have the refused-connection case; SE-14 has the raw words for a failed send.

### IN-8 With the server unreachable the page says so up to three times and still says "Working…"
- **Where:** an open chat when the Worker refuses connections.
- **What happens / expected:** 2 s after the server stops: "Can't reach the server." above the rows and again above the message box; "Working…" pulsing, the spinner in the row, "Working 1", Stop offered, the answer frozen mid-word. Stop adds a third identical line in the box frame and stays. Expected: one statement; nothing presented as present fact.
- **Reproduce:** offline, 1440×900; send 1,500 words; after 8 s kill the server; press Stop; type and press Enter. Pictures `server-down-chat-still-says-working-wide.png`, `server-down-after-stop-and-send-wide.png`.
- **Why:** three independent `problem` states (`useAgents`, `useTimeline`, `useAction` in `MessageBox`), each drawn by its own `Notice`; `busy` comes from the last `live` the stream delivered.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline, 1440×900. Overlaps TR-17.

### IN-9 The notice in the message box outlives the outage (**seen for Stop and Send, also after "offline"**)
- **Where:** the box, after a Send or Stop that failed.
- **What happens / expected:** after the server was back, the list's notice went within one read, the chat's 6 to 14 s later, and the box's "Can't reach the server." stayed (48 s later, after the run had finished) until the box was edited. Expected: gone when the link is back, or tied to the message it is about.
- **Reproduce:** continue IN-8; restart the server; wait. Picture `server-back-box-notice-stays-wide.png`.
- **Why:** `web/message-box.tsx`: `failed` is cleared only in `onValueChange` and on the next submit; `useAction`'s `problem` only when another action runs.
- **Severity:** low. **Fix.**
- **Status:** seen, offline, 1440×900. Same as SE-14.

### IN-10 A run cut by a server restart starts over and leaves the cut answer standing as a second answer (**new**)
- **Where:** a conversation whose Worker restarted while the agent was writing.
- **What happens / expected:** after the server came back the run resumed by itself; the conversation then held, for one message, an answer cut at "…word257" (1,899 characters, with a time and copy, quote and link) and under it the whole answer written again from the start (12,399 characters). Nothing marks the first as cut or says the run was started again. Expected: one answer, or a mark.
- **Reproduce:** offline; send 1,500 words; after 8 s kill the server; start it again; read the end of the conversation (also `GET /agents/<id>/transcript`).
- **Why:** not read to the bottom; the partial text is committed as an entry when the run is interrupted (as after Stop, TR-1) and `src/agent.ts` `#reconcile` restarts a run that has no end.
- **Severity:** medium (for a real model the second attempt may differ from the first, and both stand). Whether a production deploy does the same was not seen (inference: the same code path). **Product call.**
- **Status:** seen, offline, 1440×900.

### IN-11 A stopped run's cut answer looks finished
- Seen again from the page's own Stop button (row 1.1): cut at "…word509", kept across a reload, no mark; the row has no mark and no line. Same as TR-1, SE-8. **Status:** seen, offline, 1440×900.

### IN-12 A reader scrolled up is not told that the run ended
- **Where:** a chat during a run, scrolled more than 60 px from the end.
- **What happens / expected:** wide: nothing changes in the chat column; only the list's row does (≤ 5 s). Narrow: the Stop square becomes a greyed Send arrow and an archive icon appears in the bar; nothing else. "Scroll to the end" looks the same with and without something new below. Expected: a sign that it finished or that there is more below.
- **Reproduce:** offline; send 1,500 words; scroll up; wait. Picture `run-ended-while-scrolled-up-narrow.png`.
- **Why:** `web/chat.tsx`: `away` only shows the `to-end` button; "Working…" is the last row of the conversation.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline, both sizes. Related: TR-9.

### IN-13 An agent is marked read by a reload, by a run ending behind the sheet, and by a tab shown for a second
- **Where:** the unread state of the open agent.
- **What happens / expected:** (a) reading an unread answer from its top, reload: the chat reopens at the end and the agent is read 3 s later. (b) the run ends while the bottom sheet covers the chat: never unread. (c) a hidden tab is shown: the answer that arrived meanwhile is read within a second. Expected: unread until the owner has had a chance to read it.
- **Reproduce:** offline. (a) 1440×900; let a 1,500-word answer end while scrolled up (row is bold with a blue dot), reload, read the row. (b) 390×844; open ⋯ during a run, wait, `GET /agents`: `unread` never true. (c) two tabs; send through the API while the chat's tab is hidden; switch back.
- **Why:** `web/hooks.ts` `useEndSeen`: an `IntersectionObserver` on the end marker plus `visibilityState`; a scrim is not an obstruction to it; a fresh chat always opens at the end (`atEnd` starts true).
- **Severity:** medium. **Product call.**
- **Status:** seen, offline. The general rule is filed from `foundations/agent-states.md`; (a) and (b) are new sightings.

### IN-14 A box that is already open never takes the draft written elsewhere, and reopening it replaces its own text
- **Where:** one agent open in two tabs or devices.
- **What happens / expected:** see row 11.1: an open, untouched box stays empty for as long as it is open while the other tab's draft is saved; leaving and reopening the chat adopts the newer draft, also over this tab's own older text. Expected: one of the two models, visibly.
- **Reproduce:** preview (the built page), two tabs on `/a/daily`; steps of row 11.1.
- **Why:** `web/message-box.tsx`: `newerDraft` runs once per mount and only if `!isTouched`; `web/draft.ts` compares `at` timestamps.
- **Severity:** low to medium. **Product call.**
- **Status:** seen, preview, 1440×900. Related: CO-1, CO-11, CO-14 (CO-14's development-build artefact was met here too and is why this was done in the preview).

### IN-15 No Stop while the box holds text
- Seen at both sizes (row 1.2). Same as SE-6. **Status:** seen, offline.

### IN-16 A wake while the owner is writing an answer changes what the answer is to, and the page says nothing near the box
- **Where:** an agent at rest with a question, a schedule due, the owner typing.
- **What happens / expected:** the schedule's row and a new answer appear above; the box keeps text and cursor; the row's line is replaced. Send now delivers the text as an answer to something else (or steers, if pressed during the run). Expected: a sign at the box.
- **Reproduce:** offline; the schedule recipe; open the agent; type; wait a minute.
- **Why:** `src/agent.ts` `#runAsked` clears the outcome on any accepted message; `MessageBox` knows only `busy`.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline, 1440×900 (the moment itself passed between two 5-second looks; the before and after were read). Related: the stale "Yes" in the pilot.

### IN-17 A filter with nothing left shows an empty list and stays on
- Seen: "Working 0", pressed, no rows, no words (row 3.5, picture `filter-working-0-empty-list-wide.png`). Same as L11. **Status:** seen, offline, 1440×900.

### IN-18 The sheet's open state outlives the layout
- Seen: sheet open at 390, widen to 1440 (gone), back to 390: open again by itself (row 13.1). Same as PD-10. **Why:** `showMore` stays true; the drawer is only rendered `narrow &&`. **Severity:** low. **Status:** seen, offline.

### IN-19 On a reload "Loading…" and "Working…" show together, and an agent waiting for approval offers Send where Stop was
- **Where:** the first moments of a chat after a reload (longer in the development server; a moment in the built page).
- **What happens / expected:** working agent: "Loading…" with "Working…" under it and Stop. Approval waiting: "Loading…", the card, and a greyed Send until the stream answers. Expected: one line; Stop throughout.
- **Reproduce:** offline, 1440×900; reload a chat 6 s into a run; reload the chat of the approval recipe.
- **Why:** `web/chat.tsx`: `busy = live === undefined ? agent?.status === "running" : live.busy`, which is false for `waiting_approval`; "Loading…" is drawn whenever `live === undefined`.
- **Severity:** low. **Fix.**
- **Status:** seen, offline, 1440×900. The `waiting_approval` half is in `state-machines.md` P1.

### IN-20 A sign-out met while typing is never retried by the page (**new**)
- **Where:** the page after the sign-in ran out while the cursor was in a field.
- **What happens / expected:** "You're signed out." with "Sign in" in the list; no reload, and none later when the cursor has left the field. The list stays as last read and every press fails until "Sign in" is pressed. With no field focused the page reloads itself within one list read. Expected: the same recovery once nobody is writing.
- **Reproduce:** type in a message box; in the console `sessionStorage.removeItem("signed-in-at"); window.fetch = async () => new Response("", { status: 401 })`; wait 7 s; blur the box; wait again.
- **Why:** `web/hooks.ts` `useSignInAgain`: one effect keyed on `[signedOut]`; it runs once when that turns true and returns if a field has focus.
- **Severity:** low. **Fix.**
- **Status:** seen, offline, 1440×900. Draft restored after "Sign in": seen in the preview.

### IN-21 Stop on a parent leaves its child working, and the child's answer then goes nowhere
- **Where:** a parent waiting on a child (`wait: true`), stopped with the Stop button.
- **What happens / expected:** parent at rest, no mark, no line; "Working 1" still in the filters; "1 agent · 1 working" under the parent's conversation. When the child ends 25 s later the parent stays at rest; nothing is unread; the child's answer is only in the child's chat. Expected: Stop to say what it left running; the answer to arrive.
- **Reproduce:** offline, 1440×900; the child recipe; open the parent; press Stop; wait.
- **Why:** `abort` ends one agent's run; the parked `agent_start` call is aborted, so the child's result has no waiting call (the foundation's "restarts at once on a kept message" did not happen here).
- **Severity:** medium. **Product call.**
- **Status:** seen, offline, 1440×900. Related: L1, L18.

### IN-22 After a card is decided, its row says "Waits for your approval" until the next list read
- Seen: card gone at once, row and "Needs you 2" unchanged 1 s later (row 5.3). **Why:** `web/approvals.tsx` `decide` hides locally and does not call `refresh`. **Severity:** low. **Fix.** **Status:** seen, offline, 1440×900. Mirror of AP-9.

### IN-25 The open agent's row lags its chat
- Seen: 1.5 s after sending, chat "Working…" with Stop, its row "? … You said: Hello there", "Needs you 1" (row 4.9). Same as L24. **Status:** seen, offline, 1440×900.

### IN-26 A second press later than about a second after Send is a Stop
- Measured on the slow preview: greyed Send 0.03–0.93 s, Stop from 0.93 s. Same as SE-7. **Status:** seen, slow preview.

### IN-27 "Next *name* ›" leads away from an agent that has just become unread, and shows during a run
- **Where:** narrow page, next steps.
- **What happens / expected:** the button shows while the agent works and stays when its run ends unread with the reader scrolled up. Expected: not to be pointed elsewhere while this agent has something unread.
- **Why:** `web/chat.tsx`: `next={narrow && agent?.needsYou === undefined ? news[0] : undefined}`; `web/next-steps.tsx` shows `onward` whenever no replies are offered, busy or not.
- **Severity:** low. **Product call.**
- **Status:** seen, offline and slow preview, 390×844.

## State machines

### IM1 ★ The page's three links and their notices
- **Where:** `web/hooks.ts` `useAgents` (`problem`), `useTimeline` (`problem`, `fresh`, `isFromBefore`, `attempt`), `useAction` (`problem`) in `MessageBox`, `ApprovalCard`, `NextSteps`, `Chat`; `web/notice.tsx`.
- **States:** the diagram in `cross-cutting/interrupts.md`: all up; list late; chat cut and said; chat cut and unsaid; an action failed. They are independent, so the page can be in any product of them.
- **Moves on:** a refused connection (said, at once), silence (list: said after 30 s in the browser's words; chat: never said), a press that fails, a read that succeeds, an edit of the box.
- **Combinations nobody chose:** three identical notices; a notice about a failure that is over (box) beside a live link; "list late" with a chat that streams (seen under `set offline`); "Working…" with Stop offered in every cut state. No state means "what you see may be old".

### IM2 ★ Things that navigate when a request returns
- **Where:** `web/new-agent.tsx` (`send`), `web/chat.tsx` (`archive`, the unread item, `onArchive`, `onNext`).
- **States:** request on its way and the owner still on the screen; request on its way and the owner elsewhere; returned.
- **Smell:** the second state is not represented; the move happens from wherever the page is (IN-6).

### IM3 ★ The order in which the next steps arrive
- **Where:** `web/chat.tsx` (`busy`, `read`, `repliesAt`, `news`), `web/next-steps.tsx`, `web/changes.tsx`.
- **States seen, in order after a send:** nothing (sending) → "Next" alone (working, narrow) → "Ship, Review, Next" (run ended; stream) → "Yes, No, Ship, Review" (list read after the judge). After a reload of an agent at rest: "Yes, No" → "Yes, No, Ship, Review" (Changes read), the row moving up 38 px on wide.
- **Smell:** four inputs with four different clocks (stream, Changes request, list poll, judge) feed one row whose order is fixed left to right (IN-1). Refines P8.

### IM4 ★ A stopped run with an approval
- **Where:** `src/agent.ts` `abort`/`stop`, `src/control.ts` `reportAgentState` and the `approvals` table, `clients/pi-roam/shared/agent-tree.ts` `canArchive`, `web/chat.tsx` `busy`.
- **States seen:** parked on approval (list `waiting_approval`, chat busy) → Stop → list `waiting_approval`, chat not busy, card showing, not archivable → Approve or Refuse → at rest, nothing run. With "Stop it and its agents": list `stopped` with `needsYou: approval` and the card.
- **Smell:** "busy" has two owners that disagree for up to 24 h. Extends M1, M5.

### IM5 The bottom sheet across widths
- **Where:** `web/chat.tsx` `showMore`, `narrow`.
- **States:** closed; open and shown (narrow); open and not rendered (wide); the item list depends on `busy` and `mayArchive` live (IN-2, IN-18).

### IM6 Sign-in again
- **Where:** `web/hooks.ts` `useSignInAgain`, `sessionStorage["signed-in-at"]`.
- **States:** signed in; signed out and reloading; signed out, held because a field had focus (terminal until "Sign in"); signed out, reload tried within the last minute (terminal until "Sign in").
- **Smell:** the held state has no exit of its own (IN-20). Refines P17.

### IM7 Withdrawn messages across tabs
- **Where:** `web/chat.tsx` `stop`, `src/timeline.ts` `queued`.
- **States of a waiting message:** shown in every tab → Stop pressed in tab A → in A's box; gone everywhere else. Extends P4, M10.

## Corrections

- **`foundations/navigation.md`, "Staying up to date": "a chat that is merely reconnecting shows nothing".** True only for the page's own reopenings (silence, a stale link on return). When the server refuses the connection, "Can't reach the server." shows above the message box within 2 s and stays until a retry succeeds (seen, offline). When the server is silent the chat shows nothing and the list shows "signal timed out" (seen).
- **`foundations/navigation.md`, the table "What is kept": "A message being sent … survives reload: yes: it reappears in the box".** With an answer that came back before the reload took effect, the box was empty and the message delivered once (seen four times, offline). It reappears, and can then be sent twice, when the answer is slow (SE-5).
- **`foundations/navigation.md`, "Sign-in": "reloads itself … never while the cursor is in a field".** And not afterwards either: once skipped, it is not tried again (IN-20).
- **`foundations/navigation.md`, "Not while hidden" (the list).** Right for the list. The chat's stream stays open in a hidden desktop tab and the conversation is complete on return (seen).
- **`foundations/turn-model.md`, "Stopping the run": "the turn's partial answer is lost".** Kept as an ordinary answer (seen from the page's Stop; also TR-1, and the same after a server restart, IN-10).
- **`foundations/turn-model.md`, the technical note that a run stopped while a child's report waits "starts again at once".** With a child started `wait: true` and still working at the Stop, the parent stayed at rest when the child ended (seen, IN-21). The note may hold for reports already queued; not seen.
- **`foundations/agent-states.md`, "How fresh each place is": the open agent's own row "ahead of the list".** Not in the page (seen, row 4.9; `withLive` is called by nothing in `web/`). Already in `raw/list.md`.
- **`glossary.md`, "Stopped" and "Withdrawn": "if this person wrote it, put back in the message box".** Put back in the box of the tab that pressed Stop, whichever of the owner's tabs or devices wrote it (seen, IN-5).
- **`glossary.md`, "Cut off": "The chat keeps showing what it had".** It also keeps showing "Working…" and offering Stop (seen); worth saying in the definition, since that is what a person reads as "live".
- **`goal.md`, "Things already established": nothing contradicted** beyond the above; the 5 s list read, the 0.7 s draft save and the 45 s silence were each consistent with what was timed.
