# Raw: approvals and next steps (`approvals` cluster)

Hand-back for [chat/approvals.md](../chat/approvals.md) and [chat/next-steps.md](../chat/next-steps.md). "Offline Worker" means `npm run dev:offline` at `http://localhost:8788` with the stand-in Superhuman and model; "preview" means `node scripts/preview-page.mjs 4173`. Sizes are 1440×900 (wide) and 390×844 at 2× (narrow), on 2026-12-26. Pictures are in `pictures/approvals/`.

To get an approval in the offline Worker: start an agent with the two lines `/tool_search {"query":"superhuman send email"}` and `/superhuman__send_email {"to":"a@example.com","body":"Hello"}`.

## Triage candidates

### AP-1 Stopping a run leaves its approval pending: the card stays, the row says "Waits for your approval", and the agent cannot be archived for up to a day
- **Where:** the chat's Stop button (or `cloud-agents abort`) while an approval card shows; afterwards the list, the chat and the ⋯ menu.
- **What happens / expected:** the tool step shows "stopped" and the message box shows Send, but the card stays with live buttons, the row keeps "?" and "Waits for your approval", run state stays `waiting_approval`, "Needs you" keeps counting it, "Archive" is not offered and `POST /agents/<id>/archive` answers "still running: *name*". Nothing runs. It lasts until the owner presses a button on the dead card or 24 h pass. Expected: stopping the run withdraws what the run was asking for.
- **Reproduce:** start the agent above, open it, press Stop, wait 5 s. Picture `narrow-card-stays-after-stop.png`.
- **Why:** approvals live in `Control`'s `approvals` table and nothing deletes or decides them on abort (`src/agent.ts` `abort` only aborts the harness). `src/control.ts` `reportAgentState` then takes `max(report.pendingApprovals, count of undecided unexpired rows)` and rewrites any status but `stopped` to `waiting_approval`.
- **Severity:** high (a dead end; state shown wrongly; blocks archive). **Fix.**
- **Status:** seen, offline Worker, narrow and wide.

### AP-2 "Approve" on a card whose run was stopped is accepted and nothing is sent
- **Where:** the card left behind by AP-1 (page, Slack, CLI, Pi alike).
- **What happens / expected:** the card disappears as after any approval; the approval is recorded as approved and delivered (`approvals --all` shows "approved"); the email is not sent; the conversation ends in "Tool superhuman__send_email was aborted"; the row has no mark and no line. Expected: either the card is gone already, or the owner is told that nothing ran.
- **Reproduce:** AP-1, then press "Approve".
- **Why:** `src/index.ts` records the decision and calls `Agent.decide`, which signals a tool task that no longer exists; the result (`delivered`) is returned and `markApprovalDelivered` runs whatever it was.
- **Severity:** high (silently different from what was confirmed). **Fix.**
- **Status:** seen, offline Worker, narrow.

### AP-3 After a stop, the same call asked again gives two identical cards, one of which does nothing
- **Where:** the chat of an agent whose approval-parked run was stopped and which was then asked to do the same thing.
- **What happens / expected:** two cards with the same tool, arguments and deadline to the minute; the upper is live, the lower is dead; pressing the lower removes it and the agent stays parked. Expected: one card.
- **Reproduce:** start the agent, `abort`, send `/superhuman__send_email {...}` with the same arguments, open the chat. Picture `narrow-two-identical-cards-one-from-a-stopped-run.png`.
- **Why:** the approvals table is keyed by (key, agent, task); the new run's tool task has a new id, the old row is still undecided, `web/approvals.tsx` shows every pending row of the agent.
- **Severity:** high (one action looking like two; a press that does nothing). **Fix** (follows from AP-1).
- **Status:** seen, offline Worker, narrow.

