# Agent states

What state an agent can be in, what each is called in each place, and how one becomes another. Other documents link here instead of restating. Words in *italics* are defined in the [glossary](../glossary.md).

## Summary

The product has no single "state of an agent". It keeps **five independent facts** about each agent, computes **two more** from them for the owner alone, and then each interface collapses them differently into what it shows. The page collapses them to one *mark* per *family*; Slack and the command line show the first fact raw; notifications fire on a subset of transitions of the computed ones. Most of the triage entries about "shown wrongly or not at all" come from this collapse.

| | Fact | Values | Who sets it | Stored |
| --- | --- | --- | --- | --- |
| 1 | *Run state* | `running`, `waiting_approval`, `idle`, `failed`, `stopped` | the agent reports it; the Worker overrides to `waiting_approval` while an approval waits | Worker |
| 2 | Archived | no / since when | owner, the agent, a parent, time | Worker |
| 3 | Pending approvals | a count | the agent asks; owner decides; 24 h expiry | Worker |
| 4 | What the last run came to | *said through* (entry), *owed* (yes/no), needs an answer (yes/no), *status line*, suggested replies | the agent when a run ends, then the *judge* up to a minute later | Worker |
| 5 | What the owner has seen | *seen through* (entry; 0 = marked unread), seen at (time) | any of the owner's pages; swipe; "Mark as unread" | Worker |
| 6 | Will wake by itself | watches, schedules (lists) | the agent; owner can end each | Worker |
| 7 | Where its work has got | *landings* (per branch: stage, *over*) | the sandbox reports branches; GitHub is asked | Worker |
| → | *Unread* | yes / no | computed from 1, 4, 5 | — |
| → | *Needs you* | `approval`, `question`, `failure`, or nothing | computed from 1, 2, 3, 4, 5 | — |

Plus two owner preferences that move rows but are not states of the agent: *pinned*, and which project it is in.

Source: `src/protocol.ts` (`AgentRecord`), `src/agent-rows.ts`, `src/outcome.ts` (`attentionOf`), `src/control.ts` (`toAgentRecord`, `reportAgentState`).

## Run state

```mermaid
stateDiagram-v2
    [*] --> running : started with a task
    [*] --> idle : opened without a task (Pi)
    idle --> running : a message is accepted, or something wakes it
    failed --> running : a message is accepted, or something wakes it
    stopped --> running : a message is accepted
    running --> waiting_approval : it calls a gated tool
    waiting_approval --> running : approved, refused, or expired after 24 h
    running --> idle : the run ends with an answer (or with none)
    running --> idle : Stop (the run is aborted)
    running --> failed : the run ends for another reason
    running --> stopped : "Stop it and its agents", agent_stop, !stop, cloud-agents stop
    waiting_approval --> stopped : the same
    idle --> stopped : the same (CLI, Slack and agents can stop an agent at rest)
    failed --> stopped : the same
```

What each value means for a person, and what the page does with it:

