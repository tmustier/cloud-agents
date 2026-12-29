# How a message becomes work

## Summary

A **turn** is what a reader groups under one input. A **run** is work the agent is doing. A steer can begin a visible turn without waiting for a second run. One answer can settle several inputs. A tool can wait on a person, another agent or time without the run ending.

## What can start a run

| Source | What enters the conversation | Where an answer can go |
| --- | --- | --- |
| Page, CLI or Pi | A typed or spoken request, sometimes files, quotes, comments, map selections or an explicit answer. | The agent’s own conversation. The sender can ask for a particular operation’s result. |
| Slack | A message tied to its channel and thread. | That input’s thread. Not every later turn of the same agent. |
| Shared writer | The writer’s message in the owner’s conversation, at the owner’s cost. | The conversation. The writer does not become the approver. |
| Agent request | A child’s starting task or a message to an existing agent. | To the requester of that operation, inline if waiting or as later news. |
| Child report | News that can wake the parent. | A parent’s new answer. No automatic subscription to the child’s future scheduled turns. |
| Schedule, GitHub or Worker | A labelled event, possibly with script output or an error. | A later answer if there is news. A quiet result can keep the previous answer. |
| Retry | Another attempt at unfinished work rather than another copy of the owner’s question. | A result, a new retry or a failure. |

An approval is a decision about a call **inside** a run. A portal visitor can start a machine without starting a model run. An empty successful script can finish an occurrence without waking the agent.

## What a message does on arrival

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Sending: Send or Queue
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

The page orders sends to one agent within that page. A repeated submission id identifies a retry; words alone do not. A successful network request is evidence of acceptance, not of reading or acting. The next opportunity to steer is not necessarily now. A follow-up explicitly waits for the run to finish. The ordinary box queues corrections behind an approval; the approval itself has a change field for refusing the proposed action with a reason. [Sending](../chat/sending.md) and [approvals](../chat/approvals.md).

## Stop

The square sends Stop at once. If earlier local sends arrive late, a catch-up request names their ids and has no effect when they are no longer pending. An interrupted model run can leave partial text and an event identifying who stopped it. Unconsumed human inputs appear as withdrawals with their files; retained system events can wait for the next message. A stale decision cannot execute a stopped call. The family operation also ends watches, schedules, portals and machines. A family member that had already finished keeps its result and explicit question even during assessment. [All the interruption cases](../cross-cutting/interrupts.md).

## The end of a run

1. The last entries, any error and the agent’s live state settle. The Worker records which answer is owed and through which entry. The list can have the answer before the judge’s words are ready.
2. A plain `NO_REPLY` without a newly opened question preserves the prior outcome. So does an answer of one emoji; to a person’s message, which ends the prior outcome, the line becomes “Reacted with 👍”. Neither is unread or alerts. A failed run has an explanation. For an ordinary answer a smaller model can supply a title, status and replies. An explicit question has stronger identity than the interpretation of prose.
3. At rest a result newer than the owner’s read cursor can become unread. A person’s message counts as owed. Non-agent wakes of a top-level agent can count too; the ordinary reply of a child to its parent is not the owner’s personal task. Reading clears an inferred need, not an explicit unanswered request.
4. A definite question or failure on an owed top-level run or a child the owner addressed directly can schedule an alert. A read, a reply to the originating Slack thread or a direct alert repeating the same question can prevent a duplicate. Uncertainty alone does not notify. Transient delivery failures are retried for these automatic alerts and for initial approval alerts.
5. A response due to an agent or Slack is routed by input, not by the last person to visit the conversation. A local page becoming hidden does not suspend this process.

## What the owner can do during a run

Compose, send a steer, queue a follow-up, stop the run, decide a real card, change setup where available, inspect steps, open Changes or the Desktop, or leave. A retry or a stop can race with the last model answer. The agent can finish before the owner decides whether to interrupt. Changes to its model do not modify an already dispatched request.

## Timings

| Interval | Meaning |
| --- | --- |
| 380 ms | Hold Send for the queue menu when offered. |
| Five seconds | Local Undo for explicit answers, skips, refusal without a change, archive, Later and ending a watch or schedule. Hiding the page can shorten it. |
| Ten seconds | The page’s local approval Undo. Other clients need not hold their decisions. |
| About 15 seconds | Time a qualifying result gives the page to report reading before an automatic alert is due. A failed tell retries from a minute, increasing to an hour. |
| 24 hours | A parked approval’s lifetime, not a promise that the tool will execute. |

These are product settings, not measured latency guarantees. Source: `src/agent.ts` (`#submit`, `#abortRun`, `#settleRun`, `#judgeRun`, `#tellOwner`, `#reconcile`), `src/outcome.ts`, `src/agent-rows.ts`, `web/held.tsx`, `web/message-box.tsx`, `web/sending.ts`. See [agent states](agent-states.md), [instructions](../interfaces/agent-instructions.md) and [verification](../verification/README.md).