### AP-4 A stopped agent, and even an archived one, keeps its card and its "?"
- **Where:** the list after "Stop it and its agents" / `cloud-agents stop` / `!stop` / `agent_stop` on an agent with an approval pending; and after archiving that agent from the CLI or another agent.
- **What happens / expected:** run state is `stopped` with `pendingApprovals: 1` and `needsYou: "approval"`; the row shows "?" and "Waits for your approval"; the card stays above the list. The page offers no "Archive" (its check counts pending approvals) but the Worker allows it (its check looks only at the run state), so `cloud-agents archive` works: the card then belongs to an archived agent, and the folded "Archived 1" heading shows a "?". Expected: none of this.
- **Reproduce:** start the agent, `cloud-agents stop <id>`, look; then `cloud-agents archive <id>`, look. Pictures `narrow-card-and-row-for-a-stopped-agent.png`, `wide-card-for-an-archived-stopped-agent.png`.
- **Why:** `src/outcome.ts` `attentionOf` returns `needsYou: "approval"` before it looks at `archived` or `stopped`; `src/control.ts` `archiveAgentTree` uses `isAgentBusy(status)`; `clients/pi-roam/agent-tree.ts` `canArchive` uses `status` or `pendingApprovals > 0`. Two definitions of "may be archived".
- **Severity:** medium. **Fix.**
- **Status:** seen, offline Worker, both sizes.

### AP-5 A message written while an approval waits cannot be read before the decision, and nothing says so
- **Where:** the message box of an agent whose card shows.
- **What happens / expected:** the message is accepted and sits under the card as "Sending to the running agent" for as long as the approval is undecided (up to 24 h). On "Approve" the call runs as first written and only then the agent reads the message. Seen with "Also copy me in": the email went without the change. Expected: a person who answers an approval request with words expects them to count before the action.
- **Reproduce:** start the agent, open it, type a correction, Enter, press "Approve". Picture `wide-message-sent-while-approval-waits-is-not-read.png`.
- **Why:** the run is parked inside `beforeTool` (`src/approvals.ts`), which wakes only on the approval signal or the deadline; a steer is read at the agent's next step.
- **Severity:** high (silently different from what the owner believed they had arranged). **Product call.**
- **Status:** seen, offline Worker, wide.

### AP-6 The page cannot say why it refuses
- **Where:** "Refuse" on a card.
- **What happens / expected:** the agent is told "Your owner refused this, so it was not run." with no reason. The CLI takes `refuse <key> [reason...]`; Slack always sends "Refused from Slack"; Pi sends none. Expected: the same ability everywhere, or none.
- **Why:** `web/api.ts` `decide` sends `{ allow, agentId, taskId }`; `src/index.ts` passes `reason` only if given.
- **Severity:** medium (inconsistency; forces a second message that cannot be sent first, see AP-5). **Product call.**
- **Status:** seen (page, CLI through the API); Slack and Pi read only.

### AP-7 Approval cards above the list have no limit and push the list off the screen
- **Where:** the top of the list, wide and narrow.
- **What happens / expected:** each pending approval of an agent other than the open one is a card of about 270 px (collapsed, narrow) above the search field and the filters. Three cards fill 390×844 and a 900 px-high list column; an opened card can take half the screen more. Each new card moves every row down at a list read, under the pointer.
- **Reproduce:** start three such agents. Pictures `narrow-three-cards-fill-the-home-screen.png`, `wide-three-cards-push-the-list-off-screen.png`.
- **Why:** `web/agent-list.tsx` renders `ApprovalCards` before everything else in the scroll area; `web/approvals.tsx` maps all of `waiting`.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline Worker, both sizes.

### AP-8 On a phone, an approval for another agent is invisible from inside a chat
- **Where:** narrow, any chat.
- **What happens / expected:** the only change is the number on the back button ("All agents, 3 with news"), which also counts unread answers. No card, no banner. On a wide page the card appears in the list beside the chat.
- **Why:** cards for other agents are rendered only in `AgentList`, which is off screen on narrow while a chat is open.
- **Severity:** medium (phone and desktop differ; the most time-critical state has the weakest signal). **Product call.**
- **Status:** seen, offline Worker, narrow.

### AP-9 The card arrives up to 5 seconds after the conversation shows the call parked
- **Where:** the open chat of an agent that asks.
- **What happens / expected:** the tool step with its grey dot and the Stop button appear at once; the card with "Approve" and "Refuse" appears at the next list read (3.4 s measured). In between the chat shows a run that does not move with no reason given.
- **Why:** `web/approvals.tsx` `useApprovals` reads `/approvals` only after a list read reports `pendingApprovals > 0`; the chat's live link carries no approval.
- **Severity:** low. **Fix.**
- **Status:** seen, offline Worker, wide (timed with a 100 ms sampler in the page).

