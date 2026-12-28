# Raw: agents that wake themselves, and the sandbox's windows (`waking` cluster)

Hand-back for [chat/watches-schedules-portals.md](../chat/watches-schedules-portals.md) and [chat/portal-and-desktop.md](../chat/portal-and-desktop.md). "Preview" means `node scripts/preview-page.mjs 4173` (invented agents; "Faster start-up" has a watch and a portal, "Morning sign-ups" a schedule). "Offline Worker" means `npm run dev:offline` at `http://localhost:8788` (real schedules; no GitHub, no Cloudflare alerts, no containers, so no live Desktop, no scripts that run, no portals). Sizes are 1440×900, 1000×800 and 390×844 at 2×, on 2026-12-26, in a browser whose clock is UTC and whose pointer is fine. Pictures are in `pictures/waking/`.

To get schedules in the offline Worker, start agents whose task is a line such as `/schedule {"action":"add","every_minutes":1,"message":"Tick"}`, `/schedule {"action":"add","in_minutes":2,"message":"Time for tea"}`, `/schedule {"action":"add","at":"08:00","days":["mon","tue","wed","thu","fri"],"message":"Morning round"}`. Adding `"script":"echo hello"` gives a script that cannot run there and is counted as failed after about two minutes. To get a wake that queues, put the schedule line first and the two approval lines (`/tool_search {"query":"superhuman send email"}`, `/superhuman__send_email {"to":"a@example.com","body":"Hello"}`) after it.

`main` was read at `bb5958f` (2026-12-26 20:48 UTC) and its preview run once; it changes W-2, W-3 and W-9 below, as noted in each.

## Triage candidates

