# Raw findings: the list

From drafting [list/list.md](../list/list.md), [list/row-swipes.md](../list/row-swipes.md) and [list/child-agents.md](../list/child-agents.md).

How things were seen. "Seen (preview)": `node scripts/preview-page.mjs 4173`, driven with `agent-browser` at 390×844 (device scale 2) and 1440×900. "Seen (offline)": `npm run dev:offline` on port 8788 at 1440×900, with a head agent whose task was two `/agent_start {…}` lines, a later message starting a third child whose task called `superhuman__send_email` (so that it waited for an approval), and `POST` calls with the `offline` token for archive, pin, seen, stop and messages where the page has no pointer control for them. Swipes were made by dispatching `touchstart` / `touchmove` ×10 / `touchend` events from script at the row; no real finger. Pictures are in [pictures/list/](../pictures/list/). The stand-in model answers at once, so a child that stays `running` was never available in the offline Worker; "busy child" there means "child waiting for an approval".

My area did not change on `main` between `503c472` and `ae0e259` (looked at `web/agent-list.tsx`, `swipe.ts`, `started.ts`, `news.ts`, `chat-rows.tsx`, `palette.tsx`, `clients/pi-roam/agent-groups.ts`, `agent-tree.ts`, `agent-landing.ts`; only ten unrelated lines of `web/page.css` differ).

## Triage candidates

### L1. A family whose head is at rest cannot be stopped from the page
- **Where the owner meets it:** the ⋯ menu (or bottom sheet) of an agent that has finished its own turn while agents it started are still working.
- **What happens / expected:** the menu shows "Compact the conversation" where "Stop it and its agents" would be. There is no other control that reaches the children. Expected: a way to stop what a family is doing whenever any of it is doing something.
- **Reproduce:** offline Worker; head starts a child that waits for an approval; open the head; read the menu: "Rename, Put in a project, Pin, Mark as unread, Tokens and cost, Compact the conversation".
- **Why:** `web/chat.tsx` `ownItems`: `...(busy ? [stop] : [compact])`, where `busy` is the open agent's own run. `api.stopTree` exists and the route accepts it for an agent at rest. The CLI (`stop --tree`) and Slack (`!stop --tree`) can.
- **Severity:** high (dead end; the family runs, costs and can act with no stop in the page short of opening each child, and Stop there ends only one run). **Kind:** fix. **Status:** seen (offline, 1440×900), with a child `waiting_approval`; a `running` child is the same branch of code.

### L2. Stopping a family leaves its pending approvals standing
- **Where:** the list after "Stop it and its agents" (or `stop --tree`) on a family in which a member was waiting for an approval.
- **What happens:** every member becomes `stopped`, but the approval card stays above the list ("Mailer waits for your approval", "Approve", "Refuse"), the child's row keeps "?" and "Waits for your approval", the family keeps "1 for you" and stays in "Needs you", and "Archive" is offered nowhere for the family. Pressing "Approve" clears the card and does nothing else. Expected: stopping withdraws what the stopped agent asked for.
- **Reproduce:** offline Worker; as L1; `POST /agents/<head>/stop {"tree":true}`; read `/agents` (`status: "stopped"`, `pendingApprovals: 1`, `needsYou: "approval"`) and `/approvals` (still listed, `until` 24 h ahead); look at the list.
- **Why:** `Agent.stop` aborts the run but nothing removes the row in `Control`'s approvals table; `attentionOf` returns `approval` whenever `pendingApprovals > 0`, before looking at the status; `canArchive` (`clients/pi-roam/agent-tree.ts`) counts `pendingApprovals > 0` as busy, while the Worker's `archiveAgentTree` uses `isAgentBusy(status)` and would allow it.
- **Severity:** high (a button that says "Approve" on an email and does nothing; archiving blocked in the page with no reason shown; page and Worker disagree about "busy"). **Kind:** fix. **Status:** seen (offline, 1440×900). [Picture](../pictures/list/offline-stopped-family-approval-card-remains.png).