### AP-10 Pressing a card that was decided elsewhere shows a 64-character key
- **Where:** a card in the up-to-5-second gap after another device, Slack or the CLI decided.
- **What happens / expected:** inside the card: "No pending approval db1171cfefd9ae73b1200746412af29e84d2e317250b5aa4ad2180e53dd2992a". Expected: "Already refused" or the card simply going.
- **Reproduce:** decide through the API, press the card within 5 s. Picture `narrow-approve-after-decided-elsewhere-shows-raw-key.png`.
- **Why:** `src/approvals.ts` `approvalToDecide` throws with the prefix it was given; the page sends the whole key; the route answers 500 with the message.
- **Severity:** low (copy). **Fix.**
- **Status:** seen, offline Worker, narrow.

### AP-11 The CLI cannot decide either of two identical calls
- **Where:** `cloud-agents approve` / `refuse` when two pending approvals have the same tool and arguments.
- **What happens / expected:** `approve db1171cf` → "500 db1171cf matches 2 approvals"; the whole key → "500 The same call was asked for more than once. Decide on the page, or send !approvals in Slack for new buttons". `approvals` prints both with the same 8 characters and an agent id. A 12-character prefix works once only one is left. Expected: a way to name the call.
- **Why:** the CLI sends no `agentId`/`taskId`; `src/control.ts` `#onlyCall` refuses a whole key that more than one call ever had; `approvalToDecide` refuses an ambiguous prefix. Both come back as HTTP 500.
- **Severity:** medium (a dead end in one interface). **Fix.**
- **Status:** seen, offline Worker.