### W-1 One press on × ends a watch or schedule for good, with no confirmation, no undo, and the agent never told
- **Where:** the chips at the end of a chat (and the CLI's `watches --stop`, `schedules --stop`).
- **What happens / expected:** the chip goes within a second. The watch or schedule cannot be brought back by the owner (only the agent can make one, and it does not know this one is gone). The agent gets no message; its conversation still says "Watching https://…" / "Scheduled b6bef6bc: …"; the row's status line still says "waits for its checks". The × is 24×24 px, directly right of a label whose press is harmless (open GitHub, open a popover, open the portal). The archive button in the same chat asks for a second press; this does not. Expected: either a way back, or the agent told so it can say what it will no longer do.
- **Reproduce:** preview, `/a/pull`, press "Stop watching weather-app#41". Offline Worker: an agent with a schedule, press the chip's ×; read the conversation.
- **Why:** `web/watch-chips.tsx` `Chip.Remove onClick` → `web/chat.tsx` `act(() => api.unwatch(...))`; `src/index.ts` `watches`/`schedules` routes call `control.unwatch` / `agent.unschedule`, neither of which delivers anything to the agent (`src/schedules.ts` `remove`, `src/github-watches.ts` `remove`).
- **Severity:** high (silently different from what the agent says is true; irreversible on a small target). **Product call** for the confirmation; **fix** for telling the agent.
- **Status:** seen, preview at 1440×900 and offline Worker at 390×844.

### W-2 At `503c472` an agent that only waits looks finished
- **Where:** the list; Slack `!ls`; CLI `ls`; `agents_list`.
- **What happens / expected:** no mark, regular name, grey line; the only difference from a read, finished agent is an 18 px grey eye or calendar beside the time. No filter or count includes it. Other interfaces say `idle`. Expected: "it will go on by itself" to be a state the owner can see and count.
- **Reproduce:** preview at 390×844, compare "Faster start-up" with "Trains to Lisbon". Picture `waiting-row-looks-like-finished-390.png`.
- **Why:** `clients/pi-roam/agent-groups.ts` `signOf` uses watches and schedules only to withhold "done"; `web/agent-list.tsx` `State` draws the signs.
- **Severity:** medium (a state not shown). **Product call.**
- **Status:** seen, preview at 390×844. **On `main` (`bb5958f`):** a "waiting" mark (green ring; dot-in-ring when also unread) and a "Waiting for news of …" line in the chat, for GitHub watches and one-off schedules only. Slack, CLI and `agents_list` still say `idle`. Pictures `main-bb5958f-waiting-ring-in-list-390.png`, `main-bb5958f-waiting-line-in-chat-390.png`.

### W-3 A waiting agent is folded away as "quiet" after 3 days, while it is still watching
- **Where:** the end of a group in the list.
- **What happens / expected:** a family with no mark, a watch or schedule, and nothing done or looked at for 3 days goes behind "*N* quiet". It is not archived at 7 days (that rule does check watches and schedules), so it stays in the fold indefinitely. Expected: one rule for "waiting keeps it in view or not".
- **Reproduce:** read only.
- **Why:** `clients/pi-roam/agent-groups.ts` `isResting` (`mark === "none"` and quiet) against `src/quiet.ts` `keeps` (`watches.length + schedules.length > 0`).
- **Severity:** medium (two rules for one thing). **Product call.**
- **Status:** read only. **On `main`:** still folded when quiet, now also when its next schedule is more than 3 days off, and the fold says "*N* waiting".

### W-4 A schedule that fails, is skipped, or finds nothing shows that only inside a popover, and only for its last time
- **Where:** the schedule chip's popover ("Last: Sat 26 Dec, 20:45, the script failed").
- **What happens / expected:** the first failure of a script wakes the agent; every later one changes only that line. A due time dropped because the agent had not answered the previous wake ("skipped, the agent was still busy") changes only that line and wakes nobody. Nothing on the chip, the row, the list or a notification differs between a schedule that has failed hourly for a week and one that runs clean. There is no history. Expected: a failing or skipping routine to be visible without opening each chip.
- **Reproduce:** offline Worker, a schedule with `"script":"echo hello"`: after about 2 minutes the event row and the popover show the failure; afterwards "Last" moves on each minute with nothing else changing. For "skipped", the queued-wake recipe above and wait a minute. Picture `schedule-popover-script-failed-and-event-row-with-id-1440.png`.
- **Why:** `src/schedules.ts` `#finish` (`isNews` only for `woke` or a first `failed`), `#begin` (`skipped`), `#end` keeps one `last`; `web/watch-chips.tsx` `ScheduleButton` is the only reader.
- **Severity:** medium (a failing state shown almost nowhere). **Product call.**
- **Status:** seen, offline Worker at 1440×900 ("the script failed", "skipped, the agent was still busy"). "nothing to report" read only.

### W-5 A wake that queues is drawn as if the owner had written it
- **Where:** the end of the conversation while the agent is busy and a schedule or watch fires.
- **What happens / expected:** a bubble on the right in the owner's style, labelled "Queued", with the raw text ("Tick ⏎ ⏎ Your schedule e22d3938 (every minute)."), no "Schedule" or "GitHub" attribution. Once taken it becomes a grey event line on the left. Expected: the same thing to look the same before and after.
- **Reproduce:** the queued-wake recipe above; open the chat after the next full minute. Picture `queued-schedule-wake-looks-like-own-message-1440.png`.
- **Why:** `web/chat.tsx` maps every `live.queued` message to `<Said … note="Queued">` regardless of `source`; `clients/pi-roam/chat-model.ts` `rowsOf` makes an `event` row only for committed entries.
- **Severity:** medium (shown wrongly). **Fix.**
- **Status:** seen, offline Worker at 1440×900.

### W-6 The headline of a wake is text written for the agent, including an internal id
- **Where:** event rows from schedules.
- **What happens / expected:** a plain wake reads "Schedule: *first line of the agent's note to itself*"; opened, it ends "Your schedule b6bef6bc (every minute)." A failed script reads "Schedule: Your schedule f49a11bf (every minute): its script failed (exit code 1). Fix or stop it. It keeps running when due, but you won't hear of more failures until it has worked again.", cut off by the column. The interval is worded a third way ("every minute"; the chip says "Every 1 min"; the tool result says "every minute" too but with ISO times). Expected: a line for the owner ("Its 08:00 schedule ran", "Its schedule's script failed").
- **Reproduce:** offline Worker, any schedule. Same picture as W-4.
- **Why:** `src/schedule.ts` `wakeText` and `describeTime` write one text for the model; `clients/pi-roam/chat-model.ts` `newsOf` takes its first line as the title.
- **Severity:** low (copy). **Fix.**
- **Status:** seen, offline Worker at 1440×900.

### W-7 A one-off schedule's chip is a bare date
- **Where:** the chips.
- **What happens / expected:** "Sat 26 Dec, 20:44" in a pill with a calendar icon, between "Weekdays at 08:00" and "Sat at 09:30 (Tokyo)". No "once", "at" or "in 2 min". Also "Every 1 min", "Every 1 d". Also: a repeating time is on the schedule's clock with the place named, a one-off and the popover's "Next"/"Last" are on the reader's clock with none.
- **Reproduce:** offline Worker, `in_minutes`. Picture `one-off-chip-is-a-bare-date-1440.png`.
- **Why:** `clients/pi-roam/schedule-label.ts` `scheduleLabel` returns `moment(time.once)`; no singular units.
- **Severity:** low (copy). **Fix.**
- **Status:** seen, offline Worker at 1440×900.

### W-8 Archiving ends watches and schedules without a word, and restoring does not bring them back
- **Where:** every way to archive (title bar, swipe, "Archive done" cannot reach these, ⌘⇧E, CLI, a parent's `agent_archive`, and the chat's "Archive" next step); "Restore" and a restoring message.
- **What happens / expected:** all of the family's watches and schedules are removed and its portals closed at the moment of archiving. Nothing says so then or later; nothing lists what was ended; a restored agent's conversation still says it is watching. A routine agent ("Morning sign-ups", weekdays 08:00) archived by mistake and restored a second later has silently stopped being a routine. Expected: to be told, or for restore to restore.
- **Reproduce:** offline Worker: agent with two schedules; `POST /agents/<id>/archive` then `/restore`; `GET /agents/<id>/schedules` is `[]`. The offline suite has the same case ("archives agents for their owner, and ends what would wake them").
- **Why:** `src/control.ts` `archive` calls `unwatch(id)`, `unschedule()`, `closePortals()`; `restoreAgents` only clears `archived_at`.
- **Severity:** high (loses the agent's standing work, silently). **Product call.**
- **Status:** seen through the API in the offline Worker; the page's own archive buttons call the same route. **On `main`:** an agent may no longer archive an agent that waits; the owner's archive is unchanged.

### W-9 The chat's "Archive" next step is offered to an agent with a schedule or watch
- **Where:** next steps, above the message box.
- **What happens / expected:** "Archive" shows when all the family's branches have landed, whatever else the family has. The list calls the same family "not done" because of its watch or schedule and does not offer "Archive done". One press there archives and so ends the schedule (W-8). Expected: the two places to agree.
- **Reproduce:** read only.
- **Why:** `web/chat.tsx` `isLanded = landedOf(landingsOf(family))?.over === true` against `clients/pi-roam/agent-groups.ts` `signOf` (`!waits && …`).
- **Severity:** medium (inconsistent; leads into W-8). **Fix.**
- **Status:** read only. Unchanged on `main`.

### W-10 "Ship" comes back when a pull-request watch is ended, though the pull request is still open
- **Where:** next steps.
- **What happens / expected:** "Ship" is hidden while the agent has any watch whose address contains `/pull/`. Pressing × on that watch (or the watch never having been made) shows "Ship" beside "Review" on an agent whose row says "PR 41 open". Expected: to depend on the pull request (the landing), not on whether the agent is watching it.
- **Reproduce:** preview at 1440×900, `/a/pull`, press "Stop watching weather-app#41"; "Ship" appears.
- **Why:** `web/chat.tsx` `shipping={agent?.watches?.some((url) => url.includes("/pull/")) === true}`.
- **Severity:** low. **Fix.**
- **Status:** seen, preview at 1440×900.

### W-11 A member sees the calendar sign on a shared agent but never the eye or the landing label
- **Where:** the "Shared with you" group.
- **What happens / expected:** the member's copy of a row carries `schedules` (stored on the row) but not `watches` or `landings` (added only when the owner's own list is built), and `portals` are removed on purpose. So the calendar shows, the eye does not, "PR 41 open" does not, and the member's list can call a family "done" or not differently from its owner's. Expected: all or none.
- **Reproduce:** read only (the preview's shared agents have neither).
- **Why:** `src/control.ts` `sharedAgents` maps rows with `toAgentRecord` only, where `listAgents` adds `watches` and `landings`; `src/sharing.ts` `forMember` drops `portals`.
- **Severity:** low (inconsistent). **Fix.**
- **Status:** read only.

### W-12 The landing label can contradict the watch's news for up to an hour
- **Where:** the row's line ("PR 41 open") against the event row ("It was merged. You are no longer watching it.").
- **What happens / expected:** watch news arrives by webhook; a landing is asked of GitHub again only after a twentieth of the time since the branch was reported, between 2 minutes and an hour. After a merge the eye goes at once and the label and the green tick follow later. Expected: the merge news to refresh the landing.
- **Reproduce:** read only.
- **Why:** `src/landing.ts` `lookAgainAt`, `LandingBook.look`; nothing in `src/github-watches.ts` `tell` touches landings.
- **Severity:** low. **Fix.**
- **Status:** read only (inference from the timings).

### W-13 The signs are the head agent's, "not done" is the family's
- **Where:** a parent's row whose child holds a watch or schedule.
- **What happens / expected:** the family is withheld from "done" and from the seven-day archive, and on `main` gets the waiting ring, but the head row shows no eye or calendar, and the head's chat has no chip. The reason is visible only by opening the fold and then the child. Expected: the row to say why.
- **Reproduce:** read only.
- **Why:** `web/agent-list.tsx` `State` reads `agent`; `signOf` and `quietFamilies` read `familyOf(node)`.
- **Severity:** low (an instance of the family/head split in agent-states). **Product call.**
- **Status:** read only.

### W-14 After Stop, a kept wake stayed "Queued" and did not start a run
- **Where:** the chat of an agent parked on an approval with a schedule's wake queued behind it; press Stop (the button).
- **What happens / expected:** the tool call shows "stopped", the message box shows Send, the agent reports not busy, and the wake is still shown as "Queued" three minutes later; refusing the leftover approval card did not start it either. `GET /agents/<id>` lists the operation `schedule:<id>:<time>` as `queued` with `busy: false`. The foundations say a kept message "will start a run" at once. Either way it is wrong for a person: a wake that restarts the run makes Stop look broken, and one that sits makes the schedule look delivered when it was not. (The stale approval card is AP-1 in `raw/approvals.md`; it may be the cause.)
- **Reproduce:** the queued-wake recipe, wait for "Queued", press Stop. Picture `after-stop-queued-wake-stays-queued-approval-card-stays-1440.png`.
- **Why:** `src/agent.ts` `#hear` sets `keepOnAbort: true`; what the harness does with a kept follow-up after `abort` was not traced.
- **Severity:** medium (a message neither delivered nor withdrawn). **Fix.**
- **Status:** seen, offline Worker at 1440×900. Only with an approval pending; not tried without.

### W-15 Ending a schedule leaves a wake it already sent
- **Where:** × on a schedule chip while one of its wakes is queued.
- **What happens / expected:** the chip goes; the "Queued" bubble stays and will run. Expected: ending the schedule to end what it has pending, or the bubble to say it will still run.
- **Reproduce:** the queued-wake recipe, press the chip's ×.
- **Why:** `src/schedules.ts` `remove` deletes the row and cancels the job; nothing withdraws the delivered message.
- **Severity:** low. **Product call.**
- **Status:** seen, offline Worker at 1440×900.

### W-16 Below 1200 px the Desktop and a portal replace the chat
- **Where:** `/a/<id>/desktop` and `/a/<id>/portal/<port>` on any window under 1200 px, including a 13-inch laptop with the list showing.
- **What happens / expected:** the chat is hidden. The owner using the agent's machine cannot see what the agent says or does, cannot answer it, cannot stop it, and the pane carries no state of the agent (not even the "*N* with news" count the chat's back button has). The Desktop's main use is taking over when the agent asks, which is exactly when the two need to be seen together. Expected: at least the agent's state and a way to answer from there.
- **Reproduce:** preview at 1000×800, open a portal: list and portal, no chat. At 390×844: portal alone.
- **Why:** `web/page.css` `.agent[data-beside] > .chat { display: none }`, restored only in `@media (width >= 1200px)`.
- **Severity:** medium. **Product call.**
- **Status:** seen, preview at 1000×800 and 390×844.

### W-17 Once the Desktop has focus the page has no keyboard and says nothing
- **Where:** the Desktop after a click or Tab into the picture.
- **What happens / expected:** every key goes to the sandbox, including Escape, Tab and ⌘K / Ctrl+K; the page's shortcuts stand down completely. Nothing on screen shows that the keyboard is captured (no border, no banner), and no key releases it; the owner must click elsewhere. A keyboard-only user is trapped. Expected: a visible captured state and a release key.
- **Reproduce:** read only (no live desktop available).
- **Why:** `clients/pi-roam/desktop-session.ts` `attachSurface({ controlOnFocus: true })`; `web/palette.tsx` `toRun` returns `undefined` for `focus === "desktop"`; `web/page.css` `.desktop canvas { outline: none }`.
- **Severity:** medium (a dead end for keyboard users; a mode with no indicator). **Fix.**
- **Status:** read only.

### W-18 "Back to the chat" can go to the Desktop
- **Where:** a portal opened from its chip while the Desktop (or Changes) was open.
- **What happens / expected:** the portal replaces the Desktop; its back arrow, named "Back to the chat", returns to the Desktop. Expected: the chat, or a different name.
- **Reproduce:** preview at 1440×900: `/a/pull`, "Desktop", press the "Weather app" chip, press the back arrow; the address is `/a/pull/desktop`.
- **Why:** `web/hooks.ts` `back` is `history.back()` whenever the entry was pushed by the page; `web/portal.tsx` and `web/desktop.tsx` both call `back(`/a/${id}`)`.
- **Severity:** low. **Fix.**
- **Status:** seen, preview at 1440×900.

### W-19 A portal address for an agent the list lacks is a blank screen
- **Where:** `/a/<id>/portal/<port>` for an id that is not in the reader's list (a mistyped or stale link, another person's private agent), and for the moment before the first list read on any cold load.
- **What happens / expected:** on a narrow page nothing at all is drawn: no bar, no back button, no words. On a wide page the list shows with an empty right side. Expected: the closed line with a way back.
- **Reproduce:** preview at 390×844, open `/a/nope/portal/5173`. Picture `portal-of-unknown-agent-is-blank-390.png`.
- **Why:** `web/chat.tsx` renders `<Portal>` only when `agent !== undefined`, while `data-beside` already hides the chat.
- **Severity:** medium (a dead end). **Fix.**
- **Status:** seen, preview at 390×844.

