# Agent states

## Summary

A person can ask “Is it done?”, “Did I read it?” and “Does it need me?” about the same conversation and get three different answers. A machine can sleep or pause while an agent waits for an event. A run can be busy without a single new word on screen. A family can be working because of a child. A mark is a summary, not a complete state.

## Run state

| Worker state | What the person can encounter | What can change it |
| --- | --- | --- |
| Idle | No run. There may be an answer, an explicit question, a future event or no previous work. | An accepted message, retry where applicable or wake. |
| Running | “Working” and sometimes the current step. A provider delay shows “Held up” with a countdown and **Try now** (which cuts the wait short without dropping queued inputs). When the provider says when its limit resets, the agent waits once until then and shows the time of day instead; a message from a person or another model ends the wait as **Try now** does. Live compaction shows a compacting indicator. | Taking a steer, finishing, failure, Stop, Try now or waiting on a tool. |
| Waiting for approval | A proposed tool call is parked; the page treats this as busy. | A decision, expiration (24 h) or interruption of that tool. Another request can remain. |
| Failed | The reason and, where available, **Try again**. A read failure remains a failed run even if no longer in Needs you. | Retry or a later prompt. |
| Stopped | A deliberate stop of the agent as a whole. An earlier finished answer can remain, including a question that had already been asked. | New work can reactivate it. Ending a single run with the square can instead leave the agent idle. |

Archive is a separate date. So are Later, the last read, the availability of the machine and the current schedules. A scheduled agent is not necessarily generating text. A failed service call is not automatically a failed run: the agent might handle it. If the Worker restarts while an answer is streaming, the run automatically restarts the answer and leaves the partial text marked “Cut off before it was finished”.

## What the last run came to

The Worker separately knows what the current run was asked to do, the last completed entry, and an outcome interpreted after work ends. The judge can supply a short answer line, suggestions and whether an earlier inferred question still matters. The list can therefore change again after the stream comes to rest. A missing or invalid judgment can leave a provisional question; it is not equivalent to an explicit request from the agent. The fallback keeps identifiers intact. [How the agent and judge see the turn](../interfaces/agent-instructions.md).

## Unread and needs you

| Event | Unread | Needs you |
| --- | --- | --- |
| Pending approval | Not an ordinary unread answer | Approval, even if the person has seen the card. |
| At rest in the middle of its work, with only a note on how far it is | As it was before the note. Yes once nothing wakes it any more and it said nothing else | As it was before the note. |
| Running, no approval | No new settled answer from this run | An open explicit question (`ask_owner`) can still need the owner. |
| At rest, answer newer than the read cursor and owed to the owner | Yes | Only a question, a failure or another concrete reason. An uncertain interpretation can give a provisional flag. |
| Mark as unread | The read cursor is reset. | Can bring back the interpretation of that answer. It does not create a new approval or ask. |
| Read through the last entry | No for that answer | Reading clears an inferred need. A real open question (choice, `fill`, `connect`, `secret`) or approval still needs a decision. |
| Skip, answer or write instead | A reply starts work; Skip alone does not. | Skip and structured replies target specific questions. An ordinary owner message supersedes the set. Another writer or wake does not answer it. |
| Idle agent stopped by its parent | A finished result is not a new turn. | A surviving explicit question is still actionable. A stopped run’s old inferred need is not. |
| Archived | Last completed answer is treated as read. | No active question controls until restored. |
| Another member’s copy | No separate member read cursor. | Does not inherit the owner’s question buttons, marks or approvals. |

On the page the end marker has to come into view with the document visible and the conversation settled. It is not a gaze detector. The page optimistically clears unread via `listWrites.seen` while reporting it to the Worker. Reading a parent also covers the finished results below it that the owner did not address directly. A person who wrote to a child can still have a separate unread result. An old read cannot jump ahead over a later answer. A new manual unread mark is different. [From list to answer](../list/answers-from-the-list.md).

