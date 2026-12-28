# Triage

Everything the documents found that looks wrong: defects, and also behaviour that works as coded and is still wrong for a person. Deduplicated by root cause. **Status** says whether it was *seen* in the running page (and where) or *read only* from the code at `503c472`.

> This is the first version, from the foundations and the pilot only (entries B-01 to B-24). The feature documents are being drafted by fifteen agents in parallel; their candidates are in `raw/*.md` as they land and will be merged here with new numbers. IDs are not renumbered.

## Summary

The largest cluster is **state collapse**: the product keeps seven facts about an agent and each interface shows a different, lossy projection of them (B-01 to B-09). The second is **time gaps with no state of their own**: between press and acceptance, between a run ending and the judge returning, between the list's 5-second reads, between two devices (B-10 to B-15). The third is **one word, two things** (B-16 to B-19). The rest are irreversible side effects that nothing announces (B-20 to B-22) and attention that is decided without a person (B-23, B-24).

| ID | Title | Severity | Area | Decision | Status |
| --- | --- | --- | --- | --- | --- |
| B-01 | An agent waiting for an approval counts as working in some places and at rest in others | medium | states | fix | seen |
| B-02 | A question unanswered for 3 days is folded away as "quiet" | high | list | fix | read only |
| B-03 | A pending question disappears when anything wakes the agent, not only when it is answered | high | states | product call | read only |
| B-04 | Slack and the CLI show `idle` for finished, asking, stopped-by-button and never-ran alike | medium | interfaces | product call | read only |
| B-05 | A stopped agent looks like any agent at rest, though its schedules and watches are gone | high | states | fix | read only |
| B-06 | "Done" needs a landed branch, so agents that do not code are never done and never swept | medium | list | product call | seen |
| B-07 | The row's mark is the family's but its line, time and boldness are the head's | medium | list | product call | seen |
| B-08 | The mark ranks working above unread; the order ranks unread above working | low | list | fix | read only |
| B-09 | A child's question never reaches the owner | medium | children | product call | seen (preview data) |
| B-10 | After a run ends the row is unread with no line until the judge returns | low | states | fix | read only |
| B-11 | A "Yes" from the list does not say what it answers and can answer a later question | high | list | fix | read only |
| B-12 | A press on "Yes"/"No" shows nothing while the request is in flight | low | list | fix | read only |
| B-13 | A chat shown from memory or while reconnecting looks exactly like a live one | high | chat | fix | read only |
| B-14 | Nothing anywhere says the page is offline or how old what it shows is | medium | page | fix | read only |
| B-15 | Suggested replies appear only when the list's and the chat's idea of the last entry agree | low | chat | fix | read only |
| B-16 | "Stop" names two actions with very different consequences | high | chat | fix | read only |
| B-17 | "Waiting" means four things | medium | words | product call | read only |
| B-18 | Refuse / Reject / deny; Working / running / busy; needs you / for you / with news | low | words | fix | read only |
| B-19 | "Unread" filter and blue dot disagree with "with news" and "Needs you" about what counts | low | list | product call | seen |
| B-20 | Archiving ends schedules and watches for good and says nothing | high | archive | fix | read only |
| B-21 | A message restores one agent; "Restore" restores the family | medium | archive | fix | read only |
| B-22 | The seven-day sweep runs when someone reads the list | low | archive | product call | read only |
| B-23 | An open chat on a visible page is marked read without anyone looking | medium | attention | product call | read only |
| B-24 | A member who prompts a shared agent gets no signal that it answered | medium | sharing | product call | read only |

## High

### B-02: A question unanswered for 3 days is folded away as "quiet"