### W-20 "This portal is closed. Ask the agent to open it again." is shown for reasons that are not that
- **Where:** the portal view.
- **What happens / expected:** the same line shows to a member opening a shared agent's portal address (they can never open it), for an archived agent, and for a second after a reload in a tab whose kept list predates the portal (then the portal opens). Expected: the reason.
- **Reproduce:** preview: `/a/theirs-read/portal/5173`; and close the portal, restart the preview, reload the portal address at 1000×800.
- **Why:** `web/portal.tsx` `isOpen = title !== undefined`, from `agent.portals` of whatever list the tab has; `src/sharing.ts` `forMember` removes `portals`.
- **Severity:** low. **Fix.**
- **Status:** seen, preview.

### W-21 An expired portal sign-in is reported as a browser limitation
- **Where:** inside a portal's frame, 24 hours after it was opened, at the frame's next page load.
- **What happens / expected:** "This browser doesn't keep the portal's sign-in inside another page." with "Open in a new tab". The pane's Reload button would fix it; the words send the owner out of the page instead. Expected: to sign in again in place, or to say "Reload".
- **Reproduce:** read only.
- **Why:** `src/portals.ts` `answerPortal`: any navigation without a valid session and with `sec-fetch-dest: iframe` gets that note; `SESSION_SECONDS` is 24 h.
- **Severity:** low. **Fix.**
- **Status:** read only.

