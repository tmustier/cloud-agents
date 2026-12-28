# The turn model

How a message becomes work, what can happen in the middle, and what is decided at the end. This is the unit every feature document's five phases are built on. States of the agent are in [agent-states.md](agent-states.md); the page's side of sending is in [chat/sending.md](../chat/sending.md).

## Summary

A *run* starts when an agent at rest accepts a message or is *woken*, and ends when it has nothing left to do. Runs last from seconds to hours and continue with nobody watching. While one is in progress, further messages either *steer* it or *queue* behind it. The owner can *stop* it. When it ends, the product decides once what it came to and whom to tell.

```mermaid
stateDiagram-v2
    [*] --> at_rest
    at_rest --> working : a message is accepted / a wake
    working --> working : a steer is taken at the next step
    working --> parked : a tool waits (an approval, a child with wait=true, a timer)
    parked --> working : the approval is decided, the child reports, the time passes
    working --> working : a queued message starts the next turn of the same run
    working --> ended_answered : nothing left to do
    working --> ended_failed : the model or host fails for good
    working --> ended_stopped : Stop
    parked --> ended_stopped : Stop
    ended_answered --> judged : the judge returns (seconds, at most about 1 min)
    judged --> told : owed, asks, not a child, not seen within 15 s
    ended_failed --> told : owed, not a child, not seen within 15 s
    ended_answered --> working : a message or wake arrives first (the verdict is dropped)
    judged --> working : a message or wake
    told --> working : a message or wake
    ended_failed --> working : a message or wake
    ended_stopped --> working : a message or wake
```

## What can start a run

