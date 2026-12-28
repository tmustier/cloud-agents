# Answers from the list

## Summary

When an agent has asked its owner a yes-or-no question, the owner can answer it from the list without opening the agent. Under the row of an agent that *needs you* with a question, and whose *suggested replies* include exactly "Yes" or "No", the list shows those as buttons with a send arrow. Pressing one sends that word to the agent as a message. Buttons appear on narrow and wide pages alike, inside filters, and for children inside an opened "*N* agents" fold. They never appear for an approval, a failure, another member's agent, an archived agent, or a working one.

## The simple case

"Rain alerts" has the "?" mark and the line "On rain-alerts, not merged · Asks whether to open a pull request". Under it are two pill buttons, "↑ Yes" and "↑ No".

The owner presses "Yes". Both buttons disappear at once. Within the next list refresh the row's mark becomes the turning ring, its time disappears, and its line becomes the agent's current step ("Reading README.md"); "Needs you" in the filters drops by one and "Working" rises by one.

When the agent finishes, the row goes through its usual end-of-run states ([agent-states](../foundations/agent-states.md#what-the-last-run-came-to)): if it asks again, "?" and new buttons; otherwise a blue dot. The owner never left the list. The word "Yes" is in the agent's conversation as an ordinary message from the owner.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> offered : the list reads a row with needs you = question and replies containing "Yes" or "No"
    offered --> [*] : the row stops asking (answered elsewhere, woke, archived)
    offered --> sending : press "Yes" or "No" (buttons hidden at once)
    sending --> answered : the Worker accepts the message (list is read again)
    sending --> offered : the request fails (buttons back, notice under the row)
    answered --> [*] : the agent is busy, needs-you is gone
    answered --> offered : a later run ends with a new yes-or-no question
```

### Starting

Buttons exist when three things are true of the row's own agent (not its family): it *needs you* with a question; its replies, filtered to exactly "Yes" and "No", are not empty; and this page has not already answered the run they belong to. Replies such as "Merge PR #12" or "Use Inter" are never shown in the list; they exist only above the message box in the chat ([next-steps](../chat/next-steps.md)). If the replies are "Yes", "No" and a third, only "Yes" and "No" show.

Nothing is captured when the buttons appear. At the press, the page notes which run the answer is about (its *said through* entry) and makes a key for the message.

### Ending at once

There is no local path: a press always sends. There is no confirmation and no undo.

### Becoming a run

At the press the buttons are hidden and a request goes out carrying the text, no files, "do not steer", and the key. From that instant the answer cannot be taken back from the list. The row itself does not change yet: it still shows "?" and the question's line until the Worker has accepted the message and the list has been read again, which the page does immediately after acceptance. In the preview this took well under a second; on a slow connection the row sits with its "?" and no buttons for as long as the request takes, with nothing to say an answer is on its way.

### While the agent works

The row is an ordinary working row. The owner can open it, stop it there, or write more. The list offers nothing further for it.

### When it ends

Nothing specific to this feature. The run was started by the owner, so it is *owed*: it will be unread, and may ask again. If it asks another yes-or-no question the buttons come back, because the page tracks "answered" per run.

If sending fails, the buttons come back and a red notice shows under them with the reason ("Can't reach the server."). Pressing the same button again resends with the same key, so a message that did arrive the first time is not delivered twice.

Source: `web/agent-list.tsx` (`Answers`), `web/next-steps.tsx` (`AT_ONCE`), `src/outcome.ts` (`JUDGE`, `parseVerdict`), `web/hooks.ts` (`useAction`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Same on narrow and wide. On a narrow page the buttons sit in the swipe area of the list but are not part of the row, so swiping on them does nothing and swiping the row leaves them in place. | No effect. |
| The agent's state | Shown only for needs you = question. Not for an approval (the card above the list has "Approve" / "Refuse"), a failure, a working, stopped or archived agent. | If the state changes before the press, the buttons go with the next list read. |
| Whose agent | Own only. A shared agent's row carries no replies. | No effect. |
| Kind of agent | Children show buttons too when their fold is open, but a child's question rarely *needs you* (its runs are not owed unless a person wrote to it). The head row does not show a child's buttons. | No effect. |
| Keys held | The buttons are ordinary buttons: Tab reaches them, Enter or Space presses. No shortcut. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (buttons showing, or request in flight) | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop; there is no cancel for a press. | The run can be stopped from the chat only. The answer stays in the conversation. |
| Sending another message meanwhile | A message sent from the chat (same or other device) starts a run; the buttons go at the next list read. If "Yes" is pressed in the gap, see edge cases. | No effect on this feature. |
| Going elsewhere in the page | Buttons showing: no effect. Request in flight: the list stays mounted on every screen, so the request completes and the list is read again. | No effect. |
| The agent finishes, asks or fails meanwhile | Not applicable before; the agent is at rest. | The row changes as for any run. |
| An approval or another agent's question arrives | No effect; each row has its own buttons. The list may reorder under the finger at a refresh (every 5 s), moving the buttons. | No effect. |
| The agent is woken by something else | The question is cleared when the run starts; the buttons go at the next list read. A press in the gap sends "Yes" to an agent that is no longer asking; see edge cases. | No effect. |
| Reload | Buttons showing: they show again from the tab's kept list, then from the Worker. Request in flight: it may or may not have arrived; the page has forgotten it pressed, so if it did not arrive the buttons simply show again, and if it did the row is working. | No effect. |
| The page is hidden or closed and shown again | The list is read at once on return; buttons reflect the present state. | No effect. |
| The network is lost | The press fails after the request's timeout; buttons return with "Can't reach the server."; pressing again reuses the key. While offline the list keeps showing its last state, so stale buttons can be pressed. | No effect. |
| The sign-in runs out | The press fails with the sign-in message; the page reloads itself to sign in. The answer is not kept anywhere. | No effect. |
| Second device or tab, or another member | The other device's buttons stay until its next list read (up to 5 s while visible; indefinitely while hidden). Two devices can each send "Yes"; the keys differ, so both arrive and the second is *queued* behind the run the first started. | No effect. |
| The target changes underneath | Archived: buttons go. Renamed or moved: no effect. Restored by "Restore" with a question still pending: buttons return. | No effect. |
| The window changes | No effect. | No effect. |

After a failure the owner is left in the list with the buttons and a notice. After success nothing marks the row as "answered by you" other than it working.

## Interactions with other systems

**Access and sharing.** Owner only. A member with prompt access must open the chat and type.

**What is kept, and where.** "Answered for this run" is kept in the page's memory only. The message itself is on the Worker once accepted.

**Parents and children.** A press on a child's button writes to the child directly; from then on that child's runs are owed to the owner and it can become unread and alert.

**Archived agents.** No buttons. Not reachable.

**Offline and reconnection.** No queueing of answers while offline; the press fails and must be repeated.

**Other devices and members.** See the table. There is no "answered on another device" state beyond the row changing at the next read.

**Notifications and unread.** Answering from the list does not mark the question's answer as seen: the Worker's seen-through is untouched. It does not matter while the agent works (unread is not shown for a busy agent), and the next run sets a new said-through. A Slack alert for the question that was already scheduled still goes out if the 15 seconds have not passed, unless the run has started by then.

**Slack, the command line and Pi.** Slack has no equivalent for questions (only approvals have buttons); the owner replies in the thread or on the page. The CLI has `send`. What Pi shows is in [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** Identical. On a wide page with the same agent open, "Yes" and "No" show twice: under the row and above the message box.

**Keyboard and assistive technology.** Each button's accessible name is just "Yes" or "No"; nothing ties it to the agent or the question for a screen-reader user moving by button.

## Edge cases

- **A stale "Yes".** The message is the bare word and does not say which question it answers. If the agent was woken (a watch, a schedule, another device's answer) after this page last read the list, the "Yes" arrives as a queued message and is read after the current run as an answer to whatever the agent says next.
- **The judge decides what is a yes-or-no question.** Its instruction is "For a yes/no question exactly ["Yes", "No"]". If it writes "Yes, merge" the list shows nothing and the chat offers it as an editable reply.
- **A question with a long answer above it.** The row's line is the judge's 12-word summary ("Asks whether to open a pull request"). The owner answers on the strength of that line alone; the agent's own wording, conditions and caveats are not visible in the list.
- **Unsure verdicts** have no replies, so no buttons.
- **Only one of the two.** If the replies are only "Yes", only "Yes" shows.
- **Resting fold.** A question older than 3 days is folded under "*N* quiet"; its buttons are inside the fold.
- **Double press.** The second press finds an action running and is ignored; buttons are already hidden.

## Open questions and verification

- Seen in the preview at 390×844: buttons under "Rain alerts"; pressing "Yes" hid both at once, the row became working with "Reading README.md", counts changed from "Needs you 6 / Working 1" to "5 / 2", and about five seconds later the invented agent asked again ("Asks whether to go on") and "Yes" returned.
- Not seen, read from code: the failure path, the reuse of the key, the two-device case, the stale "Yes".
- Looks wrong: an answer that does not say what it answers (stale "Yes"); answering on a 12-word summary with no way to see the question without leaving the list; no in-flight state on the row; the screen-reader name.
- Looks inconsistent: "Yes" and "No" are sendable from the list but every other suggested reply needs the chat, although the chat treats them the same way one press later.

Verified against tmustier/cloud-agents commit `503c472`
