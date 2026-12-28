# Every implicit state machine found

None of these is written as a state machine in the code. Each is a handful of booleans, timestamps, refs or columns whose combinations form states, with transitions spread over effects, handlers and SQL. Listed with where it lives, its states, what moves it, and what looks unsafe about it. "→ B-nn" points to [bug-triage.md](bug-triage.md).

The first part is the machines of the product's objects (they exist on the Worker and every interface sees them). The second is the machines of the page (they exist per tab). The third is the other interfaces. Entries marked ★ are the ones where the states are most clearly under-specified: combinations exist that nobody chose.

## Part 1: machines of the objects (the Worker)

### M1 ★ Run state of an agent
- **Where:** `src/protocol.ts` `deriveAgentRunState`; `src/agent.ts` `#state`, `#report`, `stop`, `abort`, `deliver`; `src/control.ts` `reportAgentState` and the approvals count; `src/agent-rows.ts` `writeReport`.
- **States:** `running`, `waiting_approval`, `idle`, `failed`, `stopped`.
- **Made from:** four booleans from two Durable Objects: `busy` (a live run exists), `stopped` (a stored flag set by `stop`, cleared by the next `deliver`), `failed` (the last run left a failure whose reason is not "aborted"), and "an undecided approval exists" (known to `Control`, not to the agent).
- **Smells:** `waiting_approval` is painted on top by `Control`, so the agent and the list can disagree about whether it is busy. `idle` is the absence of the other three and so covers five different situations. `stopped` wins over `failed`. Precedence is fixed by the order of `if`s. Diagram and consequences in [foundations/agent-states.md](foundations/agent-states.md#run-state).

### M2 ★ What the last run came to (asked → ended → judged → told)
- **Where:** `src/agent.ts` `#runAsked`, `#settleRun`, `#judgeRun`, `#keepOutcome`, `#tellOwner`, `#reconcile`; `src/outcome.ts` `Asked`, `Ended`, `Outcome`, `Judging`, `tellAt`, `afterTelling`.
- **States:** nothing asked; asked (run in progress); asked + ended (waiting for the judge); outcome kept (judged, failed, or unsure); outcome with `tellAt` (owner to be told); outcome told; and, crossing all of them, "archive once done" requested or not.
- **Made from:** two key-value records (`asked`, `outcome`) of which at most one should exist, a `Judging` object holding one abortable request, a `toldInputs` list, and the `archiveOnceDone` flag.
- **Moves on:** a message accepted (`#runAsked` deletes the outcome), the reconcile loop noticing the run ended, the judge returning (discarded if the agent is busy again or the run it judged is no longer the last), the 15 s tell delay, tell retries doubling from 1 min to 1 h, the owner seeing the entry.
- **Smells:** a stopped run deletes `asked` and keeps no outcome, so the agent's row loses its line. The judge window (ended, not judged) is a visible state with no design: unread, no line, no replies. A wake that is not an answer destroys a pending question. `owed` is sticky within a run (`owed || before.owed`) but a run restarted by reconcile guesses it from "has no parent".

### M3 ★ Attention (unread / needs you)
- **Where:** `src/outcome.ts` `attentionOf`; inputs written by `src/agent-rows.ts` `writeReport` and `writeSeen`, `src/control.ts` `archiveAgentTree`.
- **States:** the eight in the diagram in [foundations/agent-states.md](foundations/agent-states.md#unread-and-needs-you).
- **Made from:** `status`, `pending_approvals`, `said_through`, `seen_through` (with 0 as a magic "marked unread"), `owed`, `needs_answer`, `archived_at`.
- **Smells:** a pure function of seven columns, recomputed on every list read; no transition is an event, so nothing can be said to have "happened" (no history of what needed you when). `seen_through = 0` overloads a counter as a flag. "waits" has two definitions joined by `||`.

### M4 Archive
- **Where:** `src/control.ts` `archiveAgentTree`, `archive`, `restoreAgents`, `archiveQuiet`; `src/quiet.ts`; `src/agent.ts` `#archiveOnceDone`, `#archiveIfAsked`, `deliver` (restores); `src/agent-rows.ts` `writeReport` (un-archives when busy); `src/index.ts` (the sweep runs inside `GET /agents`).
- **States:** listed, archive requested by the agent for the end of its run, archived.
- **Smells:** three different restore scopes (family, one agent, one agent implicitly). Archiving destroys watches and schedules irreversibly without that being part of the state. The seven-day sweep is a side effect of reading the list.

### M5 Approval
- **Where:** `src/approvals.ts` (`approvalExtension`, `approvalToDecide`, `onlyCall`); `src/control.ts` (approvals table, `#notify`); `specs/ApprovalDelivery.tla` (this one *is* model-checked).
- **States:** asked and pending; decided (allow / refuse) but not yet delivered to the agent; delivered; expired after 24 h.
- **Smells:** keyed by a digest of tool name and arguments, so two identical calls share a key and old Slack buttons can refer to the wrong one (`onlyCall` refuses with "The same call was asked for more than once. Decide on the page…").

### M6 Schedule
- **Where:** `src/schedule.ts`, `src/schedules.ts`.
- **States per schedule:** waiting until `nextAt`; script running; last result one of `woke`, `quiet`, `failed`, `skipped` ("skipped, the agent was still busy").
- **Smells:** "skipped" means a due time passed silently; a "failed" script wakes the agent only "when it starts failing".

### M7 Watch (GitHub, Worker)
- **Where:** `src/github-watch.ts`, `src/github-watches.ts`, `src/worker-watch.ts`, `src/worker-watches.ts`.
- **States:** watching; fired and still watching; ended by the watched thing finishing; ended by the owner, archive or stop.

### M8 Landing of a branch
- **Where:** `src/landing.ts`, `src/landings.ts`.
- **States:** `unpushed` → `pushed` → `open` → `merged` → `released`, with `closed` as an exit; each with `over` yes/no depending on whether the repository has a `release` branch.
- **Smells:** "done" in the list is derived from this alone.

### M9 Sandbox lifecycle
- **Where:** `src/sandbox.ts`, `src/watchdog.ts`; `specs/SandboxLifecycle.tla`, `specs/WorkspacePersistence.tla` (model-checked).
- **States:** none; starting; running clean; running dirty; saving; stopped; replaced (restored from backup).
- **Owner-visible only through:** the CLI's `sandbox` word, the Desktop screen, tool results.

### M10 Message delivery to a busy agent
- **Where:** `src/agent.ts` `deliver` (`whenBusy: steer | followUp`, `onAbort: keep | withdraw`); the live `queued` list in `src/timeline.ts`.
- **States of a message:** accepted and started a run; queued as a steer; queued as a follow-up; taken; withdrawn by a stop; kept through a stop (child reports).

### M11 Child result delivery
- **Where:** `src/agent.ts` `#reconcile` (the `pending_replies` table); `specs/AgentOrchestration.tla`.
- **States:** pending; settled as done or "unanswered (reason)"; delivered to the parent (as a signal to a parked tool or as a new message), to a Slack thread, or both; retry every 5 s on failure.

### M12 Sharing
- **Where:** `src/sharing.ts`; project and workspace defaults in `src/agent-projects.ts`, `src/members.ts`.
- **States:** private, view, prompt; resolved from agent, then project, then workspace.

### M13 Web-push device
- **Where:** `src/control.ts` `#pushTo`, `push_devices`; `web/notifications.tsx`.
- **States:** not asked; on; on but signed out (gets only a hint: "something waits", not what); gone (removed when the push service says so).

## Part 2: machines of the page (per tab)

### P1 ★ The chat's connection (`useTimeline`)
- **Where:** `web/hooks.ts` `useTimeline`; `web/kept.ts`.
- **States:** nothing known (`Loading…`); *from before* (showing this tab's memory, link not yet answered); *fresh* (snapshot received, link live); *cut off* (link lost, showing the last state, retrying with waits doubling 0.5 s → 15 s); silent (no bytes for 45 s → reopened); stale on return (hidden, then shown, no bytes for 5 s → reopened).
- **Made from:** `timeline`, `known`, `problem`, `fresh`, `isFromBefore`, plus a ref with `heard` and `reopen`.
- **Smells:** *from before* and *cut off* look identical to *fresh* on screen: no indicator says the chat is out of date. `busy` falls back to the list's `status === "running"` while from-before, which is wrong for `waiting_approval`.

### P2 ★ Busy, open turn and scroll position in a chat
- **Where:** `web/chat.tsx`: `busy`, `away`, `isOpen` (set during render), `atEnd` (a ref), `toEnd`, `isJumping`, `arrived`, `reached`.
- **States:** the product of {busy, at rest} × {at the end, scrolled away} × {newest turn open, folded} × {jumping to a linked message, arrived, no target}.
- **Rule:** the newest turn opens when the agent becomes busy and folds when it stops, but only if the owner is at the end; if they scrolled away it stays as it was until they return to the end.
- **Smells:** state is set during render from two other states; the fold happening under the reader at the moment the run ends moves everything on screen.

### P3 ★ Seen
- **Where:** `web/hooks.ts` `useEndSeen`, `useSeen`; `web/settled.ts` `settledEntry`; `web/chat.tsx` (`newest`, `read`).
- **States:** not settled; settled, end not in view; end seen for entry *n*; told to the Worker; telling failed (retry every 5 s).
- **Smells:** "seen" needs no attention from a person (see agent-states). Sent again on every change of `unread`.

### P4 ★ A message on its way (`useSending` + `MessageBox` + drafts)
- **Where:** `web/sending.ts`, `web/message-box.tsx`, `web/draft.ts`.
- **States of one message:** in the box (draft: in the tab; saved to the Worker after 0.7 s of rest); leaving (box emptied, shown with "Sending…", kept in the tab as `leaving`); delivered and shown twice-guarded for up to 4 s until the chat's own copy arrives (`hasArrived` matches by text); queued ("Queued" / "Sending to the running agent"); failed (written back into the box before whatever was typed since, with a notice; the same key is reused if resent unchanged); withdrawn by Stop (text returned to the box).
- **Made from:** `message`, `pending`, `failed`, `tried` (ref), `hasJustSent` (0.7 s), `sending[]`, the module-level maps `flying`, `due`, `saving`, `held`, and `sessionStorage`.
- **Smells:** arrival is detected by comparing text, so two identical messages or a message the Worker altered can show doubled or vanish early. The Send/Stop button is one control whose identity depends on `message.length === 0 && !hasJustSent`.

### P5 The Send / Stop button
- **Where:** `web/message-box.tsx`.
- **States:** Send disabled (empty, at rest); Send enabled; Send held for 0.7 s after a press so a double tap does not stop the agent; Stop (busy and the box is empty); either disabled while an action is pending; disabled while a file uploads.

### P6 Draft sync across devices
- **Where:** `web/draft.ts` (`storeDraft`, `save`, `holdDraft`, `newerDraft`, `keepWhileSent`), `web/device.ts`.
- **States per draft:** absent; in tab, unsaved; saved; held (a send is in flight, saves paused); leaving; adopted from another device (only if this box is untouched since it opened).
- **Smells:** last-writer-wins by timestamp across devices with different clocks.

### P7 An attachment
- **Where:** `web/message-box.tsx` `attach`, `web/uploads.ts`.
- **States:** chip uploading (spinner; Send disabled); uploaded; failed (chip removed, "*name*: *why*"); aborted by deleting the chip or leaving the screen.

### P8 Suggested replies and next steps
- **Where:** `web/next-steps.tsx`, `web/settled.ts` `repliesAt`.
- **States:** hidden (busy, not settled, something on its way, or the list's `saidThrough` ≠ the chat's newest entry); offered; answered for entry *n* (hidden until a new question); Ship unarmed → "Press again to ship" for 5 s → sent.

### P9 Answers from the list
- **Where:** `web/agent-list.tsx` `Answers`.
- **States:** no buttons; "Yes"/"No" offered; pressed (hidden at once, request in flight); failed (buttons back, notice); answered for entry *n*.

### P10 A swiped row
- **Where:** `web/agent-list.tsx` `useRowSwipes`, `web/swipe.ts`.
- **States:** at rest; following the finger (undecided → sideways → swiping); open to the left (buttons showing); released past 84 px to the right (marks read/unread); closing; "just closed" for 400 ms (a press on a row does not open it).

### P11 Swipe back
- **Where:** `web/swipe-back.ts`, `web/hooks.ts` (`back`, `tell`, `isGoingBack`, view transitions).
- **States:** resting; peeking (the list shows under the chat); settling back; leaving (180 ms, then history goes back).

### P12 ★ Navigation and history
- **Where:** `web/hooks.ts` `go`, `back`, `toList`, `useRoute`, `tell`; `history.state` (`inside`, `from`).
- **States:** which screen; whether this history entry was pushed by the page (`inside`) and from where (`from`); whether a slide is running; whether the pop was the page's own.
- **Smells:** "back" means three things (history back, replace with `/`, replace with the chat) depending on how the screen was reached.

### P13 The list's groups, folds and held row
- **Where:** `clients/pi-roam/agent-groups.ts`; `web/agent-list.tsx` `useFold`, `Resting`, `Started`, `useHeld`, `Filters`.
- **States:** per group folded or not (per device); per group's resting fold; per parent's children fold; one filter or none (per page load); one held row.
- **Smells:** a fold opens by itself when the selected agent is inside it and closes again when the owner leaves.

### P14 Approvals in the page
- **Where:** `web/approvals.tsx` `useApprovals`, `ApprovalCard`.
- **States:** none known; read; decided locally (hidden at once, before the Worker's list agrees); failed; card collapsed or showing all.
- **Smells:** the list of approvals is read only when the list of agents changes and some agent reports one, so a card can lag the row by a poll.

### P15 Archive button
- **Where:** `web/archive-button.tsx`.
- **States:** icon; armed ("Archive" label, 3 s, ignores presses within 250 ms, disarmed by a press elsewhere); archiving.

### P16 Model and thinking picker
- **Where:** `web/chat.tsx` `picked`, `configure`; `web/model-picker.tsx`.
- **States:** showing the agent's; showing the owner's pick while the request is in flight; reverted on failure.

### P17 Sign-in
- **Where:** `web/hooks.ts` `useSignInAgain`, `problemOf`; `web/kept.ts` `forgetAll`.
- **States:** signed in; signed out noticed (tab memory wiped); reload attempted (at most once a minute; not while a field has focus).

### P18 The palette
- **Where:** `web/palette.tsx`, `web/offered.ts`, `web/shortcuts.ts` `focusOf`.
- **States:** closed; open with commands; open with search results; and the focus classes that decide which shortcuts act: desktop, dialog, message, empty message, field, page.

### P19 Notifications bell
- **Where:** `web/notifications.tsx`, `web/public/notifications.js`.
- **States:** unsupported; denied; off; turning on; on; on elsewhere only.

### P20 Changes, Desktop, portal beside the chat
- **Where:** `web/changes.tsx` (`useChanges`: live / saved / none), `web/desktop.tsx`, `web/portal.tsx`.
- **States of Changes:** nothing recorded yet; read from the running sandbox ("live"); read from what was saved after the last run; loading; failed.

### P21 New agent
- **Where:** `web/new-agent.tsx`, `web/project-picker.tsx`, `web/repository-picker.tsx`, `web/drag-new.ts`.
- **States:** composing; starting (request in flight with a request id so a retry does not make two); started (the page moves to the chat); failed (draft kept).

### P22 Keyboard on a phone
- **Where:** `web/keyboard.ts`, `web/main.tsx` `followKeyboard`.
- **States:** closed; held open by a hidden stand-in field for up to 2 s while the next screen slides in; open.

## Part 3: other interfaces

Filled in from [interfaces/slack.md](interfaces/slack.md), [interfaces/cli.md](interfaces/cli.md) and [interfaces/pi-plugin.md](interfaces/pi-plugin.md) as they are written: the Slack thread binding (`specs/SlackBridge.tla`), the CLI's login and runner pairing, Pi's session placement and archive sync (`clients/pi-roam/session-list.ts`, `cloud-archive.ts`, `placements.ts`).