| Run state | Meaning | In the list | In the chat |
| --- | --- | --- | --- |
| `running` | A run is in progress: the model is answering, a tool is running, or a tool is *parked* (asleep until a child reports or a timer fires). | Turning ring as the *mark* unless a member of the family needs you; no time on the right; the status line is the current step. Counted by "Working". | "Working…" with the dot (or "Making room in its memory…" while compacting) unless the newest row is already a line of steps; the newest turn is unfolded; the message box shows Stop while empty. |
| `waiting_approval` | A run is in progress and is parked on an approval. | "?" mark; "Waits for your approval" as the line; **the time on the right is shown, as for an agent at rest**; **not** counted by "Working"; counted by "Needs you". | The approval card at the end of the conversation. See the note below on what else changes. |
| `idle` | At rest. Covers: never ran, finished, asked a question, was stopped with the Stop button, finished with no answer. | Whatever facts 4 to 7 say: "?" , blue dot, green tick, or nothing. | Turns folded; next steps offered. |
| `failed` | The last run ended without an answer for a reason other than being stopped. | "!" and "Failed: *reason*" in red. For a run that was not *owed* (started by another agent's message), the line reads "Failed: *reason*" in ordinary grey with no "!"; red needs the row's own agent to *need you*. | "The run ended: *detail*" in red at the end, unless the newest row is already an error. |
| `stopped` | The agent was stopped as a whole: run aborted, schedules, watches and portals removed, sandbox shut down. Lasts until the next message. | No mark, the time, and whatever line was last written (usually none). Nothing says "stopped". | Nothing says "stopped". No failure line (an aborted run shows none). |

> Technical note: `waiting_approval` is never reported by the agent. The Worker rewrites any reported state except `stopped` to `waiting_approval` whenever an undecided, unexpired approval exists for the agent, and back when none does. The agent itself still considers the run in progress.

Three consequences that are easy to miss:

- **The page's "working" is narrower than "busy".** Every check in the page that asks "is it working?" compares with `running` only: the mark, the "Working" filter, "1 working" in a family's line, whether the row shows a time, and, in the chat until its live link answers, whether the Stop button and the open turn show. An agent parked on an approval therefore looks at rest in several places while being un-archivable like a working one. Once the chat's own link is live it uses the agent's own "busy", which is true during an approval, so Stop appears there.
- **`idle` says nothing.** "Finished", "asked me something", "I stopped it", "never did anything" and "woke and found nothing to do" are all `idle`. Slack's `!ls` and the CLI's `ls` show only this word, so in those interfaces an agent that is waiting for the owner's answer is indistinguishable from one that is finished.
- **`stopped` is invisible in the page**, and is reached from the page only through "Stop it and its agents" in the ⋯ menu, which is offered only while the agent itself is busy.

Source: `src/protocol.ts` (`deriveAgentRunState`, `isAgentBusy`), `src/agent.ts` (`#state`, `#report`, `stop`, `abort`, `deliver`), `src/control.ts` (lines around `pending_approvals`, `reportAgentState`), `web/agent-list.tsx` (`State`, `passes`), `clients/pi-roam/agent-groups.ts` (`signOf`), `web/chat.tsx` (`busy`).

## What the last run came to

When a *run* *ends*, four things are decided about it, in two steps.

**At once**, by the agent: which entry it ended on (*said through*), whether it is *owed* to the owner, and, if it failed, the reason. A failed run gets its outcome immediately: needs no answer, no replies, and the reason as the status line. A stopped run gets nothing: said-through, the line and the replies are cleared, so a stopped agent has no status line at all.

**Up to a minute later**, by the *judge*, for a run that ended with an answer: the status line (at most 12 words, 120 characters), whether it *needs an answer*, up to three suggested replies, and on the first run a title that replaces the automatic name. Between the two steps the row already counts as ended and, if owed, as *unread*, but its status line is empty and it cannot *need you* yet. If the agent starts working again before the judge returns, the verdict is thrown away.

The judge's instruction for "needs an answer" is: "true if the agent asks its owner something, offers a next step that waits for a yes, or cannot go on without them. False if it only reports. If unsure, true." It sees only the task, the last message and the last 6,000 characters of the last answer, never the work. When no small model exists for the agent's provider, or the request fails after two retries, the verdict is "unsure": the line is the answer's first line, it needs an answer, there are no replies, and Slack is not told.

A run that ended with no answer text at all is not judged: the line is "Finished without an answer" and it needs nothing.

Source: `src/agent.ts` (`#settleRun`, `#judgeRun`, `#keepOutcome`, `#runAsked`, `#report`), `src/outcome.ts` (`JUDGE`, `judge`, `unsureVerdict`, `parseVerdict`), `test/outcome.test.ts`.

## Unread and needs you

Both are computed for the owner each time the list is read, from the stored facts. In order:

1. If an approval waits: **needs you: approval**. Nothing else is computed; the agent is not unread.
2. Otherwise, if the agent is busy: neither.
3. Otherwise **unread** if the owner marked it unread, or if the last run was owed and ended on an entry newer than the owner has seen.
4. And **needs you** if all of these hold: it is not archived; it is not `stopped`; the last run was owed and has ended (or it is unread); and either the run state is `failed` (**failure**) or the judge said the answer needs one (**question**).

```mermaid
stateDiagram-v2
    state "busy (no unread, no question shown)" as busy
    state "at rest, read, nothing asked" as calm
    state "unread" as unread
    state "needs you: question (unread)" as qU
    state "needs you: question (read)" as qR
    state "needs you: failure (unread)" as fU
    state "needs you: failure (read)" as fR
    state "needs you: approval" as appr

    [*] --> busy
    busy --> appr : a gated tool call asks
    appr --> busy : Approve, Refuse, or 24 h pass
    busy --> unread : an owed run ends with an answer
    unread --> qU : the judge says it asks (≤ 1 min later)
    unread --> calm : the owner sees the end / swipes "Read"
    qU --> qR : the owner sees the end / swipes "Read"
    busy --> fU : an owed run fails
    fU --> fR : the owner sees the end
    busy --> calm : a run that is not owed ends, or the run is stopped
    calm --> unread : "Mark as unread" / swipe "Unread"
    qR --> qU : "Mark as unread"
    fR --> fU : "Mark as unread"
    calm --> busy : any message or wake
    unread --> busy : any message or wake
    qU --> busy : any message or wake
    qR --> busy : any message or wake
    fU --> busy : any message or wake
    fR --> busy : any message or wake
```

Rules that follow, each of which a person can observe:

- **Reading does not answer.** A question or a failure keeps needing you after it is read. It stops only when the agent runs again (for any reason, including a schedule or a watch waking it), or is archived, or is stopped as a whole.
- **Anything that makes the agent run clears the question**, whether or not it was an answer. If a watch wakes an agent that had asked something, the question disappears from "Needs you" for the length of that run and comes back only if the judge finds a question in the *new* last answer.
- **Only owed runs count.** A run started by another agent's message (a child's first task, `agent_send`) is not owed: it never becomes unread or needs you on its own, however direct its question, because the sender gets the answer. It becomes owed as soon as a person writes to it. A run caused by a schedule, a watch, or a *child's report coming back* is owed: a parent at rest becomes unread, and may need you, after each child reports (seen in the offline Worker).
- **"Mark as unread" on an agent that has never ended an owed run** makes it unread, and it can then only be made read again by opening it and seeing the end (the swipe's "Read" needs a said-through entry to mark, and is not offered without one).
- **"Mark as unread" can create a "needs you".** For a run that was not owed (a child's question or failure), being unread is the other way to qualify, so marking such a child unread turns its row's mark to "?" or "!" and adds it to "Needs you".
- **Archiving marks as seen.** It sets seen-through to said-through, so a restored agent is never unread from before. It does not clear "needs an answer", but an archived agent never needs you; once restored (without running) a question that was pending needs you again.
- **Another member never has either.** A shared agent's row carries no unread, needs-you, replies or pin for anyone but its owner, so a member who prompted someone's agent has no signal that it answered.
- **Seen is per owner, not per device.** Seeing the end on a phone clears unread on the desktop within one list refresh (5 seconds while that page is visible).

What counts as "the owner sees the end": the invisible marker after the last row of the chat is inside the scroll area, the page is visible (not a background tab or a locked phone), the chat is *settled* (live link up to date, not busy, nothing queued), and the page is not in the middle of jumping to a linked message. Once is enough. The chat does not need to be focused, scrolled by hand, or open for any length of time: an agent that happens to be open on a wide page while the owner works in another application is marked read the moment its run ends, provided the end of the conversation is in view.

Source: `src/outcome.ts` (`attentionOf`), `src/agent-rows.ts` (`writeSeen`), `src/sharing.ts` (`forMember`), `web/hooks.ts` (`useEndSeen`, `useSeen`), `web/settled.ts`, `web/chat.tsx`, `test/outcome.test.ts`, `test/agent-rows.test.ts`, `test/settled.test.ts`.

## The mark: what the list shows for a family

The list shows one row for an agent and all agents below it, and one *mark* for all of them: the first of these that holds for any member.

| Order | Mark | Holds when any member… | Sign | Screen-reader word |
| --- | --- | --- | --- | --- |
| 1 | needs you | needs you with a question or an approval | "?" in amber | "needs you" |
| 2 | failed | needs you with a failure | "!" in red | "failed" |
| 3 | working | is `running` | turning green ring (the pulsing dot is used on the "*N* agents" line and beside "Working…" in the chat) | "working" |
| 4 | unread | is unread | blue dot | "unread" |
| 5 | done | (none of the above, and) no member has a watch or schedule, and the family has landings and all are *over* | green tick | "done" |
| 6 | none | otherwise | empty space | — |

The row's other parts are **not** about the family; they are about the head agent only: the name, its boldness (bold when the head is unread), the time, the calendar and eye signs, and the status line. The landing label in the line is about the family. So a row can show "?" with a head that is calmly working ("npm test -- --run src/offline") because a child three levels down asked something; the reason is visible only by opening the "5 agents · 1 working · 1 for you" line under it.

Order within a group: families whose mark is needs-you or failed first, then unread, then working, then the rest; within each, the one whose *head agent* the owner wrote to most recently first (not the one that changed most recently). The same clock orders the project groups among themselves, "No project" included, which therefore has no fixed place. The open agent is *held* at the place it had when opened.

Note the two orders disagree: the mark puts working above unread, the sort puts unread above working.

*Resting* families (done, or quiet for 3 days with no mark or with a question) are folded at the end of the group behind "2 done · 1 quiet". **A family whose only state is an unanswered question is folded as "quiet" after 3 days without activity or a look**, while still being counted in "Needs you".

Source: `clients/pi-roam/agent-groups.ts` (`signOf`, `PLACES`, `isResting`, `groupsOf`), `web/agent-list.tsx` (`Row`, `MarkSign`, `Resting`), `clients/pi-roam/agent-landing.ts`.

## The same states, place by place

What each place calls or shows for each situation. "—" means the place shows nothing that tells this situation from an agent at rest with nothing to say.

| Situation | List row (page) | Filters and counts | Chat (page) | Back button on a phone | Web push / Slack alert | Slack `!ls`, `!status` | CLI `ls` | Agent's `agents_list` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Working | turning ring; step as the line; no time | "Working *n*"; "1 working" | "Working…"; open turn; Stop | — | — | `[running]`; `busy=true` | `[running]` | status `running` |
| Waits for an approval | "?"; "Waits for your approval"; time shown | "Needs you *n*"; "1 for you"; not "Working" | card with "Approve" / "Refuse"; | counted in "*n* with news" | push "Waits for your approval of *tool*"; or, if no device took the push, a Slack message with Approve / Refuse buttons | `[waiting_approval]`; `!approvals` | `[waiting_approval]`; `approvals` | `waiting_approval` |
| Asked a question (owed run) | "?"; the judge's "Asks whether…" line; bold if unread; "Yes" / "No" buttons if those are the replies | "Needs you"; "for you" | last answer; suggested replies above the box | "with news" | push (or Slack if no device took it) 15 s after judging, unless seen or already told | `[idle]` | `[idle]` | `idle` |
| Finished, not yet seen (owed) | blue dot; bold name; the judge's line | "Unread *n*" | last answer; "Next *name*" on a phone | "with news" | none (a thread-bound Slack agent posts its answer in the thread) | `[idle]` | `[idle]` | `idle` |
| Finished, seen | no mark; grey line | — | — | — | — | `[idle]` | `[idle]` | `idle` |
| Finished, all branches landed | green tick; "PR 38 released · …"; folded under "*n* done" | "Archive done" | "Archive" among the next steps | — | — | `[idle]` | `[idle]` | `idle` |
| Finished, waiting on the world (watch or schedule) | no mark; eye or calendar sign beside the time | — | chips under the conversation | — | — | `[idle]` | `[idle]` | `idle` |
| Failed (owed) | "!"; "Failed: *reason*" in red | "Needs you" (not a filter of its own) | "The run ended: *detail*" | "with news" | push, else Slack: "It stopped before it was done" | `[failed]` | `[failed]` | `failed` |
| Run stopped with Stop | no mark; no line | — | nothing | — | — | `[idle]` | `[idle]` | `idle` |
| Agent stopped as a whole | no mark | — | nothing | — | — | `[stopped]` | `[stopped]` | `stopped` |
| Child asked something (not owed) | nothing on its own row; its line may read "Asks whether…" in grey | — | the parent's conversation shows the child's report | — | never | `[idle]` | `[idle]` | `idle` |
| Quiet for 3 days | folded under "*n* quiet" | — | — | — | — | `[idle]` | `[idle]` | `idle` |
| Archived | under "Archived" (folded); no "?" or "!", but it can be swiped to unread and then shows the blue dot and bold name | not counted anywhere | conversation readable; menu offers "Restore"; the box still sends, which restores it | not counted | none | not listed | not listed unless `--all`, then `[idle archived]` | not listed |

Names that differ for the same thing:

| Thing | Names in use |
| --- | --- |
| Needs the owner | "Needs you" (filter), "needs you" (mark's label), "for you" (family line), "with news" (back button, together with unread), "waits for your approval", "Waiting for your approval", `needsYou`, `needsAnswer`, "waits for them" (code comments) |
| Refusing an approval | "Refuse" (page, Slack), `refuse` (CLI), "denied"/`allow: false` (code) |
| Running | "Working" (filter), "working" (mark, family line), "Working…" (chat), `running` (Slack, CLI), "busy" (Slack `!status`, code), "still running" (archive refusal) |
| At rest | `idle` (Slack, CLI), nothing (page), "resting" (code, for the narrower fold) |
| The agent's text line | "activity" (code), "status" (the judge's prompt), no name in the page |
| An agent | "agent" (page, Slack, CLI), "session" (Pi), "thread" (Slack, by binding), "fleet" (many of them) |
| Ending a run | "Stop" (button), "abort" (API, CLI `abort`), "Stop it and its agents" (menu; stops the agent as a whole), `!stop` (Slack; stops the agent as a whole) |

The list model lives in `clients/pi-roam/agent-groups.ts` but only the page imports it; what Pi shows is in [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

## Archived, and how an agent gets there and back

```mermaid
stateDiagram-v2
    [*] --> listed
    listed --> archived : owner archives (refused while any member of the family is busy)
    listed --> archived : it asked to be archived and its run ended with an answer the judge did not find a question in (or could not judge)
    listed --> archived : a parent or another agent archives it
    listed --> archived : 7 days quiet (whole family read, at rest, unpinned, no watch, schedule or unfinished landing)
    archived --> listed : "Restore" (the whole family below it)
    archived --> listed : a message is accepted (this agent only)
    archived --> listed : it becomes busy for any reason (this agent only)
```

- Archiving takes the whole family or nothing. The page hides "Archive" while it knows a member is busy; the Worker refuses with "still running: *names*" if the page was out of date.
- Archiving ends schedules and watches "for good" and closes portals. Restoring does not bring them back. Nothing in the page says so at the moment of archiving.
- "Restore" brings back the agent and everything below it. A message brings back only the agent written to, so a parent restored by a message reappears without its children, and a child restored by a message appears as a row of its own at the top level while its parent stays archived.
- The seven-day sweep runs when the owner's list is read by any client, not on a timer. An owner who does not open any interface for a month finds the sweep done at the moment the list loads.
- The seven-day sweep does not exempt a question that was read but not answered, or a failure that was seen: only unread, busy, pinned, watching, scheduled or unlanded families are kept.
- The page's two clocks differ: a family is folded as "quiet" after **3 days** and archived after **7 days**; both count from the later of "last did something" and "was last looked at", across the whole family.
- An agent that asked to be archived (`agent_archive` on itself) is archived if its run ends answered and the judge does not positively find a question. An "unsure" verdict archives it too, putting away an answer that the row would otherwise have marked "?" (seen in the offline Worker). A failure, a stop, a new message, or a child still at work cancels the request silently.

Source: `src/control.ts` (`archiveAgentTree`, `archive`, `restoreAgents`, `archiveQuiet`), `src/quiet.ts`, `src/agent.ts` (`#archiveIfAsked`, `#archiveOnceDone`, `deliver`), `src/agent-rows.ts` (`writeReport`), `src/index.ts` (the `GET /agents`, `archive` and `restore` routes), `test/quiet.test.ts`.

## How fresh each place is

| Place | Learns of a change by | Delay |
| --- | --- | --- |
| The list | reading all agents every 5 s while the page is visible; at once when the page is shown again or comes online; after each action of its own | up to 5 s; none while hidden |
| The current step in a row | the agent writes each tool call's step to its row as it starts | up to 5 s |
| The open chat | a live stream; drawn every 80 ms | none, while the link is up |
| The line, question and replies after a run | the judge | up to about 1 min after the run ends |
| Suggested replies in the chat | the list, and only if the list's said-through equals the chat's newest entry | up to 5 s after the judge |
| Slack / push for a question or failure | 15 s after the judge, then retries | 15 s to about 75 s after the run ends |
| Landings | the sandbox reports branches; GitHub webhooks | not determined here |

The list a tab last read is kept for that tab (it survives a reload, not a new tab), so a reopened page shows the previous states for the fraction of a second until the first read returns.

## Open questions and verification

Seen in the preview (`node scripts/preview-page.mjs`, 390×844): the marks, the lines, "Needs you 6 · Unread 4 · Working 1", the family line "5 agents · 1 working · 1 for you", "Yes"/"No" under a row, "Waits for your approval" with a time, "1 quiet", "2 done" with "Archive done", "Archived 1" folded, the back button "All agents, 6 with news". Everything else on this page is read from the code and tests named under each section; the documents in `list/` and `chat/` record their own hands-on passes.

Things that look wrong, each filed in [bug-triage.md](../bug-triage.md):

- An agent parked on an approval is "not working" in half the page's checks and "busy" in the other half.
- A question unanswered for 3 days is folded away as "quiet".
- A question disappears when anything wakes the agent, not only when it is answered.
- `idle` covers finished, asking, stopped and never-ran; Slack and the CLI can show nothing else.
- `stopped` is a real state with consequences (schedules and watches gone) that the page never shows.
- "Done" requires a landed branch, so non-coding agents are never done and are never offered "Archive done".
- The row's mark is about the family but its line, time and boldness are about the head.
- The mark ranks working above unread; the order ranks unread above working.
- A message restores one agent; "Restore" restores the family.
- A member who prompts a shared agent gets no unread state for its answer.
- An open chat on a visible page is marked read without anyone looking at it.
- After a run ends there is a gap (usually seconds, at most about a minute) in which the row is unread with no status line at all and no replies, and then changes again when the judge returns.

Verified against tmustier/cloud-agents commit `503c472`