| Cause | Shown in the conversation as | Owed to the owner | Who is told the answer |
| --- | --- | --- | --- |
| The owner writes (page, CLI, Pi, Slack thread, list buttons) | the owner's bubble | yes | the page; the Slack thread if it came from one |
| Another member prompts a shared agent | a bubble with their name | yes (to the agent's owner, not the member) | the owner's list; the member gets no signal |
| Another agent writes (`agent_send`, or `agent_start` for the first message) | a message with that agent's name, linked | no | the sending agent, as a tool result or a *report* |
| A child reports back | a report row with the child's name | yes (seen: the parent goes unread after each report) | — |
| A schedule comes due, or its script prints or fails | an event row from the schedule | yes | — |
| News from a watch (GitHub, Cloudflare) | an event row with the address and first line | yes | — |
| The watchdog (a small model that checks a long run for being stuck: after 15 min, then every 3 min, at most 2 nudges) | an event row; only ever arrives mid-run | does not start runs | — |
| An approval is decided | nothing new; the parked tool call completes or is refused | the run it belongs to | — |

Every one of these goes through the same door, so each also: clears the `stopped` flag, clears the previous run's outcome (line, question, replies) once accepted, restores the agent if archived, and, if a person wrote, updates "when the owner last wrote", which moves the row up its group.

## What a message does on arrival

| The agent is | The message is sent to steer | The message is sent to queue |
| --- | --- | --- |
| at rest | starts a run | starts a run |
| working | read by the agent at the next gap between model requests (two steers waited about 7 s behind one answer; a steer sent during an approval waits as long as the approval), inside the current turn; until then it shows under the conversation as "Sending to the running agent" | waits until the run would end, then starts the next turn; until then shows as "Queued" |

Which senders steer: the page's message box steers when the page believes the agent is working at the press (so a second message sent within the moment before the page learns the first started a run is *queued* instead; seen); suggested replies, "Ship", "Review" and the list's "Yes"/"No" always queue, but are only offered at rest; the CLI and `agent_send` choose (`--steer`, `steer=true`); Slack thread replies queue; schedules, watches and child reports queue.

A message carries a key from its sender. The same key delivered twice counts once, which is what makes the page's retries safe.

## Stop

Two different actions carry the name.

**Stopping the run** (the Stop button in the message box, `cloud-agents abort`): the model request or tool in progress is cut; what the agent had written so far in the turn is kept in the conversation (seen with the CLI's `log` after `abort`); tool calls in flight show as "stopped"; messages that were waiting (steers not yet taken, queued ones) are *withdrawn* from the conversation, except child reports, schedule and watch news, which are kept and will start a run. The page whose Stop button was pressed puts the withdrawn messages this person wrote back into its message box, as plain text without attachments, joined by blank lines. Stopped any other way (the menu, another tab, the CLI) they are returned to nobody, or to the wrong tab. See [chat/sending.md](../chat/sending.md). The agent is at rest as `idle` with no status line. Nothing is unread, nothing needs you, nobody is told. Schedules, watches, portals and the sandbox are untouched.

**Stopping the agent** ("Stop it and its agents" in the ⋯ menu, `cloud-agents stop [--tree]`, `!stop [--tree]`, `agent_stop`): as above, and also every schedule is removed, every portal closed, every watch ended, and the sandbox shut down (its files saved first; a warning comes back if that failed, which the page does not show). Run state becomes `stopped` until the next message. From the page this always includes every agent below.

> Technical note: a run stopped while kept messages (a child's report, news) were waiting starts again at once on those messages, so "Stop" can appear not to have worked.

## The end of a run

1. The agent notices it has nothing in progress and nothing pending.
2. **Answered:** the run's last entry is recorded; the *judge* is started (one at a time per agent; a newer run cancels an older verdict). **Failed:** the outcome is recorded at once with the reason. **Stopped:** the record of what was asked is dropped.
3. The row is reported to the list (status, line, cost, said-through, owed).
4. The sandbox's files are saved if they changed.
5. Replies owed to others are delivered: a parent gets the child's last answer (as the result of a waiting tool call, or as a new message that wakes it); a Slack thread gets it as a post. Failures here retry every 5 seconds.
6. If the agent asked to be archived and the run ended answered with nothing asked, it is archived.
7. If the owner is to be told ([agent-states](agent-states.md#what-the-last-run-came-to)), that is scheduled for 15 seconds later and skipped if the owner has seen the entry by then or the answer already reached Slack.

What the owner is left with, by ending:

| Ending | Row | Chat | Told |
| --- | --- | --- | --- |
| Answered, reports only | blue dot until seen; the judge's line | turn folded to "Worked for …"; last answer; next steps | no |
| Answered, asks | "?"; "Asks …"; replies | the same, with suggested replies | push, or Slack if no device took it, after 15 s unless seen |
| Answered with no text | blue dot; "Finished without an answer" | turn folded; nothing new to read | no |
| Judge unavailable | "?"; first line of the answer; no replies | last answer | no |
| Failed | "!"; "Failed: *reason*" | "The run ended: *detail*" | push, else Slack: "It stopped before it was done" |
| Stopped | no mark, no line | tool calls marked stopped; withdrawn messages back in the box | no |

## What the owner can do during a run

Everything. Nothing in the page is locked by a run except: archiving that family; "Compact the conversation" (replaced in the menu by "Stop it and its agents"); and the next steps (replies, Ship, Review), which are hidden. The owner can write (steers), change the model or thinking level (applies "from the next model request on"), open Changes (read live from the running sandbox), watch or use the Desktop, open portals, rename, pin, move, share, and leave.

## Timings

| What | Value |
| --- | --- |
| Judge request timeout | 60 s, 2 retries on transport failure |
| Delay before telling the owner | 15 s |
| Tell retries | 1 min doubling to 1 h |
| Approval wait | 24 h |
| Parent waiting on a child with `wait=true` | 24 h |
| Reply delivery retry | 5 s |
| Watchdog | first check after 15 min of a run, then every 3 min, at most 2 nudges, 10 min cooldown |
| Stream ping | every 15 s |

Source: `src/agent.ts` (`deliver`, `abort`, `stop`, `#reconcile`, `#settleRun`, `#tellOwner`, `#noteFromWatchdog`, constants at the top), `src/outcome.ts`, `src/watchdog.ts`, `src/index.ts` (`messages`, `abort`, `stop` routes), `web/chat.tsx` (`stop`, `post`), `web/next-steps.tsx`.

## Open questions and verification

- Read from code. What exactly "at its next step" means for a steer (between tool calls, or between model requests) is decided inside `pi-durable` and was not read.
- "Stop" restarting at once on a kept message is inferred from `keepOnAbort`; not seen.
- The page shows no difference between a steer the agent has taken and one still waiting beyond the note under the conversation disappearing.
- The warning from a failed save when stopping an agent is returned by the Worker and dropped by the page.
- Slack thread replies and schedules queue rather than steer: confirm in [interfaces/slack.md](../interfaces/slack.md).

Verified against tmustier/cloud-agents commit `503c472`
