# Raw: model and cost, sharing, archiving (`sharing` cluster)

Hand-back for [chat/model-context-cost.md](../chat/model-context-cost.md), [chat/sharing.md](../chat/sharing.md) and [chat/archiving.md](../chat/archiving.md). "Preview" means `node scripts/preview-page.mjs 4173` (signed in as Ada; Grace's three shared agents); "slow preview" the same on another port with `PREVIEW_SLOW_MS=3000`; "offline Worker" means `npm run dev:offline` at `http://localhost:8788` with the stand-in model, one member ("owner"), an Anthropic API key. Sizes are 1440×900 (wide) and 390×844 at 2× (narrow), on 2026-12-26, in the sandbox's Chrome on Linux. Pictures are in `pictures/sharing/`.

Useful stand-in lines for the offline Worker: `/agent_archive {}` (archive itself), `/schedule {"action":"add","in_minutes":600,"message":"Later"}`, `/agent_start {"task":"Say cheese","wait":true}` (a child), the two approval lines from `raw/approvals.md` (a busy agent). A real compaction: send five messages that are each one 40,000-character word, then "Compact the conversation". Do not open that agent at 390 px: the tab stopped responding on the unbroken words.

Two ways the preview differs from the Worker in this area, which matter for anyone checking: its archive never refuses and ends nothing; and its rows carry their own `needsYou`, so an archived agent there still shows "?" and "Yes"/"No" (the Worker has not sent those since `7fd0af9`).

## Triage candidates

### Archiving

#### AR-1 Archiving ends schedules, watches and portals for good, and no control says so before or after
- **Where:** every "Archive" in the page (title-bar icon, ⋯ and sheet item, swipe, next step, ⌘⇧E, palette, "Archive done"), `cloud-agents archive`, Pi.
- **What happens / expected:** the family's schedules and watches are deleted and its portals closed; "Restore" brings back the agent with none of them and no sign that it had any. The only places that say so are the agent's own tool description ("their schedules and watches end for good") and code comments. Expected: the owner is told at the press when something will be ended, or restoring brings it back.
- **Reproduce:** offline Worker: start `/schedule {"action":"add","in_minutes":600,"message":"Later"}`; open it (chip "Sun 27 Dec, 06:43"); press the Archive icon twice; `GET /agents/<id>/schedules` is `[]`; `POST …/restore`; still `[]`.
- **Why:** `src/control.ts` `archive` calls `unwatch`, `unschedule`, `closePortals` per member; `restoreAgents` only clears `archived_at`.
- **Severity:** high (loses work silently: a daily routine stops for ever). **Product call** (and a fix for the missing words).
- **Status:** seen, offline Worker, wide.

#### AR-2 One action, four levels of care: two presses on the icon, one chord, one press on a pill, one press for many agents
- **Where:** chat title bar (two presses within 3 s, 0.25 s bounce guard); ⌘⇧E / Ctrl+Shift+E, ⋯ "Archive", palette "Archive", next step "Archive", swiped row's "Archive" (one press each); "Archive done" (one press, every done family of the group).
- **What happens / expected:** the same irreversible-in-part action (AR-1) is guarded in one place and not in five. "Archive done" was pressed by accident during this pass (an automation matched "Archive" to it): two agents were archived with no confirmation and no undo. Expected: one level of care, matched to what is lost.
- **Reproduce:** preview, wide: open "Notes on the launch" (pinned), press Ctrl+Shift+E: archived at once, page at `/`.
- **Why:** `web/archive-button.tsx` arms; `web/palette.tsx` `KEYS` maps the chord straight to the `archive` command of `web/chat.tsx`; `web/agent-list.tsx` `Resting.archiveDone`.
- **Severity:** high (one action guarded inconsistently; bulk archive on one press). **Product call.**
- **Status:** seen, preview, both sizes.

#### AR-3 The chat of an archived agent does not say it is archived, still offers "Yes"/"No", "Ship" and "Review", and restores the agent on any of them
- **Where:** an agent opened from "Archived", a search result, a link or a notification.
- **What happens / expected:** the title bar, conversation and message box are those of a live agent; the only differences are missing icons (Archive, Desktop) and "Restore" at the end of ⋯. Suggested replies are still above the box although the list no longer shows the question; pressing one, or typing anything, sends and restores that one agent without a word. Expected: the chat says the agent is archived and what writing to it does; replies follow the same rule as the list.
- **Reproduce:** preview: archive "Rain alerts" from ⋯, open `/a/asks`. Offline Worker: open an archived agent, type, Enter: it is at the top of "No project" 5 s later.
- **Why:** `web/chat.tsx` never reads `archived` except for `mayArchive`, `hasDesktop`, the menu and the next step's `onArchive`; `repliesAt` (`web/settled.ts`) reads `agent.replies`, which `src/control.ts` `toAgentRecord` sends whatever `archived` is; `src/agent.ts` `deliver` restores on acceptance.
- **Severity:** medium (state not shown; an inconsistency left by `7fd0af9`, which fixed the list only). **Fix** for replies; **product call** for the rest.
- **Status:** seen, preview wide (chat) and offline Worker wide (restore by typing). Picture `archived-agent-chat-still-offers-yes-no-ship-review-1440.png`.

#### AR-4 "Restore" restores downward, a message restores one agent, nothing restores upward: families end up split
- **Where:** "Archived" group; any archived child or parent.
- **What happens / expected:** a message to an archived child brings the child back as a top-level row while its parent stays archived; a message to an archived parent brings it back without its children; "Restore" on a child restores the child and what is below it, not the parent. Expected: one scope.
- **Reproduce:** offline Worker: start `/agent_start {"task":"Say cheese","wait":true}`, archive the parent, `POST /agents/<child>/messages {"text":"Come back, child"}`.
- **Why:** `src/index.ts` `restore` uses `agentTree(id)`; `src/agent.ts` `deliver` calls `restoreAgents(owner, [self])`; `src/agent-rows.ts` `writeReport` un-archives the reporting agent only.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline Worker, wide. Picture `message-restored-child-alone-parent-stays-archived-offline-1440.png`.

#### AR-5 The seven-day sweep archives agents with a question that was read but never answered, and agents whose failure was seen
- **Where:** the list, seven days after the last activity or look.
- **What happens / expected:** `quietFamilies` keeps a family that is busy, has an approval, is unread, pinned, has a watch, a schedule or an unfinished branch. *Needs you* is not on that list. A question the owner glanced at (or that was marked read by the chat being open, see agent-states) and a failed run that was seen are swept, and archiving removes their "?" / "!". Expected: something that waits for the owner is not put away by the product.
- **Reproduce:** read `src/quiet.ts` `keeps`; `test/quiet.test.ts` asserts `agent("failed", 8, { status: "failed" })` is archived.
- **Why:** `keeps` has no `needsYou` term; `attentionOf` drops `needsYou` when archived.
- **Severity:** high (a question silently disappears). **Product call.**
- **Status:** read only (unit-tested).

#### AR-6 A family the sweep archived is archived again seconds after "Restore" unless it is opened or written to
- **Where:** "Archived" → swipe → "Restore" on a phone; `cloud-agents restore`.
- **What happens / expected:** restore clears `archived_at` and nothing else; the family still has no activity or look for seven days, so the next `GET /agents` (at most 5 s later on an open page) sweeps it again. From the chat's ⋯ "Restore" this is masked because the open chat posts "seen", which counts as a look. Expected: a restore counts as a look.
- **Reproduce:** needs an agent with `updated_at` and `seen_at` older than seven days; not available in the offline Worker.
- **Why:** `src/control.ts` `restoreAgents`; `src/quiet.ts` `quietFamilies` (`last = max(updatedAt, seenAt)`); `src/index.ts` runs `archiveQuiet` on every list read; `web/hooks.ts` `useSeen`.
- **Severity:** high if real (a dead end: restore does not hold). **Fix.**
- **Status:** read only.

#### AR-7 An agent that asks to be archived is archived when the judge cannot tell whether it asked something
- **Where:** an agent that called `agent_archive` on itself, in an installation with no small model, or when the judge fails.
- **What happens / expected:** an "unsure" verdict makes the same answer *need you* for every other agent ("?"), yet here it counts as "asks nothing" and the agent is archived, read. Expected: unsure keeps it, as the tool's words ("unless it … asks your owner something") suggest.
- **Reproduce:** offline Worker: start `/agent_archive {}`; within seconds it is under "Archived" while every other agent there has "?".
- **Why:** `src/agent.ts` `#archiveIfAsked`: `asksOwner = outcome?.needsAnswer === true && outcome.unsure !== true`.
- **Severity:** medium. **Fix** or product call.
- **Status:** seen, offline Worker, wide. Picture `self-archived-with-unsure-verdict-offline-1440.png`.

#### AR-8 The last answer of an agent that archives itself is never shown as new, and nothing shows that an agent asked to be archived
- **Where:** list and chat during and after such a run.
- **What happens / expected:** no sign on the row or in the chat that the request is pending; the request is dropped silently by any accepted message, a failure, a stop, or a child busy at the end, and the agent is not told. On success the answer is marked seen. For up to a minute before the judge returns the row is unread, then it jumps to "Archived". Expected: at least a visible "will archive itself", and a visible record that it did.
- **Why:** `src/agent.ts` `#archiveOnceDone`, `#runAsked` (deletes the flag), `#archiveIfAsked`; `src/control.ts` `archiveAgentTree` sets `seen_through`.
- **Severity:** medium (state not shown at all). **Product call.**
- **Status:** seen in part (offline Worker: archived within seconds, row read); the drops are read only.

#### AR-9 Three different places the owner ends up after "Archive"
- **Where:** title-bar icon, ⋯, shortcut, palette: the list (`toList`: Back, or replace with `/`; on wide that is the new-agent screen). Next step: the next agent with news, address replaced. Swipe and "Archive done": nowhere; on a wide touch screen the chat of the agent just archived stays open.
- **Why:** `web/chat.tsx` `archive` vs the `onArchive` given to `NextSteps`; `web/agent-list.tsx` `actsOf`.
- **Severity:** medium (inconsistency). **Product call.**
- **Status:** seen, preview (icon → `/`; next step → `/a/devloop`); the swipe case read only.

#### AR-10 "still running: *names*" is shown raw, in lower case, and also names agents that wait for an approval
- **Where:** the red notice after a refused archive (chat, next steps, list); the CLI.
- **What happens / expected:** the Worker's error text is the notice. "running" is used nowhere else in the page, and an agent parked on an approval is, everywhere else in the page, not "working". Expected: the page's own words, and a way to act (open the busy one).
- **Reproduce:** offline Worker: child waiting for approval; `cloud-agents archive <parent>` → `409 still running: Say cheese`.
- **Why:** `src/index.ts` `archive`; `web/api.ts` `call` passes `error` through.
- **Severity:** low. **Fix.**
- **Status:** seen (API and CLI, offline Worker); the page's notice read only, because the page hid the control before the press could land.

#### AR-11 The Archive icon is offered before the list has loaded, on any agent, and on a chat opened by address
- **Where:** a chat opened from a link, a notification or a reload on a fresh tab, for the seconds until the first list read.
- **What happens / expected:** with no row, the chat assumes the agent is the reader's own, at rest and with no busy family: the Archive icon and "Archive" in ⋯ are there for a working agent (→ refusal) and for someone else's (→ "only its owner can do this").
- **Why:** `web/chat.tsx`: `access = agent?.access ?? "owner"`, `busy` falls back to `agent?.status === "running"`, `canArchive(agents, id)` is true of an empty list.
- **Severity:** medium. **Fix.**
- **Status:** seen, slow preview, wide. Picture `shared-agent-shows-owner-controls-until-list-loads-slow-1440.png`.

#### AR-12 Archive can go through on an agent that has just woken, ending what wakes it, and is then undone
- **Where:** an agent archived in the moment a schedule or watch fires, or a message arrives from elsewhere.
- **What happens / expected:** the Worker's busy check reads the status last reported to the list; a run that started since is not known. The family is archived and its schedules and watches ended; when the agent reports itself busy it is un-archived. Net: a restored agent that has lost its schedules and watches, with nothing shown. Expected: ask the agent, or do not destroy on a stale check.
- **Why:** `src/control.ts` `archiveAgentTree` (`isAgentBusy(agent.status)` from the row); `src/agent-rows.ts` `writeReport` (`archived_at = NULL` when busy).
- **Severity:** medium (rare; loses schedules). **Fix.**
- **Status:** read only.

#### AR-13 With a pointer there is no archive or restore from the list; with touch the swipe is the only one
- **Where:** list rows on a wide page with a mouse; "Archived" rows.
- **What happens / expected:** to restore, the owner must open the archived agent and use ⋯. To archive several quiet agents, each must be opened. "Archive done" covers only families with a landed branch.
- **Why:** `web/agent-list.tsx` `actsOf` is reachable only through `followSwipes` (touch events).
- **Severity:** low. **Product call.**
- **Status:** seen, preview.

#### AR-14 Archived rows look like live rows, are ordered by last activity and show that time, and can carry a tick, a blue dot or "Failed:"
- **Where:** the unfolded "Archived" group.
- **What happens / expected:** no dimming, no "archived 3 days ago"; an agent archived a minute ago may be far down. A done agent keeps its green tick; "Mark as unread" on an archived agent gives it a bold name and blue dot and puts a blue dot on the folded "Archived" heading; a failed one keeps the line "Failed: *reason*" (grey) though its "!" is gone.
- **Why:** `clients/pi-roam/agent-groups.ts` builds the group with the same `treeOf` and `signOf`; `web/agent-list.tsx` `lineOf` goes by `status`; `src/outcome.ts` `attentionOf` still returns `unread` for archived.
- **Severity:** low. **Product call.**
- **Status:** seen (tick, order, look: preview wide); unread and "Failed:" read only.

#### AR-15 Pi stops a busy family in order to archive it; the page and the CLI refuse
- **Where:** archiving a cloud session in Pi.
- **Why:** `clients/pi-roam/cloud-archive.ts` `archiveAgent`: on 409, `api.stop(agent, true)` then archive again. Stopping an agent also removes schedules, watches, portals and shuts the sandbox.
- **Severity:** medium (same action, different outcome by interface). **Product call.**
- **Status:** read only.

#### AR-16 "Archive done" skips the agent that is open
- **Where:** "*n* done" line of a group while one of the done agents is open beside the list.
- **What happens / expected:** the open agent is held out of the resting fold, so it is neither counted in "*n* done" nor archived by the button.
- **Why:** `clients/pi-roam/agent-groups.ts` `group`: `held?.id !== node.agent.id && isResting(…)`.
- **Severity:** low. **Product call.**
- **Status:** seen, slow preview, wide.

### Sharing

#### SH-1 A member who prompts a shared agent gets no signal that it answered, and the row does not even move
- **Where:** "Shared with you" after sending to someone else's agent and leaving the chat.
- **What happens / expected:** the row has no mark, is not bold, is not counted in "Unread", "Needs you" or the back button, and stays where its creation date puts it; only its time and grey line change ("Grace Hopper · Asks whether to go on"). No push, no Slack. Expected: the person who asked learns of the answer.
- **Reproduce:** preview: open "Plan the offsite", send anything, go back to the list after 4 s.
- **Why:** `src/sharing.ts` `forMember` strips `unread`, `needsYou`, `replies`, `seenAt`, `askedAt`; `clients/pi-roam/agent-groups.ts` orders by `askedAt ?? createdAt`; `web/chat.tsx` calls `useSeen` and `NextSteps` only when `isMine`.
- **Severity:** high (affects every use of prompt sharing). **Product call.** (Also in agent-states' list.)
- **Status:** seen, preview, both sizes. Picture `member-was-answered-row-has-no-mark-390.png`.

#### SH-2 The owner is alerted, and their agent marked unread and "?", for a question someone else asked; nothing says who asked until the conversation is opened
- **Where:** the owner's list, push and Slack after a member prompted.
- **What happens / expected:** the member's message makes the run *owed* to the owner and sets "when the owner last wrote", so the row jumps up as if the owner had written; the judge's line and the alert are about the member's exchange.
- **Why:** `src/index.ts` `messages` delivers with `source: "user"`; `src/agent.ts` `deliver`: `#runAsked(text, source !== "agent")`, `#noteAsked(envelope.owner)`.
- **Severity:** medium. **Product call.**
- **Status:** read only (needs two signed-in members in the page).

#### SH-3 An agent missing from the reader's list is treated as the reader's own, with every owner control
- **Where:** someone else's agent opened by address before the list loads; or still open when it leaves the list (made private, archived); or an archived shared agent opened by its address.
- **What happens / expected:** title "Agent", "Message this agent", Archive icon, full ⋯ menu, model pickers. Each control then fails ("only its owner can do this", "no such agent"); a message is accepted if the agent is shared to prompt, and restores an archived one into its owner's list.
- **Reproduce:** slow preview, fresh tab (`sessionStorage.clear()`), open `/a/theirs-read`.
- **Why:** `web/chat.tsx`: `const access = agent?.access ?? "owner"`.
- **Severity:** medium (state shown wrongly; controls that cannot work). **Fix.**
- **Status:** seen for the cold open (slow preview, wide); the other two entries read only. Picture `shared-agent-shows-owner-controls-until-list-loads-slow-1440.png`.

#### SH-4 The owner cannot see which of their agents are shared; the ⋯ item's label is the only indicator
- **Where:** list rows, title bar, sheet heading of an agent shared to read or to prompt.
- **What happens / expected:** nothing differs. An agent the whole workspace can drive with the owner's sign-ins looks private. Expected: a sign where the owner looks.
- **Why:** `web/agent-list.tsx` `Row` shows `whose` only for others' agents; `web/chat.tsx` uses `agent.sharing` only for the menu label.
- **Severity:** medium. **Product call.**
- **Status:** seen, preview, wide. Picture `owner-shared-to-prompt-only-the-menu-says-so-1440.png`.

#### SH-5 On a wide page a member is never told that prompting uses the owner's sign-ins and money, nor which model runs
- **Where:** the chat of a prompt-shared agent at 860 px and over.
- **What happens / expected:** "It works with their sign-ins and at their cost." exists only in the narrow bottom sheet. Wide has the placeholder "Message Grace Hopper’s agent" and nothing else; no model name either. A read-only agent on wide has no figures at all.
- **Why:** the sentence is inside `Drawer` in `web/chat.tsx`, rendered only when `narrow`; pickers are `isMine` only; the figures are the message box's footer.
- **Severity:** medium (phone and desktop differ for no reason). **Fix.**
- **Status:** seen, preview, both sizes. Pictures `member-prompt-wide-no-cost-words-no-model-1440.png`, `member-prompt-sheet-390.png`.

#### SH-6 Stop by one person discards the other's waiting message
- **Where:** a shared agent with a steer or queued message from the other person not yet taken, when either presses Stop.
- **What happens / expected:** all waiting messages are withdrawn from the conversation; the page that pressed puts back only its own person's. The other's text is gone from the conversation and from every box. Expected: nobody's words are dropped by someone else.
- **Why:** `web/chat.tsx` `stop`: the owner keeps texts without an envelope, a member keeps those `writtenBy(me, …)`; the rest is dropped. The other person's page is not the one that called `abort`, so it restores nothing.
- **Severity:** high (loses what a person wrote). **Fix.**
- **Status:** read only.

#### SH-7 An approval that a member's prompt runs into is invisible to the member; the run just stops moving
- **Where:** member's chat and list. (Also `raw/approvals.md` AP-18.)
- **Why:** `forMember` sets `pendingApprovals: 0`; the member's `/approvals` is their own; `status` is `waiting_approval`, which the list does not show as working.
- **Severity:** medium. **Product call.**
- **Status:** read only.

#### SH-8 Shared to prompt means "can read your other agents"; said once, in the last clause of the warning
- **Where:** the warning in the share dialog, the project form and Settings → Workspace.
- **What happens / expected:** the agent's tools (`agents_list`, transcripts, `sessions_sql`, `agent_send`) reach all of the owner's agents, so a prompting member can ask for the contents of the owner's private agents, connectors and secrets' effects. This is as designed and stated; it is listed because the sentence is easy to miss and the scope is the whole account, not the agent.
- **Severity:** medium. **Product call.**
- **Status:** seen (the words), preview.

#### SH-9 Moving an agent into a project silently replaces the sharing chosen in the dialog
- **Where:** "Move to another project" on an agent the owner shared by hand.
- **What happens / expected:** the family is re-shared "as a new agent there would be". The move dialog says what it *will* be ("It will be private there."), not that this differs from now.
- **Why:** `src/control.ts` `moveAgent` → `shareAgentTree`.
- **Severity:** low. **Product call.** (Belongs with `chat/projects.md`.)
- **Status:** read only.

#### SH-10 Small things in the member's view
- "Quote answer" is offered on a read-only agent and does nothing (no box). Seen, preview.
- A line comment in Changes does nothing on a read-only agent. Read only.
- With one writer, bubbles carry no names: a member reading sees the owner's messages exactly as their own would look. Seen, preview (`theirs-read`).
- Until the member list loads, the sentence says "This is grace’s agent" (the id). Seen, slow preview. Picture `read-only-note-says-owner-id-until-workspace-loads-slow-1440.png`.
- The warning says "this thread"; the page says "agent" everywhere else. Seen.
- Lowering access (prompt → read, anything → private) shows no warning or word about what members lose. Seen.
- "Share" is offered from a member list read once per page load; a tab open before the first other member was added does not offer it until reload. Read only.
- An archived shared agent leaves members' lists though its address still opens; members have no archive view of others' agents. Read only (also in `docs/workspace/README.md` "Left open").
- **Severity:** low each. **Fix** / copy.

### Model, context and cost

#### MC-1 A second pick while one is on its way is shown and dropped; behind another action it is shown, never sent, and never cleared
- **Where:** the model and thinking pickers in a chat.
- **What happens / expected:** the pickers are not disabled while a change is being sent. A second pick shows at once and is not sent; when the first returns the picker snaps to the first. If any other action of the chat is running (loading earlier messages, rename, pin, archive), the pick is shown, not sent, and nothing ever clears it: the picker shows a model the agent is not using until the chat is left. Expected: queue, or disable.
- **Reproduce:** slow preview: open an agent, choose "high" then within 3 s "low": shows "low", then reverts (in the preview to "med", because its settings call is a no-op).
- **Why:** `web/chat.tsx` `configure` sets `picked` before `action.run`; `web/hooks.ts` `useAction.run` returns false without running when one is in flight, so the `finally` that clears `picked` never runs.
- **Severity:** high (silently different from what was chosen; a control showing a state that is not true). **Fix.**
- **Status:** seen for the dropped second pick (slow preview, wide); the never-cleared case read only.

#### MC-2 Changing the model can change the thinking level without a word
- **Where:** the model picker.
- **What happens / expected:** the level becomes the nearest lower one the new model takes, else its first: "off" → "low" on Opus 5.5 (which has no "off"), "max" → "high" on Haiku 4.5.
- **Why:** `web/model-picker.tsx` `fittingLevel`. The Worker does not check level against model.
- **Severity:** low. **Product call.**
- **Status:** read only (the level lists were seen in the offline Worker's `/models`).

#### MC-3 Nothing in the conversation records a change of model, and no answer says which model wrote it
- **Where:** the conversation after a change at rest or mid-run.
- **Why:** entries carry `model` (`src/timeline.ts`) but `web/chat-rows.tsx` never shows it; `configure` writes no entry.
- **Severity:** low. **Product call.**
- **Status:** seen (offline Worker: model changed on an agent parked on an approval; nothing appeared).

#### MC-4 Context filling up is silent until the agent compacts; a compaction by hand shows no progress, and its marker lands below the newest answer
- **Where:** the figures; "Compact the conversation".
- **What happens / expected:** the bar changes colour at 80 % and 95 % and nothing else happens. "Making room in its memory…" shows only while the agent is busy. After a compaction by hand, "Earlier conversation, summarized ›" is the last thing in the conversation, under the answer it summarizes, and the figures read "–/1M CH –" until the next answer.
- **Why:** `web/figures.tsx` `semanticOf`; `web/chat.tsx` (`busy && lastKind !== "steps"` guards the line; `measured` treats a summary as unknown); the summary is an entry at the end.
- **Severity:** medium. **Product call.**
- **Status:** seen, offline Worker, wide. Picture `after-compact-marker-at-end-context-dash-offline-1440.png`.

#### MC-5 Compacting hides the chat's suggested replies
- **Where:** an agent that asked something, after "Compact the conversation".
- **What happens / expected:** the summary is a newer entry than the one the replies belong to, so the chat stops offering them; the list still shows "Yes"/"No".
- **Why:** `web/settled.ts` `repliesAt(newest, agent)` requires `agent.saidThrough === newest`.
- **Severity:** low. **Fix.**
- **Status:** read only.

#### MC-6 On a phone, with seven thinking levels, every segment's label breaks in two
- **Where:** the bottom sheet at 390 px for a model that takes "off" to "max" (Opus 5, Opus 4.7, Sonnet 5 in the real catalogue).
- **What happens:** "of/f", "mi/n", "lo/w", "me/d", "hig/h", "xhig/h", "ma/x".
- **Reproduce:** offline Worker: `POST /agents/<id>/settings {"model":"anthropic/claude-opus-5","thinking":"xhigh"}`, open at 390×844, More.
- **Why:** `web/model-picker.tsx` `levelsInRow` puts every level in one `SegmentedControl`; `web/page.css` `.sheet .levels`.
- **Severity:** medium (cosmetic, but on a primary control). **Fix.** (On `main` a model with "persistent" gets a dropdown instead; the others still get the row.)
- **Status:** seen, offline Worker, narrow (Linux Chrome's fonts). Picture `sheet-seven-thinking-levels-offline-390.png`.

#### MC-7 On a phone the only line that shows the model is cut before the model
- **Where:** under the title at 390 px when the changes pill is present.
- **What happens:** "84K/1M · $1.27 · Opus …"; the version and thinking level are lost.
- **Why:** `web/figure-text.ts` `figureLine` puts context and cost first; `.under` ellipsis.
- **Severity:** low. **Product call.**
- **Status:** seen, preview, narrow.

#### MC-8 Same words, different numbers: "Cost so far" / "Cost", "Read from cache" twice, "CH"
- **Where:** footer, panel, sheet card, "Tokens and cost".
- **What happens:** "Cost so far" is the models' cost from the list row; "Cost" in the dialog adds Cloudflare when known. "Read from cache" in the panel is the last request's share; in the dialog it is the lifetime share. "CH" on the wide line is the panel's "Read from cache". All costs are list price, also on a subscription.
- **Why:** `web/chat.tsx` `figures`; `web/agent-usage.tsx` `Used`; `web/figures.tsx`.
- **Severity:** low. **Product call** (copy).
- **Status:** seen, preview, wide (93 % against 94 %; $1.27 against $41.31 with the preview's invented numbers).

#### MC-9 The context denominator follows the picked model at once; the count is the old model's
- **Why:** `web/chat.tsx` `size: models.find(id === choice.model)?.contextWindow`.
- **Severity:** low. **Status:** read only.

#### MC-10 The Claude limit is inside the model list and on Usage only; time format differs from the conversation
- **Where:** model dropdown ("Claude, week — 69% left, resets Tue 20:38", "As of 5m ago").
- **What happens:** an agent's chat says nothing when the subscription is at 0 %; the block does not appear at all on an API key; a 24-hour clock here ("20:38") against "8:28 PM" in the conversation (as rendered here).
- **Why:** `web/claude-limit.tsx` (`en-GB` formats); `web/model-picker.tsx`.
- **Severity:** low. **Product call.**
- **Status:** seen, preview, wide. Picture `claude-limit-inside-model-picker-24h-clock-1440.png`.

#### MC-11 The figures card in the sheet is a button with nothing marking it as one
- **Where:** bottom sheet; it is the only way to "Tokens and cost" there once the figures have loaded (the menu item is removed).
- **Why:** `web/figures.tsx` `FigureCard`; `web/chat.tsx` filters `usage` out of the sheet's list.
- **Severity:** low. **Status:** seen, preview, narrow.

## State machines

### M4 Archive (additions)
- **States, fuller:** listed; listed with "archive me at the end of this turn" noted (`archiveOnceDone` on the agent, invisible everywhere); archived; and, per member rather than per family, so: family whole and listed, family whole and archived, family split (some members archived).
- **What moves it:** see the diagram in [chat/archiving.md](../chat/archiving.md). The split state is reached by a message to one archived member, by that member reporting itself busy, and by archiving a child alone.
- **Guards that disagree:** the page offers archive when no member is `running`, `waiting_approval` *or has `pendingApprovals > 0`* (`canArchive`) and the open chat is not busy; the Worker refuses only on `running` / `waiting_approval` as last reported (`archiveAgentTree`); the sweep additionally requires read, unpinned, no watch, no schedule, branches over, seven days (`quietFamilies`); on `main` an agent's own request also requires no watch or schedule (`archiveAtRest`). Four definitions of "may be archived".
- **Side effects that are not state:** watches, schedules and portals are destroyed on the way in and not recreated on the way out; `seen_through` is overwritten; `needs_answer` is kept and re-emerges on restore.
- **Unchosen combinations:** archived and unread (by "Mark as unread"); archived and pinned; archived with replies stored and offered by the chat; archived with `status: failed` and its line; archived child of a listed parent and the reverse; archived then busy (self-heals by un-archiving after the destruction is done); swept, restored, swept again.

### P15 Archive button (additions)
- **States:** hidden (not own, archived, chat busy, a family member busy by the list); icon; armed (label "Archive", name "Press again to archive", 3 s, ignores a press within 250 ms, disarmed by `pointerdown` anywhere else); archiving (disabled while the chat's single action runs); gone because the page left.
- **Smells:** the guard exists on this one control only; the same command is bound, unguarded, to a shortcut, a menu item and a palette entry. "Hidden" is computed from a list that may not have loaded (then the icon shows for everything). The armed timer is not paused by the page being hidden.

### P16 Model and thinking picker (additions)
- **States:** absent (models or live state not yet here; or not the owner's agent); showing the agent's values (live state, else list row, else default); showing a pick whose request is in flight; showing a pick whose request was never made (dropped by `useAction`) and will be replaced when the in-flight one returns; showing a pick that was never sent and will never be cleared (dropped behind an unrelated action); reverted after failure with a notice elsewhere on screen.
- **Made from:** `picked` (state), `live.model`, `live.thinking`, `agent.model`, `models.default`, and the chat-wide `action` (one at a time, shared with rename, pin, load earlier, archive, compact, the chips).
- **Smells:** one mutex for every action of the chat makes unrelated controls cancel each other silently. The thinking level has no source before the live state arrives. The level is rewritten on a model change by a rule nobody sees.

### New: P23 Context gauge
- **Where:** `web/chat.tsx` `measured`, `figures`; `web/figures.tsx`; `web/figure-text.ts`.
- **States:** unknown ("–": no answer yet, or the newest counted thing is a summary or reset); measured under 80 % (neutral); 80 to 95 % (warning colour); 95 % and over (negative colour); without a denominator (model not in the reader's list: bare count, empty bar).
- **Moves on:** each answer; a summary or reset entry; a model pick (denominator only).
- **Smells:** thresholds change a colour and nothing else; the numerator and denominator can belong to different models; "unknown" after compaction looks like "empty".

### New: M14 Compaction
- **Where:** `src/agent.ts` `compact`; the harness (`pi-durable`, not read); `src/timeline-view.ts` (`compacting`, `pi.compaction` → `summary`).
- **States:** none; compacting during a run (visible: "Making room in its memory…"); compacting at rest (invisible); summarized (marker entry); refused as too short (decided by a 1.5 s race: "finding nothing to compact takes no model, so a longer one is at work").
- **Smells:** "too short" is inferred from how long the task took. A compaction is an entry, so it moves the chat's "newest entry" without being a run: seen-marking and reply-matching, which key on the newest entry, are disturbed by it.

### M12 Sharing (additions)
- **States per agent:** private, view, prompt; set at start from (explicit) → project → workspace, or copied from the parent; rewritten for a whole subtree by the dialog or CLI, by a project's setting changing, and by a move.
- **Per reader:** not reachable ("no such agent"); listed and readable; listed and promptable; reachable but not listed (archived, or the list not yet read), which the page renders as *own*.
- **Smells:** the page derives access from the list row, the Worker from the agent; they disagree whenever the row is missing. Three writers (dialog, project, move) overwrite each other with no record of which set the current value. The owner's "sharers" flag in `Directory` is only ever set, never cleared.

## Corrections

- **`foundations/agent-states.md`, "Archived, and how an agent gets there and back", last bullet:** "is archived only if its run ends answered and the judge is sure it asks nothing". By `src/agent.ts` `#archiveIfAsked` and as seen in the offline Worker, it is archived unless the judge is *sure it asks something*; an unsure verdict archives. Also "a child still at work cancels the request silently" is true at the end of the turn; at the call a busy child is reported to the agent ("Still at work: …").
- **`foundations/agent-states.md`, same section, 7-day arrow:** "whole family read, at rest, unpinned, no watch, schedule or unfinished landing" is right, but the prose nearby and the glossary's *Quiet* could be read as "nothing waiting": a read question or a seen failure does not keep a family from the sweep (AR-5).
- **`foundations/agent-states.md`, place-by-place table, "Archived" row, Chat column:** "conversation readable; menu offers 'Restore'; the box still sends, which restores it". Add: the chat also still offers suggested replies, "Ship" and "Review", and nothing in it says "archived".
- **`foundations/objects.md`, "What is whose":** "They do not get: … the ⋯ menu's actions other than 'Tokens and cost', model and thinking". On a narrow page a member does see the model and thinking level (the line under the title); on a wide page not. Also a member with prompt access gets no chips, as stated, but the list row still shows the calendar sign for a schedule (schedules are on the row; watches and landings are not sent to members).
- **`glossary.md`, *Archived*:** "Four things archive: the owner (… ⌘⇧E / Ctrl+Shift+E, CLI, Pi), the agent itself…, a parent agent, and time". Not only a parent: any agent of the same owner can archive any other by id. And Pi's archive stops a busy family first, which no other way does.
- **`glossary.md`, *Restored*:** fine; add that no way restores an ancestor.
- **`glossary.md`, *Model and thinking*:** "changeable at rest or mid-run": by the owner only; and the page has no ring or dial for context at `503c472`, which the brief for this cluster assumed ("the ring"): the gauge is a bar.
- **`state-machines.md` P15:** "ignores presses within 250 ms" is right; add "the 3 s run while the page is hidden".
- **`foundations/navigation.md`, "Back", item 3:** "After archiving from the chat, the page goes 'to the list'" holds for the icon, ⋯, shortcut and palette; the next step "Archive" goes to the next agent with news instead, replacing the address.
