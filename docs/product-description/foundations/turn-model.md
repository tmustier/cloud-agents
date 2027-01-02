# How a message becomes work

## Summary

A **turn** is what a reader groups under one input. A **run** is work the agent is doing. A steer can begin a visible turn without waiting for a second run. One answer can settle several inputs. A tool can wait on a person, another agent or time without the run ending.

## What can start a run

| Source | What enters the conversation | Where an answer can go |
| --- | --- | --- |
| Page, CLI or Pi | A typed or spoken request, sometimes files, quotes, comments, map selections or an explicit `ask_owner` answer. | The agent’s own conversation. The sender can ask for a particular operation’s result. |
| Choose for me (`say`) | Spoken or written words without picking a thread; sorted into one or more parts routed to existing threads, new threads, or direct answers. | Each routed thread’s conversation, surfaced under **Just sent** for up to 10 minutes with move/close controls. |
| Voice call | Delegated task from a live spoken session (Codex Live), with the spoken transcript attached. | Delegated back to the live call and kept in the conversation. |
| Slack | A message tied to its channel and thread. | That input’s thread. Not every later turn of the same agent. |
| Shared writer | The writer’s message in the owner’s conversation, at the owner’s cost. | The conversation. The writer does not become the approver. |
| Agent request | A child’s starting task or a message to an existing agent. | To the requester of that operation, inline if waiting or as later news. |
| Child report | News that can wake the parent. | A parent’s new answer. No automatic subscription to the child’s future scheduled turns. |
| Schedule, GitHub, Worker or runner watch | A labelled event, possibly with script output or an error (a runner watch wakes once when the runner connects). | A later answer if there is news. A quiet result can keep the previous answer. |
| Retry (**Try now** / **Try again**) | **Try now** cuts a "Held up" retry wait short without dropping queued inputs; **Try again** continues after a failed run. | A result, a new retry or a failure. |

An approval is a decision about a call **inside** a run. A portal visitor can start a machine without starting a model run. An empty successful script can finish an occurrence without waking the agent.

## What a message does on arrival

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Sending: Send or Queue
    Sending --> Waiting: no connection (outbox retries in order)
    Waiting --> Draft: Edit takes it back
    Waiting --> Pending: delivered while busy
    Waiting --> Working: delivered at rest
    Sending --> Draft: refused, original not already observed
    Sending --> Pending: accepted while busy
    Sending --> Working: accepted at rest
    Pending --> Working: steer taken or next run starts
    Pending --> Withdrawn: human input not taken before Stop
    Working --> Parked: gated call
    Parked --> Working: decision or deadline
    Parked --> Interrupted: Stop
    Working --> Interrupted: Stop
    Working --> Resolved: answer, quiet or failure
    Resolved --> Assessed: judge or fallback
    Assessed --> Seen: owner reads through end
    Assessed --> Told: eligible alert delivered