### AP-12 The card says what will run only as a tool's internal name and its argument names
- **Where:** every card; Slack; Pi.
- **What happens / expected:** "superhuman__send_email", "to", "body". No sentence, no account of why, no link to the agent's explanation. Above the list the first line is the agent's name, which during a first run is the first 60 characters of the task (the judge's title comes only when a run ends).
- **Why:** `web/approvals.tsx` renders `approval.tool` and `Object.entries(approval.arguments)`.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline Worker and preview.

### AP-13 The collapsed card hides the deadline, and an opened card cannot be closed
- **Where:** cards above the list.
- **What happens / expected:** "Refused if you don't answer by …" shows only after "Show all of it"; for a short call "Show all of it" reveals nothing else. There is no "Show less"; the opened state is lost on reload and when the card moves to the chat and back.
- **Why:** `ApprovalCard` shows either the deadline or the "Show all of it" button in the same place; `isOpen` only ever becomes true.
- **Severity:** low. **Fix.**
- **Status:** seen.

### AP-14 Nothing in the conversation records who approved or refused, or when
- **Where:** the chat after a decision.
- **What happens / expected:** an approved call is a tool step with a long duration ("55.6 s", which is the wait). A refused one is a tool error whose text names "your owner". An expired one likewise. The Worker keeps the decision's time and reason; no screen shows them (only `cloud-agents approvals --all`, newest 100).
- **Severity:** medium (state not shown at all). **Product call.**
- **Status:** seen, offline Worker.

### AP-15 No reminder before the deadline, no notice at expiry, and a failed first notification is never retried
- **Where:** push and Slack.
- **What happens / expected:** one notification when the call is asked. If it fails (`#notify(...).catch(() => {})`), nothing more. At 24 h the agent is told "Your owner did not approve this within a day" and carries on; the owner is told nothing unless that run's end is itself told.
- **Why:** `src/control.ts` `requestApproval` notifies only when the row is first inserted and swallows the failure. Contrast the *tell* for questions, which retries from 1 min to 1 h.
- **Severity:** medium. **Fix / product call.**
- **Status:** read only.

### AP-16 If a signed-in device takes the push, Slack gets no approval message and so no buttons
- **Where:** an owner with the bell on and Slack connected.
- **What happens / expected:** `tellOwner` sends to Slack only "when no signed-in device took all of it". The push has no actions; it opens the chat. Slack's buttons then exist only after `!approvals`.
- **Why:** `src/owner-message.ts` `tellOwner`.
- **Severity:** low (works as designed for alerts; surprising for approvals). **Product call.**
- **Status:** read only.

### AP-17 Slack: arguments cut at 3,000 characters without a mark; a failed press erases the message; a message decided elsewhere keeps its buttons
- **Where:** the Slack approval message.
- **What happens / expected:** (a) `approvalText` cuts the JSON so the section fits 3,000 characters and adds nothing to say so, while "Approve" approves the whole call. (b) On an error the handler posts `replace_original: true` with only "Could not apply decision: *reason*", removing the arguments and the buttons, also for errors after which the approval is still pending elsewhere. (c) Nothing updates the Slack message when the approval is decided on the page or expires.
- **Why:** `src/slack.ts` `approvalText`, `escapedWithin`, `slackRespondToInteraction`; `src/index.ts` `handleSlackInteractions`.
- **Severity:** (a) high (approving text that was not shown); (b), (c) medium. **Fix.**
- **Status:** read only.

### AP-18 A member who prompts a shared agent into a gated call sees a run that never moves; the owner is not told who caused it
- **Where:** a shared agent, the member's chat; the owner's card.
- **What happens / expected:** the member's row carries `pendingApprovals: 0` and no "needs you" (`forMember`) while the status is `waiting_approval`; their chat shows the parked step and Stop. The owner's card names the agent only.
- **Severity:** medium. **Product call.**
- **Status:** read only.

### AP-19 Three wordings for one state, and two words that do not exist
- **What:** "*name* waits for your approval" (list card), "Waiting for your approval" (chat card, Pi), "Waits for your approval" (row), "Waits for your approval of *tool*" (push), "wants to run" (Slack), "Pending approval for" (`!approvals`), "Tool calls waiting for your approval" / "Nothing waiting." (CLI). The glossary and agent-states say Slack's button is "Reject" and the CLI's word is `deny`; both are "Refuse" / `refuse`.
- **Severity:** low. **Fix.**
- **Status:** seen (page, CLI); Slack read from `src/slack.ts`.

### NS-1 Suggested replies arrive seconds after "Ship" and "Review" and take their places
- **Where:** the row above the message box, just after a run ends.
- **What happens / expected:** "Ship" and "Review" show as soon as the chat is at rest; the replies come when the judge has returned and the list has been read (seconds, up to about a minute) and are inserted in front. Measured at 1440×900: "Ship" 506–564 px, "Review" 572–665 px; then "Yes" 506–575 px, "No" 583–648 px. A press aimed at "Review" as the replies land sends "No"; one aimed at "Ship" sends "Yes" (no second press needed).
- **Reproduce (the shift):** preview, open `overnight-devloop`, scroll to the top, `curl -X POST localhost:4173/api/agents/devloop/messages -H 'content-type: application/json' -d '{"text":"again","files":[],"steer":false,"id":"k"}'`, wait 4 s (row is "Ship · Review"), scroll to the end (row becomes "Yes · No · Ship · Review").
- **Why:** `web/next-steps.tsx` renders replies first; `lands` depends on `changes` and `busy`, replies on `repliesAt(read, agent)` which needs the judge and a list read.
- **Severity:** high (one press doing another thing; sends without confirmation). **Fix.**
- **Status:** positions seen in the preview at 1440×900; the timing in the real product is read from code (the offline Worker's model cannot write a verdict).

### NS-2 Buttons that look alike send at once, send on a second press, edit, archive or navigate
- **Where:** the row.
- **What happens / expected:** "Yes"/"No" send; other replies go into the box; "Ship" arms; "Review" sends a 190-character instruction; "Archive" archives the family and leaves; "Next" navigates. The only visible cue is a 16 px arrow on those that send now.
- **Severity:** medium. **Product call.**
- **Status:** seen, preview, both sizes.

### NS-3 "Archive" is one press here and two in the title bar, and leaves the owner on another agent with a sending button under the finger
- **Where:** "Archive" in the row.
- **What happens / expected:** it archives at once (schedules and watches ended for good), then opens the first other agent with news instead of the list, on wide too. That agent's row may begin with "Yes" where "Archive" was. The title bar's archive button needs a second press within 3 s; the menu's "Archive" goes to the list.
- **Reproduce:** preview, narrow, open "Dark mode for the charts", press "Archive": the page is on "overnight-devloop" with "Yes" first.
- **Why:** `web/chat.tsx` `onArchive` → `go(news[0] … , true)`; `web/archive-button.tsx` arms; the menu's `archive` → `toList()`.
- **Severity:** medium. **Fix.**
- **Status:** seen, preview, narrow.

### NS-4 Replies need the end of the conversation in view; "Ship" and "Review" do not; the list shows "Yes"/"No" when the chat shows none
- **Where:** a chat scrolled away from the end when a run ends.
- **What happens / expected:** the row is "Ship · Review" until the owner scrolls to the end; the same agent's list row has "Yes" and "No".
- **Why:** `repliesAt(read, agent)` uses `read` (the entry whose end was seen), where `about` uses `newest`.
- **Severity:** low. **Product call.**
- **Status:** seen, preview, wide.

### NS-5 "Ship" is offered on work that is released, and on an agent asking whether to merge its open pull request
- **Where:** "Dark mode for the charts" ("PR 38 released"), "overnight-devloop" ("PR 12 open").
- **What happens / expected:** "Ship" means "open a pull request and watch its checks" unless `.agents/ship.md` says otherwise; it is hidden only while a watch's address contains `/pull/`. Landings are not consulted.
- **Why:** `shipping={agent?.watches?.some((url) => url.includes("/pull/"))}`; `lands` = Changes list a file in a repository.
- **Severity:** medium. **Fix.**
- **Status:** seen in the preview, whose Changes are invented for every agent; whether real Changes are empty after a merge was not checked.

### NS-6 Arming "Ship" moves "Review" and the conversation, and moves them back 5 seconds later
- **Where:** wide (the row wraps): "Review" drops to a second line and the conversation scrolls up a row; narrow: "Review" slides right.
- **What happens / expected:** when the 5 s end on a wide page, "Review" returns to 1049–1143 px, inside where "Press again to ship" (983–1157 px) was.
- **Why:** the label grows from "Ship" to "Press again to ship" in place.
- **Severity:** low. **Fix.**
- **Status:** seen, preview, wide. Picture `wide-ship-armed-wraps-review-to-second-line.png`.

### NS-7 "Review" sends on one press with no undo; "Ship" needs two
- **Severity:** low (inconsistency). **Product call.** **Status:** seen.

### NS-8 "Next *name*" is cut off on a phone when the row is full
- **Where:** narrow, an agent with "Archive · Ship · Review" and another agent with news.
- **What happens / expected:** "Next overnight-d" fades out at the right edge; the name cannot be read without scrolling the row sideways.
- **Severity:** low. **Fix.** **Status:** seen, preview, narrow. Picture `narrow-next-steps-archive-ship-review-next-cut-off.png`.

### NS-9 Typing one character hides every next step
- **Where:** the row, any size.
- **What happens / expected:** `.dock:has(.field:not([data-empty])) .next { display: none }`. A reply put in the box hides the other replies; emptying the box is the only way back.
- **Severity:** low. **Product call.** **Status:** seen, preview.

### NS-10 "Ship" and "Review" are offered after a failed run and after a stopped one
- **Where:** "Upgrade the map library" (failed) in the preview.
- **Severity:** low. **Product call.** **Status:** seen (failed); stopped read only.

### NS-11 While cut off, a sent "Review" or "Ship" cannot be marked answered
- **What:** `about` is undefined when the chat is not settled, so `isAnswered` is never true and the same button is offered again after a successful send.
- **Severity:** low. **Fix.** **Status:** read only.

## State machines

### M5 Approval (additions)
- **Where:** `src/approvals.ts`, `src/control.ts` (`approvals` table: `decision`, `delivered_at`, `until`; `agents.pending_approvals`, `agents.status`), `specs/ApprovalDelivery.tla`.
- **States the spec has:** none → pending → decided (allow/refuse) → delivered; the agent idle → parked → approved/refused.
- **States the spec does not have, all reachable:** *orphaned* (pending, but the tool task was aborted: nothing is parked on it); *orphaned and decided* (decision recorded and "delivered" to nothing); *expired* (not a stored state: `until <= now` with `decision IS NULL`; the list count is recomputed only when something calls `#syncAgentApprovalCount` or the agent reports); *duplicate key* (two rows, same key, different agent or task).
- **Made from:** `decision IS NULL`, `until > now`, `delivered_at`, the harness's own parked task (in the `Agent`), and a copy of the count in `agents.pending_approvals`.
- **Smells:** the model-checked machine has no "stop" action, which is where AP-1 to AP-4 come from. `waiting_approval` is derived from the table, not from the agent being parked, so it can hold for an agent at rest. Two predicates for "may be archived" (`isAgentBusy(status)` on the Worker, `status || pendingApprovals > 0` in the page and Pi). `attentionOf` puts `approval` above `archived` and `stopped`.

### P14 Approvals in the page (additions)
- **Where:** `web/approvals.tsx` `useApprovals` (`waiting`, `problem`, `decided`, `isReading`), `ApprovalCard` (`isOpen`, `useAction`'s `pending`/`problem`), and the split in `web/agent-list.tsx` (`elsewhere`) and `web/chat.tsx` (`asked`).
- **States of a card:** not yet read (row says it waits, no card); shown collapsed (list only); opened (one-way); deciding (buttons disabled); failed (notice inside); decided here (hidden by the `decided` set though `waiting` still holds it); gone (the agent's row no longer reports an approval, or the read no longer lists it).
- **Where it is drawn** is a second machine: in the chat if the agent is the open one, else above the list; moving between them makes a new component, so opened, failed and deciding are lost.
- **Smells:** read on every list read while any agent reports one (two requests every 5 s); fed by the list, not the live link (AP-9); `decided` grows for the life of the page; a card for an agent the list no longer has is dropped silently (`asking.has`).

### P8 Suggested replies and next steps (additions)
- **Where:** `web/next-steps.tsx` (`answered`, `sure`, `tried`, `pending`, `problem`), `web/settled.ts`, `web/chat.tsx` (`newest`, `read`, `busy`, `onTheirWay`, `changes`, `isLanded`, `news`, `narrow`), `web/page.css` (`.dock:has(.field:not([data-empty])) .next`).
- **It is four machines sharing one row:** replies (hidden / offered / answered for entry *n*), Ship (absent / unarmed / armed 5 s / sending), Archive (absent / offered / archiving), Next (absent / offered), plus the CSS switch "box not empty" over all of them.
- **Inputs and their clocks:** the live link (`busy`, immediate), Changes (one request per busy flip), the list (5 s: `saidThrough`, `replies`, `landings`, `watches`, others' `needsYou`/`unread`), the judge (up to 60 s), the end-of-chat observer (`read`), the message box (CSS).
- **Combinations nobody chose:** replies absent but Ship/Review present (scrolled away, cut off, judge not back, *unsure*, failed, stopped); Archive and Ship together; `about` undefined with sending buttons present (cut off), so "answered" cannot be set; armed Ship surviving a busy flip inside its 5 s.

## Corrections

- **Glossary, "Approval":** "(Slack: Approve / Reject)" → Slack's buttons are "Approve" and "Refuse" (`src/slack.ts` `buildApprovalBlocks`). Also "(today: sending an email and similar actions that reach people)" is narrower than the rule: every non-read, non-free tool of any connector whose access is "Ask first", which is the default for an MCP server the owner adds.
- **Glossary, "Approval":** "While one waits, the agent is busy and cannot be archived" → true of the run state, but the approval can outlive the run (AP-1) and a `stopped` agent with one can be archived through the CLI (AP-4).
- **agent-states.md, names table:** "Refuse (page), Reject (Slack), `deny` (CLI)" → "Refuse" in the page, Slack and Pi; `refuse` in the CLI. There is no `deny` command (it prints the help). The same in bug-triage B-18 and in this cluster's brief.
- **agent-states.md, run-state diagram:** "waiting_approval → running: approved, refused, or expired after 24 h" and "running → idle: Stop" → Stop from `waiting_approval` leaves the row at `waiting_approval` (AP-1); "Stop it and its agents" gives `stopped` with the approval still counted.
- **agent-states.md, "Unread and needs you", rule 4 and "it does not apply to a stopped agent":** true for question and failure only; `approval` is returned first and applies to stopped and archived agents.
- **agent-states.md, table "The same states, place by place", row "Waits for an approval":** "Slack message with Approve / Reject buttons" → "Approve / Refuse", and only when no signed-in device took the push (AP-16).
- **state-machines.md M5:** "old Slack buttons can refer to the wrong one" → they are refused, not misdirected; the open problem is that the CLI cannot name a call at all (AP-11).
- **state-machines.md P14:** "the list of approvals is read only when the list of agents changes" → the list is a new array at every read, so approvals are read every 5 s while any agent reports one; the lag is one list read plus one request.
- **turn-model.md, "What can start a run", row "An approval is decided":** correct that it starts no run; add that every message in the meantime waits behind the parked call (AP-5).
- **foundations/objects.md, lifetimes, "Approval … Ends: decided, or 24 hours":** add: not ended by stopping the run or the agent.
- **Pilot (answers-from-the-list):** nothing contradicted. One addition seen: while the chat of an agent is open on a wide page and it has just been answered from the chat, the list row keeps showing "Yes"/"No" under a row marked "now" until the next list read.