### W-22 The Desktop screen opens for agents that have none, and retries for ever
- **Where:** `/a/<id>/desktop` by address for a shared agent, an agent on a runner, an archived agent.
- **What happens / expected:** the button is hidden for all three, but the address draws the screen and asks the Worker. A member and a runner agent get "Trying again: only its owner can do this" / "Trying again: this agent works on a runner", repeated every 5 seconds without end. An archived or stopped agent's sandbox is started. Expected: errors that cannot change not to be retried; an archived agent's machine not to start from a stale tab.
- **Reproduce:** preview: `/a/theirs-read/desktop`, `/a/gone/desktop` (the reason shown there is the preview's own). Picture `desktop-trying-again-1440.png`.
- **Why:** `web/chat.tsx` renders `<Desktop>` on `showDesktop` alone, not `hasDesktop`; `clients/pi-roam/desktop-session.ts` reports every failed connect as `failed` and the vendored session reconnects regardless; `src/agent.ts` `startDesktop` checks only for a runner.
- **Severity:** low (medium for the archived case: cost). **Fix.**
- **Status:** the screen opening and retrying: seen, preview. The Worker's reasons and the archived sandbox starting: read only.

### W-23 Opening the Desktop or a portal wakes the sandbox with nothing to say so; nothing shows the sandbox's state
- **Where:** both windows; the whole page.
- **What happens / expected:** the only signs of a sleeping sandbox are "Starting the desktop…" and "Starting *title*…"; of a replaced one, that the desktop is empty. Closing the window does not put it back to sleep (30 minutes without activity does). The owner cannot tell an awake sandbox from a sleeping one before opening, or how old the restored files are.
- **Reproduce:** read only.
- **Why:** `src/sandbox.ts` `startDesktop` (`#enter`), `visit`, `INACTIVITY_TIMEOUT_MS`; no field of the list row is shown for it (`sandbox` exists on the record and the CLI prints it).
- **Severity:** medium (a state not shown at all). **Product call.**
- **Status:** read only.

### W-24 The agent and the owner share one pointer in the Desktop with nothing to show who is driving
- **Where:** the Desktop while the agent is working, or while a second tab or device has it open.
- **What happens / expected:** both inputs go to the one screen. Below 1200 px the owner cannot even see that the agent is working. Expected: at least "the agent is working" in the Desktop's bar.
- **Reproduce:** read only.
- **Why:** `web/desktop.tsx` takes only `id`; `src/agent.ts` `#openDesktop` joins every viewer to the same gateway.
- **Severity:** medium. **Product call.**
- **Status:** read only.

### W-25 Touch in the Desktop cannot drag, right-click, hover or select
- **Where:** the Desktop on a phone or tablet.
- **What happens / expected:** a tap clicks, one finger scrolls, two zoom. A slider CAPTCHA, a drag-and-drop upload, a context menu or selecting text to copy cannot be done, and solving a CAPTCHA is one of the stated reasons to open the Desktop.
- **Reproduce:** read only.
- **Why:** `clients/pi-roam/desktop-session.ts` `touches`.
- **Severity:** medium. **Product call.**
- **Status:** read only.

### W-26 A portal can be reached only from a chip at the end of the conversation; the Desktop button does not toggle
- **Where:** the title bar, bottom sheet, palette, list.
- **What happens / expected:** none of them lists portals; scrolled up, the owner has no way to the portal. The `portal` tool tells the agent the owner sees it "above their message box". The monitor icon opens the Desktop but does not close it and has no pressed state, while the Changes control beside it toggles.
- **Reproduce:** preview at 1440×900: press "Desktop" twice.
- **Why:** `web/chat.tsx` (`go(`/a/${id}/desktop`)` against `go(showChanges ? … : …)`); `web/watch-chips.tsx` is the only place portals are listed; `src/portal-tool.ts`.
- **Severity:** low. **Fix.**
- **Status:** seen, preview at 1440×900.

### W-27 "Watch" and "schedule" each name unrelated features
- **Where:** the CLI's help, the code, these documents.
- **What happens / expected:** `cloud-agents watches <id>` (an agent's GitHub and Worker watches) and `cloud-agents jobs watch`, `jobs watches`, `jobs unwatch` (monitors of the installation's scheduled jobs); `cloud-agents schedules <id>` and "List scheduled jobs"; plus the *watchdog* (a model that checks a long run), `github_watch`, `worker_watch`, and "watching for news". `watches <id>` is described as "What wakes the agent on GitHub" and also lists Worker watches. A "watch" on a commit ends by itself, on a Worker never does.
- **Reproduce:** `cloud-agents --help`.
- **Why:** `cli/cloud-agents.ts` lines 125 to 153.
- **Severity:** low (naming). **Product call.**
- **Status:** read only.

### W-28 A wake clears a question the owner has not answered
- **Where:** an agent that asked something and also has a watch or schedule.
- **What happens / expected:** already in agent-states ("Anything that makes the agent run clears the question"). Noted here because this cluster is where it happens most: the standing instructions make every coding agent watch its pull request, so "Shall I merge?" is routinely followed by a check finishing, and a daily schedule makes yesterday's question vanish each morning.
- **Reproduce:** read only.
- **Why:** `src/agent.ts` `#runAsked`.
- **Severity:** high (already filed from the foundations; this is its commonest cause). **Product call.**
- **Status:** read only.

### W-29 Without a portal domain, a portal address answers raw JSON
- **Where:** `/a/<id>/portal/<port>` typed or followed on an installation with no `PORTAL_DOMAIN`.
- **What happens / expected:** the browser shows `{"error":"unauthorised"}`. Expected: the page.
- **Reproduce:** offline Worker, open `/a/<any id>/portal/5173`.
- **Why:** `src/web.ts` `webRequest` returns `undefined` for any path matching `/portals?(/|$)` when portals are off, so the request falls through to the token API.
- **Severity:** low. **Fix.**
- **Status:** seen, offline Worker.

### W-30 On `main`, one fact has two signs, and what counts as "waiting" is decided by kind
- **Where:** `main` at `bb5958f`, the list.
- **What happens / expected:** a waiting row has the green ring on the left and the eye or calendar on the right for the same watch or schedule; a standing job (Worker watch, repeating schedule) has only the sign on the right and no mark, so "Morning sign-ups" still looks finished between runs. An agent that polls with "every 10 min until the deploy is done" is a standing job by this rule though it is waiting; an agent with `in_minutes` used as a reminder to do unrelated work is "waiting". The split between a line in the chat ("Waiting for news of …") and a chip ("Watching *worker*") follows the same rule, so one agent's wakes are in two places with two wordings.
- **Reproduce:** `main`'s preview at 390×844. Picture `main-bb5958f-waiting-ring-in-list-390.png`.
- **Why:** `clients/pi-roam/awaited.ts` on `main`.
- **Severity:** low. **Product call.**
- **Status:** seen, `main`'s preview at 390×844.

## State machines

### M6 Schedule (additions)
- **Where:** `src/schedules.ts` (`Kept`: `nextAt`, `startedAt`, `isFailing`, `lost`, `last`), `src/schedule.ts`; the copy on the list row (`agents.schedules`, written by `setSchedules`).
- **States per schedule:** waiting until `nextAt`; due and *skipped* (its own previous wake unanswered); script *running* (`startedAt` set; looked at after 2 s, then at a quarter of the elapsed time, at most every 30 s); *lost* once or twice (the machine stopped under it; retried after 60 s); ended as *woke*, *quiet* or *failed*; and across runs, *failing* (`isFailing`: the agent has been told once) or not. A one-off is deleted after its single result, so its result is never readable.
- **Moves on:** the job coming due; the look; the owner's ×; the agent's `stop`; archive; stop of the agent.
- **Combinations nobody chose:** `failed` while `isFailing` is a silent state with no observer but the popover. `skipped` is decided before the script runs, so a script meant to do a job by itself (printing nothing) is also skipped while an old wake of the same schedule sits unanswered, and a wake kept "Queued" after a Stop (W-14) makes every later due time `skipped` for as long as it sits. `lost` is not public: for up to 2 minutes a schedule is overdue with `nextAt` in the past and no `last`. The list row's copy and the agent's own table are two stores updated by a call that can fail. Only `last` is kept: no history.

### M7 Watch (additions)
- **Where:** `src/github-watches.ts` (tables `github_watches`, `github_heard`, `github_hooks`), `src/worker-watches.ts` (`worker_watches`).
- **States of a GitHub watch:** absent (refused: closed, finished, no admin right, no GitHub sign-in); watching with a set of *heard* keys (`failing:<sha>`, `checks:<sha>:<sum of ids>`, `comment:<id>`, `review:<id>`, `closed:<time>`); ended by final news (merged, closed, a commit's checks over); ended by the owner, the agent, archive or stop. Per repository: no webhook; webhook installed; webhook left behind when deleting it failed.
- **Moves on:** a webhook delivery; the 10-minute look (replays what deliveries should have said since the watch was made); a 15-second wait when an app has not reported.
- **States of a Worker watch:** absent (no alerts secret); watching. It has no end of its own and no memory of what it told beyond the message key `cloudflare:<event id>`.
- **Smells:** one word and one sign for four lifetimes (pull request until merged, issue until closed, commit until checks finish, Worker for ever). The page cannot tell a pull request from an issue (`repo#n`). A watch has no "last heard" and no "nothing can arrive" state (Issues off; webhook deleted by hand until the next look reinstalls it). Ending a watch deletes its heard keys, so watching again replays nothing but can re-tell checks.

### M8 Landing (additions)
- **Where:** `src/landing.ts` `LandingBook` (`pushed`, `stage`, `pull`, `over`, `reported_at`, `checked_at`), `clients/pi-roam/agent-landing.ts`.
- **States per branch:** reported, not yet asked about (no stage: not shown); `unpushed`; `pushed`; `open`; `closed` (over); `merged` (over only without a `release` branch); `released` (over). Frozen when the agent is archived. Forgotten when it was never pushed and the sandbox stops naming it.
- **Moves on:** the sandbox reporting branches when changes are saved; the look, at intervals of a twentieth of the age, 2 minutes to 1 hour.
- **Smells:** the label is a reduction of many branches to one phrase by two different orders ("least advanced" while any is on its way, "furthest" after); "done" in the list depends on it alone; it shares no event with the watch on the same pull request (W-12); a branch the agent abandoned unpushed and then deleted disappears, one it pushed stays for ever and keeps the family from "done" unless merged or its pull request closed.

### M14 (new) Portal as the Worker keeps it
- **Where:** `src/portal-server.ts` `Portals` (`portals` in the agent's key-value store; in memory `#opening`, `#starting`, `#problems`, `#open`), `src/control.ts` `setPortals` (the list row's copy), `src/portal-jobs.ts`.
- **States per port:** none; opening (the command started, waited on for up to 120 s; superseded by a later open or a close); kept and listening; kept and not listening (sandbox asleep, or server died): started again by the next page load, once at a time, with a remembered problem shown to the next load; closed. Per browser: no session; ticket (60 s); session (24 h).
- **Moves on:** the agent's `open` and `close`; the owner's ×; archive, stop; a visitor's page load; the list refusing to list portals of an archived agent, which closes them.
- **Smells:** "kept and not listening" is invisible until someone opens it; the list row's copy can lag (`publishLater` retries every 5 s); an expired session and a cookie-blocking browser are one state to the visitor (W-21).

### P20 Changes, Desktop, portal beside the chat (additions)
- **Where:** `web/hooks.ts` `useRoute` (`changes`, `desktop`, `portal` from the address), `web/chat.tsx` (`data-beside`), `web/page.css` (the 860 px and 1200 px rules), `history.state`.
- **States:** no pane; one of three panes; each either beside the chat (≥ 1200 px), instead of it (860 to 1199 px), or alone (under 860 px); and for "back", whether the entry was pushed by the page.
- **Smells:** a third layout that the glossary's narrow/wide does not name; the pane's back arrow depends on history, so it returns to another pane (W-18); nothing renders when the agent is unknown (W-19).

### P23 (new) The Desktop's connection
- **Where:** `web/desktop.tsx` (`state`), `clients/pi-roam/desktop-session.ts` (`#shown`, `#stopped`, `problem`, the `visibilitychange` handler, `fingers`, `start`, `view`), the vendored `waymote.js` (reconnect delay 250 ms doubling to 5 s; control on focus).
- **States:** `starting` (never shown a picture, no problem); `live`; `reconnecting` (shown before, no problem); `failed` with a reason (the last connect threw); `unsupported`; and, not reported to the screen: *away* (page hidden, link dropped on purpose) and *held* (the canvas has focus and so the keyboard and mouse).
- **Moves on:** the video link's state; a connect attempt throwing; visibility; focus and blur; `stop` on leaving.
- **Combinations nobody chose:** `failed` is re-entered for ever for reasons that cannot change (W-22). `held` has no display. *away* is shown, on return, as "Connecting again…", the same as a lost network. The keyboard button is enabled only in `live` but its effect depends on *held*. Touch state (`fingers`, `view`) lives outside React and survives reconnects but not leaving.

### P24 (new) The portal view
- **Where:** `web/portal.tsx` (`opened`, `pending`, `problem`, `isOpen` derived from the list), the frame's own document.
- **States:** not rendered (agent unknown); closed (`title` undefined); asking; refused (notice, no frame); framed (the page knows nothing more); and inside the frame, unknown to the page: signing in, starting, app, failed to start, closed, no sign-in.
- **Smells:** the page cannot see anything past "framed", so it has no loading state, no error state and no title for what the frame shows; `isOpen` follows the list, which is up to 5 s old or, after a reload, as old as the tab (W-20).

### P25 (new) Chips and their actions
- **Where:** `web/chat.tsx` (`action` from `useAction`, shared with every menu action of the chat), `web/watch-chips.tsx`.
- **States:** chips as the list has them; one action in flight (every × disabled, also while renaming, sharing or archiving is in flight); failed (one notice for all of them, above the chips, cleared by the next action).
- **Smells:** no per-chip pending state, so the chip pressed looks like the others until it vanishes; the chips come from the list (5 s) while event rows come from the live link, so they can disagree briefly.

## Corrections

- **Glossary, "Beside the chat"** and **"Narrow and wide"**, and **navigation.md "Two layouts"** ("At 860 px and wider it is *wide*: … chat and one of Changes, Desktop or portal can share the right"): the second column exists only from **1200 px**. From 860 to 1199 px Changes, Desktop and a portal replace the chat while the list stays (`web/page.css` `@media (width >= 1200px)`; seen in the preview at 1000×800). The goal's "Things already established" has the same two-layout statement.
- **Glossary, "Chip"**: "each with a way to end it" is right; add that the chips are at the end of the conversation's scroll area, not in the dock, and are the owner's only.
- **Glossary, "Portal"**: "Shown as a chip under the chat that opens it beside the chat" holds only from 1200 px.
- **Glossary, "Schedule"** and **"Watch"**: the signs are hidden while the agent is `running`; a member sees the calendar but not the eye (W-11).
- **Glossary, "Row"**: "the calendar and eye signs and the time … or nothing while working": right, and worth saying that the signs are about the head agent only.
- **objects.md, lifetimes, Portal**: "the sandbox stops" does not end a portal; the portal stays listed and its server is started again when next opened (`src/portal-server.ts` `serve`). It ends when the agent or owner closes it, on archive, and on stop of the agent.
- **objects.md, lifetimes, Schedule**: "a one-off fires" is right; add that a one-off is removed even when its wake was *skipped* or its script failed (`src/schedules.ts` `#end` deletes when `nextDue` is undefined).
- **objects.md, "What is whose"**: members "do not get … chips, Desktop": right for the controls; the Desktop screen itself opens by address and fails (W-22).
- **turn-model.md, Stop**: "child reports, schedule and watch news … are kept and will start a run" and the technical note "starts again at once on those messages": in the offline Worker a kept schedule wake did **not** start a run after Stop while an approval was left pending; it stayed "Queued" (W-14).
- **turn-model.md, "What can start a run"**: a schedule's "script prints or fails" is right; more exactly it wakes on a *first* failure only, and a due time is *skipped* without waking when the previous wake of that schedule is unanswered.
- **agent-states.md, "The same states, place by place"**, row "Finished, waiting on the world": right for `503c472`. On `main` at `bb5958f` the list row has a "waiting" mark (green ring) for GitHub watches and one-off schedules, and the chat a "Waiting for …" line.
- **agent-states.md, the mark table**: on `main` there is a sixth mark, "waiting", between unread and done, and an unread-and-waiting combination; `state-machines.md` M7's "fired and still watching" is right only for pull requests, issues and Workers (a commit's last news ends it).
- **state-machines.md M6**: "a 'failed' script wakes the agent only 'when it starts failing'" is right; "'skipped' means a due time passed silently" is right; add `lost` (retried twice, a minute apart) and that only the last result is kept.
- **The pilot** says nothing that this cluster contradicts.
