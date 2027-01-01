# Sending, steering, queueing and stopping

## Summary

**Send** means “give this to the agent at the next opportunity”. **Queue after this run** means “finish the present run first”. **Stop** (the square) ends this run. The family action in the menu ends the agent’s other work too. Neither Stop loses the draft. A message withdrawn from the queue remains in the conversation with its sender and files, and after the square one’s own comes back to the message box, in front of the draft.

## The simple case

The owner sends “Review the offer”. The box empties immediately. While the agent is reading, they write “Check the expiry date first”. Pressing Send steers the agent. To give it a separate task instead, they can hold Send and choose “Queue after this run”. An agent already working can finish a step before it sees the steer. Neither choice promises to interrupt a tool in progress.

Source: `web/chat.tsx`, `web/message-box.tsx`, `src/agent.ts` (`deliver`).

## The interaction, event by event

### One message, from the press to the agent

```mermaid
stateDiagram-v2
    Draft --> Sending: Send or Queue
    Sending --> Waiting: connection lost or slow (> 6 s)
    Waiting --> Draft: Edit (taken back)
    Waiting --> Working: retry succeeds while idle
    Sending --> Draft: request refused with no observed arrival
    Sending --> Working: idle when accepted
    Sending --> Steering: steer arrives during work
    Sending --> Queued: follow-up arrives during work
    Steering --> Working: agent takes the input
    Queued --> Working: next run
    Steering --> Withdrawn: Stop before taken
    Queued --> Withdrawn: Stop before taken
    Working --> Ended: finishes, fails or stops
    Withdrawn --> [*]: retained in chat only
```

### Starting