### L3. "Next agent in the list" and "Previous agent in the list" do nothing
- **Where:** Ctrl+Alt+↓ / Ctrl+Alt+↑, and the two commands in the palette.
- **What happens:** nothing. Expected: the next or previous row opens.
- **Reproduce:** preview, 1440×900, open any agent, press Ctrl+Alt+↓: the address does not change. `document.querySelectorAll(".list li > a").length` is 0 with 16 rows on screen.
- **Why:** `web/palette.tsx` `step` selects `.list li > a`; since rows became swipeable each link is inside `div.row` (`web/agent-list.tsx` `Rows`), so the selector matches nothing. No test covers `step`.
- **Severity:** medium (a documented shortcut and two palette commands are dead; the only keyboard way to walk the list). **Kind:** fix. **Status:** seen (preview, 1440×900). Belongs to `global/palette-and-shortcuts.md` too.

### L4. A second swipe action while one is in flight is dropped silently
- **Where:** the list on a phone, swiping "Read" (or pressing "Pin", "Archive") on one row and then another before the first has been answered.
- **What happens:** the second row slides, shows its word, springs back, and nothing is sent. No notice. Expected: both happen, or the second is refused visibly.
- **Reproduce:** preview with `PREVIEW_SLOW_MS=4000`; swipe "Rain alerts" right 100 px, then "Upgrade the map library" right 100 px; after 14 s the first is read, the second still bold.
- **Why:** `useRowSwipes` holds one `useAction()` for all rows; `run` returns `false` when `running.current` is set, and `act` has already called `setSwiped(undefined)`.
- **Severity:** medium (an action the owner believes they took did not happen; on a slow connection it is the normal case when clearing several rows). **Kind:** fix. **Status:** seen (preview, 390×844).

### L5. A row shows nothing while its swipe action is in flight, and failure is reported far from it
- **Where:** any swipe action on a slow or broken connection.
- **What happens:** between release and the list's next read the row is exactly as before (still bold after "Read"; still in its group after "Pin"). With 4 s answers that was 7.8 s. On failure the red notice is at the top of the list under the filters, possibly scrolled out of sight; it stays until the next swipe action; and if the list's own read is failing, the list's notice is shown in that place instead, so the swipe's failure has no notice of its own.
- **Why:** `act` awaits the request and then `refresh()` with no optimistic change; `<Notice problem={problem ?? swipes.problem} />` in `AgentList`.
- **Severity:** medium. **Kind:** fix. **Status:** seen (preview, 390×844: the 7.8 s; the notice with the server stopped).

### L6. A shared agent's row opens onto an empty block when swiped left, and the next tap is swallowed
- **Where:** "Shared with you" on a touch device.
- **What happens:** the row does not follow the finger; on release it jumps 84 px left over a blank blue block and counts as open. The next press anywhere only closes it; a tap on a row in that moment does not open the agent.
- **Reproduce:** preview, 390×844; swipe "Why sign-ups dipped in March" left 100 px.
- **Why:** `goes` returns true for any leftward move (`by < 0 ||`); `end` tests `at < (-ACT_WIDTH * actsOf(agent).length) / 2`, which is `at < 0` with no buttons; `.row[data-open] > a { translate: -84px 0 }` applies for any `data-acts` but 2; `Behind` renders the empty `span.mark` on the accent colour.
- **Severity:** medium. **Kind:** fix. **Status:** seen (preview, 390×844). [Picture](../pictures/list/phone-shared-row-swiped-left-empty-block.png).

### L7. Nothing can be done to an agent from the list with a mouse, a keyboard or a screen reader
- **Where:** the list on a desktop.
- **What happens:** Pin, Unpin, Read, Unread, Archive and Restore exist in the list only behind a touch swipe; the buttons are not in the page until a finger moves the row. With a pointer the only action is opening the row, which marks it read. "Mark as unread" from the menu also leaves the agent (`go("/")`: the new-agent screen on a wide page). "Read without opening" exists for touch only.
- **Why:** `followSwipes` listens to touch events only; `Behind` is rendered only for the swiped row.
- **Severity:** medium (phone and desktop differ for no stated reason; nothing for assistive technology). **Kind:** product call. **Status:** read, and seen as an absence at 1440×900.