- **Where the owner meets it:** an agent asked something; the owner did not get to it for a long weekend.
- **What happens / expected:** after 3 days with no activity and no look, the family leaves the top of its group and is folded under "*N* quiet" at the bottom, together with agents that have nothing to say. It still counts in "Needs you *n*". Expected: the older an unanswered question, the more visible, or at least not less.
- **Reproduce:** an agent with needs you = question whose `updatedAt` and `seenAt` are both more than 3 days old.
- **Why:** `clients/pi-roam/agent-groups.ts` `isResting`: `isQuiet && (mark === "none" || (mark === "needsYou" && !waitsForApproval(node)))`. Approvals are exempt; questions are deliberately included.
- **Decision:** fix, or a product call on what "quiet" is for.
- **Raised by:** [agent-states](foundations/agent-states.md#the-mark-what-the-list-shows-for-a-family).

### B-03: A pending question disappears when anything wakes the agent

- **Where:** an agent asks "Shall I merge?" and is also watching the pull request. A check finishes; GitHub wakes it; it writes "Checks are green." and rests.
- **What happens / expected:** the moment the wake is accepted, the previous outcome (line, needs-an-answer, replies) is deleted. Whether the owner is still asked depends on whether the judge finds a question in the *new* last answer. The list goes from "?" to working to a blue dot; the question is now somewhere up the conversation behind "Worked for…". Expected: a question stays open until answered or withdrawn.
- **Why:** `src/agent.ts` `#runAsked` (`kv.delete("outcome")`), called from `deliver` for every source.
- **Decision:** product call: questions as objects with their own life, or instruct the agent to restate.
- **Raised by:** [agent-states](foundations/agent-states.md#unread-and-needs-you), [turn-model](foundations/turn-model.md).

### B-05: A stopped agent looks like any agent at rest

- **Where:** after "Stop it and its agents" (page), `!stop` (Slack), `cloud-agents stop`, or a parent's `agent_stop`.
- **What happens / expected:** the row has no mark and no line; the chat says nothing; the chips for schedules, watches and portals are simply gone and the sandbox is off. Slack and the CLI say `[stopped]`. Expected: the page says it was stopped, by whom, and what was removed.
- **Why:** `src/agent.ts` `stop` (removes schedules, portals, watches, sandbox; sets `stopped`); `web/agent-list.tsx` and `web/chat.tsx` never read `status === "stopped"`; `src/outcome.ts` `attentionOf` suppresses needs-you for it.
- **Raised by:** [agent-states](foundations/agent-states.md#run-state).

### B-11: A "Yes" from the list does not say what it answers

- **Where:** "Yes"/"No" under a row; also the one-press replies in the chat.
- **What happens / expected:** the message is the bare word, queued, not tied to the question. If the agent was woken, or answered from another device, after this page last read the list (up to 5 s visible, any length hidden or offline), the "Yes" is read after the current run as an answer to whatever is said next. Expected: an answer to a question that is no longer open is refused or shown as such.
- **Why:** `web/agent-list.tsx` `Answers.say` sends `{ text, steer: false, id }`; `about` (the said-through entry) is used only locally. Same in `web/next-steps.tsx`.
- **Raised by:** [answers from the list](list/answers-from-the-list.md#edge-cases).

### B-13: A chat shown from memory or while reconnecting looks exactly like a live one

- **Where:** opening an agent seen earlier in this tab; returning to a phone after a while; a dropped connection.
- **What happens / expected:** the conversation shows as it was, with no sign that it is old or that the link is down. "Working…" may show for an agent that finished an hour ago, or the reverse. Only an error the page did not cause shows a notice. Expected: the reader can tell live from stale.
- **Why:** `web/hooks.ts` `useTimeline` (`isFromBefore`, `fresh` are used only for `busy` and for marking seen); `web/chat.tsx` renders nothing for them.
- **Raised by:** [navigation](foundations/navigation.md#staying-up-to-date).

### B-16: "Stop" names two actions with very different consequences

- **Where:** the Stop button in the message box; "Stop it and its agents" in the ⋯ menu and sheet.
- **What happens / expected:** the button ends the run and keeps everything else. The menu item ends the run of the agent and of every agent below it, and also deletes all their schedules and watches, closes portals and shuts their sandboxes down, with no confirmation and no account of what was removed. The label mentions only "its agents". The menu item is offered only while the agent itself is busy, so a resting parent with running children cannot stop them from its own menu.
- **Why:** `web/chat.tsx` (`stop` → `api.abort`; menu → `api.stopTree`), `src/index.ts` `stop` route, `src/agent.ts` `stop`.
- **Raised by:** [turn-model](foundations/turn-model.md#stop).

### B-20: Archiving ends schedules and watches for good and says nothing

- **Where:** any way of archiving, including "Archive done", the 7-day sweep's exclusion aside (it skips agents that have them), and the agent archiving itself.
- **What happens / expected:** "Morning sign-ups" with a weekday schedule is archived with two presses; the schedule is deleted; "Restore" brings the agent back without it; nothing at either moment says so. Expected: a warning before, or restoration after.
- **Why:** `src/control.ts` `archive` (`unwatch`, `unschedule`, `closePortals`); the tool description of `agent_archive` tells the *agent* ("their schedules and watches end for good") but the page tells the owner nothing.
- **Raised by:** [agent-states](foundations/agent-states.md#archived-and-how-an-agent-gets-there-and-back).

## Medium

### B-01: An agent waiting for an approval is working in some places and at rest in others

- **What happens:** run state `waiting_approval` is busy (cannot be archived; no unread) but every "working" test in the page is `status === "running"`: no pulsing dot, not in "Working *n*" or "1 working", the time shows on the row as for a resting agent; and until the chat's live link answers, the chat itself treats it as at rest (turn folded, no Stop). Once live, the chat uses the agent's own busy flag and shows Stop.
- **Why:** `web/agent-list.tsx` (`State`, `passes`), `clients/pi-roam/agent-groups.ts` `signOf`, `web/started.ts`, `web/chat.tsx` (`busy`), `clients/pi-roam/agent-tree.ts` `withLive`.
- **Status:** seen in the preview at 390×844: "Reply to the venue · 50m · Waits for your approval", "Working 1" not counting it.

### B-04: Slack and the CLI show `idle` for everything at rest

- **What happens:** `!ls` and `cloud-agents ls` print the run state word. An agent asking the owner a question, one that finished, one stopped with the button and one that never ran are all `[idle]`; unread and needs-you are not printed at all.
- **Why:** `src/index.ts` (Slack fleet line), `cli/cloud-agents.ts` (`ls`).

### B-06: "Done" needs a landed branch

- **What happens:** the green tick, "*N* done" and "Archive done" exist only for families whose every landing is over. Research, errands and anything outside a repository can only ever be "quiet" after 3 days or archived by hand or after 7.
- **Why:** `clients/pi-roam/agent-groups.ts` `signOf` (`landedOf(...)?.over === true`).
- **Status:** seen in the preview: "2 done" only under website, whose agents have merged landings; "Trains to Lisbon" (finished, 2 days) has no mark.

### B-07: The mark is the family's; the rest of the row is the head's

- **What happens:** "Offline mode" shows "?" with the line "npm test -- --run src/offline" and no time. The "?" belongs to a grandchild-level row hidden behind "5 agents · 1 working · 1 for you". The row gives no reason for its own mark; "Yes"/"No" for a child are not offered on the head row.
- **Why:** `signOf(node)` uses `familyOf`; `Row` uses `agent` for name, line, state.
- **Status:** seen in the preview at 390×844.

### B-09: A child's question never reaches the owner

- **What happens:** a child's run is not owed, so its question does not make it unread, need you, or alert, even when the parent is at rest and nobody will ever read it. In the preview, "Try Samsung Internet" has the line "Asks whether to go on without a device"; in real data that row would be grey with no mark.
- **Why:** `src/agent.ts` `deliver` (`#runAsked(text, envelope.source !== "agent")`), `src/outcome.ts` `attentionOf`, `tellAt` (`!run.isChild`).
- **Decision:** product call: the parent is meant to handle it; nothing checks that it did.

### B-17: "Waiting" means four things

Waits for your approval; waits for you (question or failure); waits for the world (a watch or schedule); a queued message waits. The row for the third reads like prose from the judge ("Opened a pull request, waits for its checks") with only an eye sign to tell it from a finished agent. See the glossary. (Thomas is changing how the third is shown on `main`.)

### B-21: A message restores one agent; "Restore" restores the family

- **What happens:** writing to an archived parent brings it back alone; its children stay archived and the parent's "Started *N* agents" lines point at rows that are not in the list. Writing to an archived child brings it back as a top-level row.
- **Why:** `src/agent.ts` `deliver` (`restoreAgents(owner, [self])`) vs `src/index.ts` `restore` (`agentTree`).

### B-23: An open chat on a visible page is marked read without anyone looking

- **What happens:** on a wide page an agent left open is marked seen the moment its run ends if the end of the conversation is in view and the tab is the visible one in its window, even if the owner is in another application. It then never shows as unread, and the Slack alert for a question is suppressed if the 15 seconds have not passed ("unless they saw it").
- **Why:** `web/hooks.ts` `useEndSeen` (intersection + `visibilityState`), `src/control.ts` `alertUnlessSeen`.
- **Decision:** product call: what evidence of attention is enough to cancel an alert.

### B-24: A member who prompts a shared agent gets no signal that it answered

- **Why:** `src/sharing.ts` `forMember` strips `unread`, `needsYou`, `replies`. The answer's attention goes to the owner instead, who did not ask.

### B-14: Nothing says the page is offline or how old what it shows is

- **What happens:** a failed list read shows a red line above the rows and keeps the old rows; there is no banner, timestamp or dimming. Buttons on stale rows remain pressable.
- **Why:** `web/hooks.ts` `useAgents`, `web/notice.tsx`.

## Low

### B-08: The mark ranks working above unread; the order ranks unread above working
`signOf` order vs `PLACES` in `clients/pi-roam/agent-groups.ts`. A family that is both shows the working dot and sorts with the unread.

### B-10: After a run ends the row is unread with no line until the judge returns
`src/agent.ts` `#report`: `activity` is written only from an outcome or a failure. Usually seconds; up to a minute.

### B-12: A press on "Yes"/"No" shows nothing while the request is in flight
The buttons vanish; the row keeps its "?" until the list is read again.

### B-15: Suggested replies need the list and the chat to agree
`web/settled.ts` `repliesAt`: replies show only when the list's `saidThrough` equals the chat's newest entry and the end has been seen. Any entry after the answer (a late event row, for instance) hides them.

### B-18: Three sets of names for one thing each
See the table of names in [agent-states](foundations/agent-states.md#the-same-states-place-by-place).

### B-19: "Unread", "Needs you" and "with news" count different sets
"Needs you 6" counts families with any member needing you (including a failure, which has no filter of its own); "Unread 4" counts families with any unread member; the phone's back button says "6 with news" counting single agents that need you or are unread, excluding the open one. The three numbers are never the same and nothing explains the difference. Seen in the preview.

### B-22: The seven-day sweep runs when someone reads the list
`src/index.ts` `GET /agents` calls `control.archiveQuiet(owner)` first. Harmless in practice (the page polls), but archiving is a side effect of a read, and the Pi plugin's and CLI's reads trigger it too.