```

The page orders sends to one agent within that page. A repeated submission id identifies a retry; words alone do not. If a send gets no answer from the network, the outbox (`web/outbox.ts`) marks it “Waiting for a connection”, persists it on the device, and retries in order (1 s up to 15 s) even across app restarts; **Edit** takes it back into the box. A successful network request is evidence of acceptance, not of reading or acting. The next opportunity to steer is not necessarily now. A follow-up explicitly waits for the run to finish. The ordinary box queues corrections behind an approval; the approval itself has a change field for refusing the proposed action with a reason (or, for editable emails, an inline editor to approve an edited version). [Sending](../chat/sending.md) and [approvals](../chat/approvals.md).

## Stop, Try now and cut-off recovery

- **Square Stop** sends Stop at once. Before aborting, the Worker records pending human inputs (`src/agent-stop.ts`). If earlier local sends arrive late, a catch-up request names their ids and has no effect once they are no longer pending. An interrupted model run can leave partial text and a `cloud.stopped` event naming who stopped it. Unconsumed human inputs appear as `cloud.withdrawn` entries with their files, and the stopper’s own return to the message box; retained system events wait for the next message. A stale decision cannot execute a stopped call.
- **Family Stop** (Stop in More) also ends watches, schedules, portals and machines from this agent down. A family member that had already finished keeps its result and explicit question even during assessment.
- **Try now** (`src/agent-retry-now.ts`) ends a "Held up" provider retry wait early by marking queued inbox items with `onAbort: "keep"` before aborting the waiting attempt, then immediately submitting a continuation so queued messages are preserved rather than withdrawn.
- **Worker restart mid-answer**: the run automatically starts the answer over; the partial text already written stays in the transcript marked “Cut off before it was finished”, folded with the turn.

[All the interruption cases](../cross-cutting/interrupts.md).

## Compaction

When prompt context reaches a model’s compaction threshold (500,000 tokens for million-token models, except Antigravity which compacts its own), or when triggered manually from More, the Worker compacts model context without removing earlier visible conversation entries. While compacting, the chat shows live compaction progress; if a manual compaction fails, a notice reports the error and the conversation stays intact.

## The end of a run

1. The last entries, any error and the agent’s live state settle. The Worker records which answer is owed and through which entry. The list can have the answer before the judge’s words are ready.
2. A plain `NO_REPLY` without a newly opened question preserves the prior outcome. So does an answer of one emoji; to a person’s message, which ends the prior outcome, the line becomes “Reacted with 👍”. Neither is unread or alerts, also not for the moment until the run is judged. When news wakes the agent (a schedule, GitHub, the watchdog, an agent it started) and it writes one line of status before `NO_REPLY`, that line is dropped and the run is as quiet (`src/rambling.ts`). An answer that the same run gave before the news came stays news. Anything else before it, such as a report, a question, or any answer to its owner or another agent, keeps its words and loses the `NO_REPLY`. A failed run has an explanation. For an ordinary answer a smaller model can supply a title, status and replies. An explicit question (`ask_owner`) has stronger identity than the interpretation of prose.
   A note on the way is as quiet: a short answer (up to 700 characters) that only says how far the work is, from an agent that goes on by itself (its command, a look within the hour, a commit's checks or an agent below it). The judge tells it from a report; what was unread before stays so, with its own answer on the Focus card, and the list shows the note as the thread's line. Once nothing would wake the agent any more and it said nothing else, the note becomes unread news, so a wait that ends in silence doesn't go unnoticed. Longer answers, questions, replies to what the owner last wrote, and anything that waits for a runner, a pull request, an issue or a far-off date are news at once (`Control.goesOn`, `src/turn-outcome.ts`).
3. At rest a result newer than the owner’s read cursor can become unread. A person’s message counts as owed. Non-agent wakes of a top-level agent can count too; the ordinary reply of a child to its parent is not the owner’s personal task. Reading clears an inferred need, not an explicit unanswered request.
4. A definite question or failure on an owed top-level run or a child the owner addressed directly can schedule an alert. A read, a reply to the originating Slack thread or a direct alert repeating the same question can prevent a duplicate. Uncertainty alone does not notify. Transient delivery failures are retried for these automatic alerts and for initial approval alerts.
5. A response due to an agent or Slack is routed by input, not by the last person to visit the conversation. A local page becoming hidden does not suspend this process.

## What the owner can do during a run

Compose, send a steer, queue a follow-up, stop the run, press **Try now** if held up, decide a real card, change setup where available, inspect steps, open Changes or the Desktop, or leave. A retry or a stop can race with the last model answer. The agent can finish before the owner decides whether to interrupt. Changes to its model do not modify an already dispatched request.

## Timings

| Interval | Meaning |
| --- | --- |
| 380 ms | Hold Send for the queue menu when offered. |
| 500 ms | Hold after pulling phone `+` left (`pull-to-talk`) before recording arms. |
| Five seconds | Local Undo for explicit answers, skips, approval refusal without a change, Archive, Later and ending a watch or schedule. Hiding the page can shorten it. |
| Ten seconds | The page’s local Undo for approving a gated call. Other clients need not hold their decisions. |
| Ten minutes | How long a "Choose for me" result stays in **Just sent** at the top of Threads. |
| Fifteen minutes | Lifetime of a single-use `fill` secret (`once:<field>`) typed into a page via `type_secret`. |
| About 15 seconds | Time a qualifying result gives the page to report reading before an automatic alert is due. A failed tell retries from a minute, increasing to an hour. |
| 24 hours | A parked approval’s lifetime, not a promise that the tool will execute. |

These are product settings, not measured latency guarantees. Source: `src/agent.ts`, `src/agent-stop.ts`, `src/agent-retry-now.ts`, `src/say.ts`, `src/outcome.ts`, `src/agent-rows.ts`, `src/timeline-view.ts`, `web/held.tsx`, `web/message-box.tsx`, `web/sending.ts`, `web/outbox.ts`, `web/just-sent.ts`. See [agent states](agent-states.md) and [instructions](../interfaces/agent-instructions.md).