### L8. The filters count families; "for you", "working" under a row and "with news" count agents
- **Where:** the list and the chat's back button.
- **What happens:** "Needs you 1" above a single row whose line reads "3 agents · 3 for you", while the back button reads "All agents, 3 with news". In the preview: "Needs you 6", "Unread 4" and "6 with news" (or 7, depending on which agent is open) for the same state.
- **Why:** `Filters` counts nodes that `passes`; `startedWords` counts agents below; `withNews` counts agents, children included, and merges needs-you and unread.
- **Severity:** medium (three numbers for "what needs me" that never agree). **Kind:** product call. **Status:** seen (offline, 1440×900; preview both sizes). [Picture](../pictures/list/offline-family-pinned-by-child-three-for-you-needs-you-1.png).

### L9. A row leaves the "N done" fold when it is opened, and "Archive done" then skips it
- **Where:** a wide page; open a row from inside "2 done".
- **What happens:** the row jumps out of the fold up into the group's rows (with its tick), the fold reads "1 done", and "Archive done" archives only the other. Selecting something else drops it back.
- **Why:** `groupsOf`: `resting = of.filter((node) => held?.id !== node.agent.id && isResting(node, now))`; `useHeld` holds whatever is selected.
- **Severity:** medium (the thing looked at moves because it was looked at; a bulk action silently excludes the open one). **Kind:** product call. **Status:** seen (preview, 1440×900). [Picture](../pictures/list/wide-open-done-row-leaves-fold.png).

### L10. A fold line that opened by itself cannot be closed, and records the press
- **Where:** the "N agents" line under a parent (and the "N done · N quiet" line) while an agent inside it is open, on a wide page.
- **What happens:** pressing the line does nothing visible; `aria-expanded` stays `true`. The press is stored as "closed" on the device, so the fold shuts when the owner later leaves, even if they had opened it by hand before.
- **Reproduce:** preview, 1440×900; open the fold under "Offline mode"; open "Try Samsung Internet"; press the fold line.
- **Why:** `shows = isOpen || below.some(selected)`; `onClick` does `setOpen(!shows)` and `localStorage.setItem(key, shows ? "closed" : "open")`.
- **Severity:** medium (a control that ignores presses and changes a stored preference). **Kind:** fix. **Status:** seen for the "N agents" line (preview, 1440×900); read for the resting line (same code).

### L11. A filter can show nothing, or only folded headings, and says nothing
- **Where:** the list with a filter pressed.
- **What happens:** (a) when the last passing family stops passing, the pill stays ("Unread 0") over a blank list with no words; swiping "Read" on each row under "Unread" removes the rows one by one until that is reached. (b) A folded group stays folded under a filter: with "Working" pressed and the group folded the whole list is "? weather-app 1 ›". (c) The filter is not in the address and is lost on reload.
- **Why:** `shown` drops empty groups; `agents?.length === 0` is the only empty message; `Group` reads `useFold` regardless of the filter; `filter` is `useState`.
- **Severity:** medium. **Kind:** product call. **Status:** seen (preview, 390×844). Pictures: [blank](../pictures/list/phone-filter-with-nothing-is-blank.png), [heading only](../pictures/list/phone-working-filter-folded-group-only-heading.png).

### L12. The last fold in a parent's conversation counts archived children; the list's line does not
- **Where:** a parent one of whose children was archived on its own.
- **What happens:** the list says "1 agent" under the row; the end of the parent's conversation says "2 agents" and lists the archived child like the others, with nothing to say it is archived.
- **Why:** `Chat` builds `nodesOf(agents)` from every agent; `groupsOf` builds its tree from `agents.filter((agent) => agent.archivedAt === undefined)`.
- **Severity:** medium. **Kind:** fix or product call. **Status:** seen (offline, 1440×900).