Press Send or use the [keyboard](composing.md#text-and-keys). A blank message, a file that failed to upload, active recording or a voice-recording/model mismatch blocks submission. In the archive the box first says “Send to restore”; sending reactivates just the recipient. In an existing chat the page clears the editor, follows the end and shows a right-hand bubble with “Sending…”, on a touch screen in the gap below it, so that the chat stays where it is as the message arrives. The list may show work before the server has accepted it. The owner can type again immediately. The [new-agent screen](../start/new-agent.md) clears in the same way and hands the task to the outbox.

The queue option is available while busy or another send is on its way. Hold the arrow for 380 ms, right-click it, or use Alt+Enter on desktop. The shortcut queues directly. The menu item says “Queue after this run”. A move of more than 10 px before the hold takes cancels the hold. The menu can be dismissed without sending. Normal Send always asks to steer, including a quick second press before the page has seen the run start.

### Ending at once

A rejected send puts the written parts back **before** any new draft, separated by a blank line. A notice reports the problem.

A written message that gets no answer (network loss or timeout) is not rejected: it keeps its place in the chat, says “Waiting for a connection” (after 6 s or on lost connection, or “Waiting until you sign in” if signed out) and retries automatically with exponential backoff (starting at 1 s, doubling up to 15 s) whenever the page is visible or comes back online, before messages written after it. **Edit** (`takeBack`) cancels the pending retry and returns its text and chips to the box. The pending message is stored on the device (scoped to the current sign-in), so closing the app does not lose it; it goes out while the app is open, not in the background. It is stored twice: in `localStorage`, which is written at once but on iOS can lose a value without an error, and in IndexedDB (`web/outbox-store.ts`), which confirms each write and also has the files that are still to be uploaded. Those are read into memory before they go up again, as WebKit takes a file away from the page with the record it came from. A file that gets no connection waits and is tried again in the same way, so that a message with a picture can be sent and closed away like any other. A Web Lock (`navigator.locks`) ensures only one tab retries a given message ID at a time, and late replays or cleanup are fenced to the exact send generation.

For actions not written in the box, such as a one-press reply, “You’re offline.” and “Can't reach the server.” still distinguish a browser reporting offline from a failed connection. A timeout is not proof that the server refused the message; each try carries the same ID, so it arrives once. If the page has seen that exact message arrive, it does not put it back. Retrying unchanged reuses its key; editing creates a different message.

### Becoming a run

The Worker checks access and files and passes the message to the agent. At rest either choice starts work. If busy, a steer goes into the current run’s inbox; a follow-up waits for the next run. Acceptance is not the same as the agent having read the message. A repeated key refers to the same submission. The Worker clears only the draft revision this editor submitted, even if another device has saved a different version in the meantime; automatic replies and speech sent outside the box do not clear it.

> Technical note: sends from this page to one agent run in order across visits to the chat. A draft save already in flight is given up, so that the message does not wait for it; the save after the message replaces whatever that one left. A message that is missing from `localStorage` counts as handled by another tab only if its copy in IndexedDB, once confirmed, is gone too. The page matches a local bubble to a queue item or transcript entry by message ID, not by equal text. After success the temporary copy expires after four seconds even if the chat has not caught up. Different tabs have independent send chains.

Source: `web/sending.ts`, `web/outbox.ts`, `web/outbox-store.ts`, `web/connection.ts`, `web/uploads.ts`, `web/unsent.ts`, `web/message-box.tsx`, `web/draft.ts`, `web/chat.tsx`, `src/index.ts`, `src/agent.ts`, `src/timeline-view.ts`.

### While the agent works

A steer says “Sending to the running agent”; a follow-up says “Queued”. While a call waits for approval, a steer by the agent’s owner puts that call aside, so the agent reads it at once. A follow-up and what others write say “Queued until you approve or decline” (“Queued until the owner decides” for a member); see [approvals](approvals.md). The queued bubble includes attachments and the other sender’s name. Once read, it is an ordinary message. A message can split the visible work into two [turns](transcript.md#folding) even when there was only one run.

For spoken inputs, see [voice.md](voice.md): dictation and WAV recording still require Send; live voice posts completed utterances as follow-ups (or steers while an approval waits); Codex Live delegates tasks as steers. Live voice’s spoken stop command uses the run-only path; “Hang up”, “End” and “Stop reading” are not family Stop.

Source: `web/chat.tsx`, `web/voice.tsx`, `web/voice-replies.ts`, `web/voice/speech-session.ts`.

### When it ends

The answer, steps and files remain in the conversation. A run can finish without text (or with `NO_REPLY`, or a single-emoji reaction). Failure can offer **Try again**; a scheduled retry offers **Try now**.

**Try now across abort and continuation.** When a run is waiting on a scheduled retry countdown, pressing **Try now** ends the wait early by aborting the waiting run and submitting a continuation (`src/agent-retry-now.ts`). Before aborting, the Worker marks queued inbox items with `onAbort = "keep"` and records the original input request IDs so the continuation inherits the queue and parent reply tracking without withdrawing queued human messages. Once the live run settles, any stale retry hint clears immediately.

A question can wait outside a run. A stopped run can leave part of an answer; “Run: Stopped” records the interruption. If another message is taken at once the chat may never visibly go idle.

Source: `web/chat.tsx`, `src/agent-retry-now.ts`, `clients/pi-roam/shared/chat-model.ts`, `web/chat-rows.tsx`.

## The Send and Stop button

Send and Stop are separate. While the agent works, the square sits before the voice controls and remains available with text in the box. It does not replace Send on a timer. In the touch layout an empty field hides Send; Stop also hides the phone button. On desktop an empty Send is disabled.

## Stop

### The Stop button (stopping the run)

The square asks the Worker to abort this run. It does not stop child agents, remove schedules or close the workspace. Work already performed is not undone. A stopped tool can say “stopped”; text already committed stays. For each withdrawn human submission the Worker appends a “Withdrawn · *sender*” bubble containing its text and files. This is a record, not an input for a later run. What the stopping person had sent themselves also returns to their message box, in front of the draft, with its files, so that sending it again is one press.

> Technical note: the agent uses the harness’s actual withdrawal receipt, not a browser’s snapshot, and recovers who stopped the run and every human withdrawal even if the object restarts after the abort commits (`src/agent-stop.ts`). Inputs deliberately marked to survive abort (such as during Try now) remain queued. A message already taken by the agent is not withdrawn. Passive records have no model content.

### Stop racing a send

Stop goes to the Worker immediately, even if this page still has a slow send outstanding. The page then checks the earlier sends by operation ID. You can write and send again meanwhile. The next send from this page waits for the stop and any check to finish, so it cannot join work about to be interrupted. A late catch-up stops only if one of those is still pending. A new, unrelated run is not a reason to stop again. Already delivered work can begin before Stop reaches it. Another device or a message still in transit after a timeout can start a new run. Stop is not cancellation of an HTTP request.

### Stop while an approval waits

A steer by the owner has already put the call aside. Otherwise Stop ends the run and withdraws the call. Unconsumed messages from the owner, another member or Slack are withdrawn and recorded with their author. Kept wakes are distinct. A stopped run can show who stopped it. [Approvals](approvals.md) describes what happens to the card and late decisions.

### "Stop it and its agents" (stopping the agent)

The menu says “Stop this agent”, “Stop it and its agent”, or gives the count below it. It applies down the tree, including background schedules and watches, portals and running machines. See [header and menu](header-and-menu.md) and [wakes](watches-schedules-portals.md). Stopping from another tab, a client or a parent uses the same Worker-side withdrawal handling when it aborts the run.

Source: `src/agent.ts` (`#abortRun`, `abort`, `stop`), `src/agent-stop.ts`, `src/index.ts`, `web/chat.tsx`, `web/message-box.tsx`, `web/page.css`.

## Sending to an archived agent

Sending restores that agent. This is not a request to restore the family, or to re-create old watches. See [archiving](archiving.md).

## Sending as another member

Read access gives no box. Prompt access allows writing to the shared agent. A member has their own draft. Attached files are stored with the agent’s owner. Stopping does not copy one participant’s words into another participant’s box.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Touch: arrow or modified Enter. Desktop: Enter. | Resizing changes layout, not delivery. |
| State | At rest either choice starts work. While busy the inbox distinguishes them. | The state at acceptance decides. |
| Whose agent | Owner or prompt member can write. | Worker checks current access. |
| Kind | Child, parent, runner and sandbox have the same composer. | A change of machine does not undo a delivered message. |
| Keys held | Shift+Enter inserts a line. Alt+Enter queues on desktop when offered. | Escape dismisses the menu, not a submitted message. |

## Cancel and interrupt

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No recall of an HTTP request. | Withdraws unread human submissions, and gives the reader’s own back to the box; family Stop also ends background work. |
| Another message | In this page it follows the first. | Steer by default or explicitly queue. |
| Leave the chat | A send goes on. Coming back can show it. | The Worker continues. |
| Agent finishes, asks or fails | Delivery can land at rest instead. | A follow-up may start. See [turn model](../foundations/turn-model.md). |
| Another approval or question | No change to the text. | Answering one card is distinct from sending text. |
| External wake | The owner’s message may meet a busy agent. | The transcript can split at a new message. |
| Reload | A message waiting in the outbox goes on being retried under its ID. Other pending parts, once compared with the entries and queue, return to the box. | Reads the latest conversation. |
| Hide or close | Hiding preserves tab state; pending outbox messages persist on the device for when the app reopens. | Run continues. |
| Network loss | A written message waits and retries automatically on reconnect. One taken back with Edit may have arrived all the same. | Reconnecting does not stop work. |
| Sign-in expires | Pending messages wait until sign-in, then resume. | Previously accepted work continues. |
| Other device or member | No ordering across devices. | All readers see the same queue and withdrawals. |
| Target changes | A rename or move keeps the agent ID; sending can restore it. | A parent can stop it. Machine replacement is not message withdrawal. |
| Window or touch changes | Moving before the hold takes can cancel the gesture. | No effect on accepted work. |

## Interactions with other systems

**Access and sharing.** Prompt rights are different from managing an agent’s family.

**What is kept, and where.** The tab remembers pending messages and draft parts; the device outbox (`web/outbox.ts`, `web/unsent.ts`) persists waiting sends across reloads, scoped to the current sign-in. The page holds delivery order. The Worker keeps accepted inputs and transcript records.

**Parents and children.** A parent’s run-only Stop leaves children running. Try now preserves parent reply tracking across the continuation.

**Archived agents.** Sending can restore one.

**Offline and reconnection.** Saving a draft on reconnect is not sending it; a waiting outbox message retries automatically when the page is visible and online.

**Other devices and members.** They see withdrawals, not each other’s local retry state.

**Notifications and unread.** The list can show work optimistically; only a current, settled end can count as seen from chat.

**Slack, the command line and Pi.** They have their own sending controls. The page’s hold gesture and pending draft belong to the page only.

**Phone and desktop.** See [composing](composing.md#text-and-keys) for touch and pointer shortcuts.

**Keyboard and assistive technology.** The square is labelled “Stop”. The queue menu names its effect and keyboard shortcut.

## Edge cases

The available transcript may be incomplete, especially offline. A single recovered send alone in the box can reuse its original key; a combined draft is new. The model might have done work even when a message is no longer waiting. “Withdrawn” does not mean “rolled back”.