Source: `src/outcome.ts` (`attentionOf`, `unsureVerdict`, `quietOutcome`), `src/agent-rows.ts` (`writeSeen`, `writeSeenBelow`), `src/agent.ts` (`#runAsked`, `#settleRun`, `#judgeRun`), `web/settled.ts`, `web/list-writes.ts`, `web/hooks.ts` (`useEndSeen`, `useSeen`), `web/chat.tsx`.

## The mark: what the list shows for a family

A live family and its archived relatives are formed separately. Inside each tree an approval or question wins over failure, then active work or retry, then unread news, then a finite wait. A missed schedule can require the owner’s attention independently. An open branch is not itself a question. The responsible descendant can be named where a line about the head would be misleading.

**Where the row goes** in Threads (`web/sections.ts`) is a further choice:

1. **Just sent**: temporary top section for threads created or addressed by a "Choose for me" request, shown for up to 10 minutes with move/close controls.
2. **Pinned**: families pinned by the owner (unless deferred with Later).
3. **Needs you**: approvals, open questions, inferred questions, relevant failures or missed schedules.
4. **Ready**: unread news or a family returning from Later.
5. **Working**: actively running, retrying, or going on by itself in the middle of work (such as a GitHub watch or an unnamed check on its own work).
6. **Done**: no nearer claim; rows quiet for three days fold into a resting group.
7. **Shared with you**: work owned by another member.

Archived families live in Archive. A distant one-off, a deferred family (Later) and a quiet repeating job live in Scheduled. A family opened from Ready or Working can keep its section while it is being read, without inventing a lasting need; leaving settles placement. Optimistic list writes (`web/list-writes.ts`) apply pin, rename, move, share, read, restore and archive updates immediately on confirmation, while held Archive and Later presses hide rows immediately during their 5-second Undo window (`web/away.ts`). [Precise ordering and folds](../list/list.md).

## Focus

**Focus** (`/focus`, `web/focus.ts`) presents the actionable queue one card at a time instead of as a list: first pinned and Needs you items (approvals, structured questions, inferred "said" questions, failures, missed schedules), then pinned unread and Ready items (unread results and threads returning from Later). Settling the last card reveals a clear sky while active background threads drift past.

## The same states, place by place

| Surface | What it can tell you | What is not implied |
| --- | --- | --- |
| Focus | One card at a time for every approval, question, failure, missed schedule or unread result. | Does not list Working or Done threads except as drifting background names. |
| Threads (List) | Family, winning mark, waiting or attention text, related children. Approval decisions can be inline. | A question preview is not a Yes/No action. Rows are not individual run receipts. |
| Chat | Current agent’s stream, question cards (`ask_owner`), approvals, steps, results, compaction status, stop and withdrawal history. | A queued steer has not necessarily been read. |
| Scheduled | One row per job, including one-offs, deferred threads and Worker watches, with the latest receipt and controls inside. | It is not the history of every occurrence. |
| Slack | The thread’s own responses, commands and alerts. | A thread is not automatically subscribed to future page or scheduled turns. |
| CLI | The agent’s move, live status and approval operations. | Reading command output is not a page read receipt. |
| Pi | Session state, work, cloud placement and controls in its own UI. | Opening the session is not evidence its last answer was visible; Pi’s inbox is not the Worker’s fleet. |

## Archived, and how an agent gets there and back

An owner can archive at rest or explicitly stop first. An agent can request self-archive, subject to unfinished work and unanswered questions. The quiet sweep considers the whole family after two days, not all old rows. A separate retention clock applies to sandbox backups after archive. Restore reactivates descendants; writing restores its recipient. See [Archive](../chat/archiving.md).

## How fresh each place is

The chat stream, visible list refresh, presence of the end marker, judge and notification have separate clocks. A saved chat can be visible before the fresh stream. A copied external card can be obsolete; the Worker checks identity at decision time. These transitions are catalogued in [state machines](../state-machines.md).