### L13. The same children are shown three ways: three sets of signs, two orders, twice in one conversation
- **Where:** the list's "N agents" line; "Started N agents" under a turn; the fold at the end of the parent's conversation.
- **What happens:** the list's line shows a blue dot (unread) and a faded pulsing dot (working) and no sign for "for you"; the chat's last fold shows the row marks ("?", "!", turning ring, blue dot); the chevron leads in one and trails in the other. Children are in start order in the list and under the turn, in mark order in the last fold. While the starting turn is the newest, the two chat folds sit a few lines apart and open to the same lines. The chat's folds forget they were open when the owner visits a child and returns. A single started agent gets a bare line with no heading.
- **Why:** `Started` (list) vs `Below` and `StartedAgents` (chat) are three components; `Fold` keeps `open` in component state and `Chat` is keyed by agent id.
- **Severity:** medium (inconsistency in the product's main new idea). **Kind:** product call. **Status:** seen (preview, 1440×900). [Picture](../pictures/list/wide-parent-chat-children-listed-twice.png).

### L14. A family is pinned by any member but can be unpinned only on that member
- **Where:** "Pinned", for a family whose pinned member is a child.
- **What happens:** the family's row is under "Pinned"; its swipe and its ⋯ menu offer "Pin", not "Unpin". Pinning the head as well then needs two unpins to undo. The owner has to find the pinned child. The flag also survives archiving, so a restored family returns to "Pinned".
- **Why:** `groupsOf`: `isPinned = familyOf(node).some(pinned)`; `actsOf` and `ownItems` read `agent.pinned` of the one agent; `pinAgent` updates one row.
- **Severity:** medium. **Kind:** product call. **Status:** seen (offline, 1440×900).

### L15. "Archive" is missing, with no reason, whenever anything below is busy
- **Where:** a head's swipe (the row moves 84 px for "Pin" alone), the chat's bar (no archive button), the menu, the next steps.
- **What happens:** nothing says "3 agents are still working" or which. If the page is out of date and the request goes anyway, the words are "still running: Mailer" for an agent whose row says "Waits for your approval".
- **Why:** `canArchive`; `archiveAgentTree` returns names of busy members; the route formats them as `still running: …`.
- **Severity:** medium. **Kind:** product call. **Status:** seen (offline, 1440×900).

### L16. Swipe "Archive" is one press, in the colour of "Read", with no way back in place
- **Where:** the buttons behind a row.
- **What happens:** one press archives the agent and everything below it and ends their watches and schedules for good. The chat's archive button asks for a second press within 3 s. "Archive" and the "Read" block share the accent colour. "Archive done" is likewise one press for several families. After either, the only undo is to open "Archived", find each family and restore it, which does not bring back watches or schedules.
- **Why:** `Behind` calls `act` directly; `.behind button[data-kind="archive"]` and `.behind .mark` both use `--accent`; `ArchiveButton` arms.
- **Severity:** medium (irreversible parts behind an unguarded press; inconsistent with the chat). **Kind:** product call. **Status:** seen (preview, 390×844; offline for the family).

### L17. Swiping a head right when its blue dot is a child's makes more unread
- **Where:** a family row with a blue dot and a head that is not bold.
- **What happens:** the word behind the row is "Unread" and releasing marks the head unread too. Nothing in the list marks a family, or the child, read without opening the fold and swiping the child.
- **Why:** `markOf(agent)` looks at the head only; `signOf` looks at the family.
- **Severity:** medium. **Kind:** product call. **Status:** seen as the label (offline, 1440×900: head offered "Unread" while two children were unread); the effect is read.

### L18. Each child's report makes the parent unread, and a child's question to its parent is "finished"
- **Where:** a parent with several children; the parent's conversation.
- **What happens:** every report starts a run of the parent that is owed to the owner, so a parent of five can become unread (and, when the judge is unsure or the answer asks, "?") five more times after its own answer was read. A child whose answer is a question shows in the parent as "‹name› finished" and on its own row as a grey line with no mark.
- **Why:** `deliver`: `this.#runAsked(envelope.text, envelope.source !== "agent")`; a report's source is `child_result`. The report row's words depend only on `failed`.
- **Severity:** low to medium. **Kind:** product call. **Status:** seen (offline, 1440×900: the head went unread and "?" after each of two reports; no judge runs offline, so "?" there is the unsure verdict).

### L19. Stopping a family clears the line and question of members that were at rest
- **Where:** the list after "Stop it and its agents".
- **What happens:** a head that was at rest with "?" and a status line shows no mark, no line, and nothing that says "stopped"; children keep a blue dot if they were unread but lose "?".
- **Why (inference):** `Agent.stop` on an agent at rest still settles as aborted and drops the kept outcome (the head's `activity` and `saidThrough` were empty afterwards); `attentionOf` gives no needs-you to `stopped`.
- **Severity:** medium (state lost by an action aimed at something else; already noted for a single agent in `foundations/agent-states.md`). **Kind:** product call. **Status:** seen (offline, 1440×900).

### L20. A folded group hides that something in it is working, and never shows "done"
- **Where:** a folded group's heading.
- **What happens:** "? ! ● weather-app 6 ›" for a group in which an agent is working: the working family's mark is "?", so no ring. The heading shows a count only while folded, and that count includes resting families that the unfolded group hides behind another fold.
- **Why:** `Marks` shows each family mark once from `nodes` (not `resting`), in the fixed list needs-you, failed, working, unread.
- **Severity:** low. **Kind:** product call. **Status:** seen (preview, 390×844). [Picture](../pictures/list/phone-folded-group-hides-working.png).

### L21. "No project" moves among the project groups, and groups reorder when the owner writes
- **Where:** the order of groups.
- **What happens:** "No project" is ordered with the projects by the most recently written-to head agent; in the preview it is second of four. Writing to an agent can move its group to the top at the next read. Inside a band, rows are also ordered by when the owner last wrote, so an agent that just finished unprompted work does not move.
- **Why:** `groupsOf`: `projects` is a `Set` built from `byAsked`, and the group for `undefined` is one of them; `lastAsked = askedAt ?? createdAt`.
- **Severity:** low. **Kind:** product call. **Status:** seen as the order (preview); the reordering on writing is read from the code and `agent-groups.test.ts`.

### L22. Child rows on a wide page show three to five letters of their status line
- **Where:** an open "N agents" fold at 1440×900.
- **What happens:** "Try Chrome on An… Offl… 1h", "Try Samsung Inter… Ask… 1h". The full text is a hover tooltip.
- **Why:** `.list ul ul a` puts name (`fit-content(60%)`), line and state on one row inside a 300 px column minus 23 px of indent.
- **Severity:** low. **Kind:** product call. **Status:** seen (preview, 1440×900). [Picture](../pictures/list/wide-children-open-lines-cut-to-four-letters.png).

### L23. The floating "+" covers the end of a row
- **Where:** the list on a phone, whichever row is under the button.
- **What happens:** the row's time and its calendar or eye, and the end of its line, are under the 56 px button. The list has room at its very end, so only the last rows can be scrolled clear.
- **Severity:** low. **Kind:** fix. **Status:** seen (preview, 390×844). [Picture](../pictures/list/phone-list-top-plus-covers-row.png).

### L24. The open agent's row lags its own chat
- **Where:** a wide page, the shaded row beside a chat that says "Working…".
- **What happens:** the row keeps its old line and time for up to 5 s after the chat shows the run, and for up to 5 s after it ends.
- **Why:** `withLive` (`clients/pi-roam/agent-tree.ts`), which overlays the stream's `busy` on the list, is defined and tested and called by nothing in `web/`.
- **Severity:** low. **Kind:** fix. **Status:** read only.

### L25. Two signs for "working", and the calendar and eye vanish while working
- **Where:** rows and fold lines.
- **What happens:** the row's mark for working is a turning green ring; the "N agents" line and the chat's "Working…" use a pulsing green dot. A working agent's row shows neither its calendar nor its eye, so "has a schedule" cannot be told from the list while it runs.
- **Why:** `.sign[data-mark="working"]::before` (`turning`) vs `.working` (`working` keyframes); `State` returns `null` when `status === "running"`.
- **Severity:** low. **Kind:** product call. **Status:** the two signs seen (preview); the missing signs read only.

### L26. "Unread" is offered on a working agent and on an archived one
- **Where:** swipe right.
- **What happens:** on a working agent nothing shows until its run ends, and then it is unread whatever the owner saw. On an archived agent it gives a blue dot and bold name under "Archived", and a blue dot on the folded "Archived" heading, counted by no filter and by nothing else.
- **Why:** `markOf` checks only `access` and `unread`; `attentionOf` treats `seenThrough === 0` as unread for any agent at rest, archived or not.
- **Severity:** low. **Kind:** fix. **Status:** archived: seen (preview, 390×844). Working: the label seen (preview), the later effect read.

### L27. A right swipe gives no sign of its threshold, and flicks count one way only
- **Where:** swipe right.
- **What happens:** nothing changes at 84 px; a release at 80 px does nothing and at 90 px marks. A fast short flick opens the buttons to the left but never marks to the right.
- **Why:** `end`: `at >= ACT_WIDTH && mark` vs `… || (isFlick && by < 0)`.
- **Severity:** low. **Kind:** product call. **Status:** seen (preview, 390×844).

### L28. A stale list looks alive
- **Where:** the list while reads fail.
- **What happens:** rows stay with a notice above the first group ("Can't reach the server."), and their times keep counting up ("7m", "9m") because the page redraws every minute, so the list looks current. Stale "Yes"/"No" and swipe buttons can be pressed.
- **Severity:** low (already in `foundations/navigation.md` as "no last updated"). **Kind:** product call. **Status:** seen (preview, 390×844). [Picture](../pictures/list/phone-server-unreachable.png).

### L29. "Archive done" stops at the first refusal and does not read the list again
- **Where:** "Archive done" when one of the done families became busy, or the network drops part-way.
- **What happens:** families before the failure are archived, those after are not, a notice shows under the fold line, and the rows on screen are corrected only by the next 5-second read.
- **Why:** `archiveDone` is a `for … await` with `refresh()` after the loop; `useAction` catches.
- **Severity:** low. **Kind:** fix. **Status:** read; the notice under the fold line seen with the server stopped.

### L30. A line under a turn can be a bare name
- **Where:** "Started N agents" in the parent's conversation, for a child the list does not (yet) hold.
- **What happens:** the name from the call, no mark, not a link, nothing to say why; for up to 5 s after every start, and for as long as the list cannot be read.
- **Why:** `StartedAgents` looks the child up by `requestId` in the list; `AgentLines` falls back to a `span`.
- **Severity:** low. **Kind:** fix. **Status:** read only.

## State machines

### LM1 ★ Where a family's row is (group, band, fold)
- **Where:** `clients/pi-roam/agent-groups.ts` `groupsOf`, `placeOf`, `isResting`, `signOf`; `web/agent-list.tsx` `useGroups` (a 60 s clock), `useHeld`.
- **States:** group ∈ {Pinned, a project, No project, Shared with you, Archived} × band ∈ {needs you or failed, unread, working, rest} × {in view, in the resting fold as done, in the resting fold as quiet} × {held, not held}.
- **Made from:** per member: `archivedAt`, `pinned`, `access`, `needsYou`, `unread`, `status`, `watches`, `schedules`, `landings`, `updatedAt`, `seenAt`; of the head: `project`, `askedAt`, `createdAt`; the page's clock; the selected id and the band it had when selected.
- **Moves on:** every list read; the 60 s tick; selecting another agent.
- **Smells:** a pure function recomputed whole, so every transition is a jump with no animation and no event. The band order (unread above working) contradicts the mark order (working above unread). Held changes membership of the resting fold, not only the band, so "Archive done" depends on what is open. "Pinned" is "any member"; the project is "the head's". Quiet uses the page's clock and the Worker's timestamps. Combination nobody chose: mark "?" (a 3-day-old question) + resting as quiet + counted in "Needs you".

### LM2 The mark of a family
- **Where:** `signOf`.
- **States:** `needsYou`, `failed`, `working`, `unread`, `done`, `none`; first that holds over all members.
- **Smells:** one sign for N agents hides every lower state (a working family that also asks shows no working anywhere on the row or the folded group). `done` is the only state defined by absence plus landings, and exists only if a branch exists.

### LM3 A fold (group, resting, started)
- **Where:** `web/agent-list.tsx` `useFold` (`folded/<hash>`), `Resting` (`resting/<hash>`), `Started` (`started/<hash>`); `localStorage`.
- **States:** group: folded / unfolded, default unfolded except "archived". Resting and started: {stored open, stored closed, never stored} × {forced open because the selected agent is inside, not forced}.
- **Moves on:** a press; the selection changing.
- **Smells:** `setOpen(!shows)` with `shows = isOpen || forced` makes a press a no-op while forced, yet writes "closed". Stored state is read once per mount, so two tabs disagree until reload. A filter neither opens nor remembers folds.

### LM4 The filter
- **Where:** `web/agent-list.tsx` `AgentList` (`filter`), `Filters`, `passes`.
- **States:** none; needsYou; unread; working; each × {something passes, nothing passes}.
- **Smells:** page memory only. A pill hides at count 0 unless pressed, so the row of pills changes width under the pointer. "Nothing passes" has no design.

### LM5 ★ A swiped row (extends P10)
- **Where:** `web/swipe.ts` `followSwipes` (`from`, `isSwiping`); `web/agent-list.tsx` `useRowSwipes` (`swiped: {id, isOpen}`, `closedAt`, one `useAction`, inline `style.translate`).
- **States:** at rest; touched and undecided (< 10 px); following; open; action in flight; just closed (400 ms).
- **Constants:** slop 10 px; sideways ratio 1.5; flick 0.5 px/ms; edges 24 px; button and mark threshold 84 px; left limit 1.2 × buttons; right limit 126 px; closed window 400 ms.
- **Smells:** "open" is reachable with zero buttons (a shared row). One in-flight slot for all rows drops a second action. What is offered is recomputed from the newest list at release, so the action taken can differ from the word shown when the drag began. The translate is written both inline (while following) and by CSS from `data-open` and `data-acts` (only 1 and 2 buttons have styles).

### LM6 "Archive done"
- **Where:** `web/agent-list.tsx` `Resting` (`useAction`, `archiveDone`).
- **States:** idle; in flight (button disabled); failed part-way (notice).
- **Smells:** N sequential requests with no transaction; the set is computed at press time from the last list; the held agent is excluded.

### LM7 ★ A child as the page knows it
- **Where:** `clients/pi-roam/chat-model.ts` `startedAgent` (from the `agent_start` call's status), `web/chat-rows.tsx` `StartedAgents` (lookup by `requestId` in the list), `Below` (the list's tree, archived included), `web/agent-list.tsx` `Started` (the list's tree, archived excluded).
- **States:** call being written (nothing); call made, child not in the list (bare name); child in the list (line with state); child archived alone (in the chat's last fold, not in the list's line); call failed without a report (nothing).
- **Smells:** three components compute "the children" from two different sets. The line under an old turn shows present state. Lookup is by a derived id, so a child found by the list but whose call the conversation has compacted away shows only in the last fold.

### LM8 ★ Stopping and archiving a family
- **Where:** `src/index.ts` (`stop` with `tree`, `archive`, `restore`), `src/control.ts` (`archiveAgentTree`, `restoreAgents`), `web/chat.tsx` (`busy ? stop : compact`, `mayArchive`), `clients/pi-roam/agent-tree.ts` (`canArchive`).
- **States per family:** some member busy / none busy; × some approval pending / none; × archived / listed; × head busy / head at rest.
- **Smells:** "busy" has three definitions: the Worker's `isAgentBusy(status)`; the page's `canArchive` (`running`, `waiting_approval` or `pendingApprovals > 0`); the page's "working" (`running`). Stop-the-family is gated on the head's own run. Stopped + approval pending is reachable and blocks archive in the page but not on the Worker.

## Corrections

- **Glossary, *Working* and *Mark*; `foundations/agent-states.md` ("pulsing dot" in the mark table and the place-by-place table).** The row's mark for working is a turning green ring (`.sign[data-mark="working"]::before`, `animation: turning 1s linear infinite`). The pulsing dot (`.working`) is used on the list's "*N* agents" line and beside "Working…" in the chat. Seen in the preview.
- **`foundations/agent-states.md`, run-state table, `failed`: "For a run that was not owed (a child's), the red line shows without the '!'."** The line is red only when the row's agent needs you with a failure (`.line[data-kind="failure"]`, and `data-kind` is `needsYou`). An unowed child's "Failed: …" is the ordinary grey. Read from `web/agent-list.tsx` `Row` and `web/page.css`; not seen.
- **`foundations/agent-states.md`, "How fresh each place is": "'Working' in the open agent's own row: the chat's live link, ahead of the list: none".** At `503c472` nothing in `web/` calls `withLive`; `main.tsx` passes the list's rows to `AgentList` unchanged. The open agent's row is as late as any other.
- **`foundations/agent-states.md` ("The Pi plugin's list uses the same grouping, order and marks as the page (it shares `agent-groups.ts`)") and the pilot ("Pi shows the same list and marks through the shared list model").** `agent-groups.ts`, `agent-landing.ts` and most of `agent-tree.ts` live in `clients/pi-roam/` but are imported only by `web/` and by tests; the plugin's own `session-list.ts` imports just `isSession`. Whoever writes `interfaces/pi-plugin.md` should confirm what Pi shows; it is not this model.
- **`foundations/turn-model.md`, "What can start a run", row "A child reports back: owed: no, unless the run was already owed".** `deliver` sets `owed` to `source !== "agent"`, and a report's source is `child_result`, so the run a report starts is owed. Seen in the offline Worker: a head whose run had ended became unread with `needsYou: "question"` after each child reported.
- **`foundations/objects.md`, "Parents and children": "under the turn that started them, a 'Started *N* agents' fold and a live line per child".** There are two separate things: under the turn, lines per child, folded behind "Started *N* agents" only when the turn started two or more; and, at the very end of the conversation, a second fold titled with marks and "*N* agents · …". Neither is live; both follow the list's 5-second read.
- **`foundations/objects.md`: "A child lands in its parent's project and is shared the same way."** True at start. Afterwards, sharing changed on a child applies to that child and below only (`shareAgentTree(owner, id, …)` from the route), while moving any member re-shares the whole family from the top (`moveAgent`).
- **`foundations/agent-states.md`, "Order within a group: … the one the owner wrote to most recently first".** Add: it is the *head agent's* "last written to" (falling back to its creation), and the same clock orders the project groups among themselves, "No project" included. The glossary's *Group* entry lists "No project" after the projects; it has no fixed place.
- **Glossary, *Archived*: "out of filters, counts …"; `foundations/agent-states.md`: "Archived: no mark of any kind".** An archived agent can be marked unread by a swipe and then shows the blue dot and a bold name under "Archived" (seen in the preview; the Worker's `attentionOf` allows it because seen-through 0 counts for any agent at rest). The tick can also apply (read only).
- **State machine P13 ("a fold opens by itself when the selected agent is inside it and closes again when the owner leaves").** Add that while it is open that way a press cannot close it and is stored as "closed"; and that the *head* of a resting family is not "inside" the fold while selected: it is taken out of the fold altogether.
- **State machine P10.** "Released past 84 px to the right" is right; add that the left threshold is half the buttons' width (42 or 84 px) or any leftward flick over 0.5 px/ms, and that "open" is reachable for a row with no buttons.
