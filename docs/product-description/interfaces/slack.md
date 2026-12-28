# Slack

## Summary

A **thread** addresses one agent. A **direct message from the bot** may instead be a question, an approval or an alert. Replies to an agent alert go to that agent in that thread. A new top-level message is a new task, even if it reads like an answer to an earlier one. [Notifications](../global/notifications.md) explains when a phone gets the alert instead.

## The simple case

Send the bot “A blue kite”. Its reply starts “Started agent” with eight characters of the id, the model and “I'll reply here when done.” The answer arrives in that message’s thread. To continue, reply **in the thread**. In a channel, mention the bot again on each turn. An ordinary channel reply is not delivered.

## The interaction, event by event

### Starting

The bot accepts direct messages and app mentions. It strips a leading mention in a channel and trims the text. A top-level event uses its own timestamp as the thread root. An existing thread uses the root message’s timestamp. Slack retries can cross the instant a thread is first bound: both paths use the same operation id for that event.

> Technical note: `src/slack.ts` verifies Slack’s signature over the original body within five minutes. `src/index.ts` (`handleSlackEvents`, `dispatchSlackMessage`) resolves the linked owner and checks thread ownership. A successful HTTP acknowledgement does not mean the agent has answered.

### Ending at once

Bots, edits, deletions and empty text do not start work. A file share, even with a caption, gets “I can’t read files here. Send the message and files on the page instead. Nothing was sent to an agent.” An unknown `!word` gets command help, not an agent. Commands respond in the thread where they were sent.

| Text | Result |
| --- | --- |
| `!ls` or `!fleet` | In a DM, up to 25 unarchived agents in family order. Each has a name, short id, cost when positive, then a line such as “Working”, “Needs you · waits for your approval”, “Waiting …” or “Failed”. Empty: “No cloud agents yet.” |
| `!approvals` | In a DM, up to ten pending cards, or “No pending approvals.” |
| Either list in a channel | “Send that command in a direct message to see your list privately.” No names or arguments are posted. |
| `!status` | Bound agent’s name, “(archived)” if applicable, and the same move line. No transcript. |
| `!stop` or `!stop --tree` | Stop the agent or its family, including schedules, watches, portals and sandbox. There is no run-only abort command. |
| Status or stop without an agent | “No agent is bound to this thread yet.” |

Source: `src/slack.ts` (`parseSlackEventPayload`, `parseSlackCommand`), `src/index.ts` (`dispatchSlackMessage`), `clients/pi-roam/whose-move.ts`.

### Becoming a run

An ordinary unbound thread gets a top-level agent on the default model. A reply to a tracked job alert gets instructions to send a new direct message outside that thread; it does not start a task. A reply to a Cloudflare cost alert goes to the investigator linked in it. A bound thread gets a message, not another start notice. During work a plain reply steers, as do `!steer text` and `steer: text`. `!queue text` or `queue: text` waits for the run to end. There is no reaction, queue position or typing indicator. `!status` is a snapshot.

### While the agent works

**Approvals.** A tool call may put a separate card in the owner’s DMs rather than the working thread. It shows a title, “from *name*”, the arguments, agent id, key prefix, “Approve” and “Don’t”. For a shared prompt, “Asked by” names the writers whose messages the agent had taken up. An owner-only request or scheduled run adds no such line. The writer names link to their messages when a page link is available. The primary owner gets “Open it” when a page domain is configured. Slack limits a section to 3,000 characters. A long request ends with “Cut short here. Read all of it on the page before you approve.” The button applies to the whole request, not just the excerpt. With no page link the CLI’s `approvals` can show the arguments.

After a decision in any interface, the bot replaces the buttons on each tracked copy, including replies to `!approvals`, with “Approved” or “Refused”. For a Slack decision it names the person who pressed. The request stays visible. A stopped or timed-out call shows “Withdrawn” or “Expired”. Edits can lag, and the bot cannot find copies posted before it began keeping message references. The buttons name the agent and task as well as the key. The Worker checks the call again on every press and reports a failed press beside the request.

**Questions.** A direct alert can have buttons for open questions. A suggested option is highlighted. Pressing sends that answer to the agent and reports “You answered: …” beside the alert, leaving the other buttons. A button cannot restore an archived conversation. If the question is still open after Restore, the same button works again. An ordinary written reply can restore the agent directly. A question with no options takes a written reply. The alert says “reply in this message's thread to answer it” and can link to the page. It is a separate thread even when the agent already has one.

Source: `src/control.ts` (`#notify`, `#alert`, `#messageOwner`), `src/slack-cards.ts`, `src/slack-card-store.ts`, `src/owner-message.ts` (`agentPage`, `tellOwner`), `src/slack.ts` (`buildApprovalBlocks`, `buildAlertBlocks`), `src/index.ts` (`handleSlackInteractions`, `answerFromSlack`).

### When it ends

One answer that settles several steers is posted **once per thread**. Two different answers still get separate posts even if their words match. A long reply splits at up to 3,800 characters per post. Angle brackets and ampersands are escaped, so a literal Slack mention is not sent as a mention. Thread text still uses Slack’s formatting, not the Markdown block used for an alert. An empty answer says “(finished with no text answer)”. A failed or interrupted operation says “Agent ended unanswered (*reason*).” That is per operation, not per thread.

A later schedule, watch, child report or page message does not by itself owe the original thread an answer. The owner may hear separately by push or direct alert. Leaving Slack open is not required.

> Technical note: `src/agent.ts` (`start`, `deliver`, `#reconcile`), `src/replies.ts` (`replyQueue`, `sharingAnswer`), `src/control.ts` (`postSlackReply`) and `src/owner-message.ts` (`transientSlackError`). Stop and background sync take turns sending replies. A delivery interrupted after Slack accepts a post but before it is recorded can still repeat it, particularly partway through a multi-post answer.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Slack's own apps; the Worker cannot tell phone from desktop and sends the same posts. The alert's "Open it" link opens the page, which then follows its own narrow or wide layout. | No effect. |
| The agent’s state | At rest a reply starts a run. While working, it steers by default. At an approval the agent may have to wait. | A message can bring back an archived agent. A stopped agent can work again, but its old schedules do not return. |
| Whose agent | Only the agent's owner can write in its thread or use its buttons. A member with read or prompt access to a shared agent has no way to reach it from Slack; their messages in its thread are dropped silently. Each member's alerts go to that member's own direct messages. The "Open it" link is offered to the primary owner only. | An owner whose Slack ID is unlinked or who is disabled mid-run: later messages are dropped; the pending thread answer is still posted. |
| Kind of agent | Started from Slack: always a top-level agent in a sandbox, no project, no repository, default model. Agents started elsewhere (page, CLI, Pi, by another agent, on a runner) have no thread until an alert about them creates one. A child's own questions and failures are never alerted; its approvals are. | `!stop --tree` covers children started during the run. |
| Keys held | Slack handles keys; `!queue text` and `!steer text` are ordinary text. | Editing after send does not change the operation. |

## Cancel and interrupt

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Editing or deleting a Slack message cannot unsend it. | `!stop` ends the run and future wakes and shuts down the sandbox. `!stop --tree` includes descendants. Unanswered operations can each post their reason. The stop command replies “Stopped *n* agent(s): …”. |
| Sending another message meanwhile | A new top-level DM starts another agent. | In the same thread: steer unless `!queue` or `queue:` precedes the text. |
| Going elsewhere | Not applicable: Slack keeps no state for the Worker. | Leaving the thread or Slack changes nothing; the answer is posted regardless. |
| The agent finishes, asks or fails meanwhile | A fast answer can race the start notice. | Look for the answer or “Agent ended unanswered (*reason*).” in this thread. A question can also have buttons in a separate alert. |
| An approval or another question arrives | The draft stays in Slack. | A separate notification can arrive. Use a DM with `!approvals` for pending calls. |
| The agent is woken by something else | No effect. | A schedule, watch, child report, page or CLI message: its run posts nothing in the thread. If it ends asking or failed and is owed, a new alert message arrives in the direct messages with its own thread. |
| Reload | The same Slack event uses the same message id even after the thread has been bound. | Rereading the thread does not ask the agent again. |
| Hidden or closed and shown again | No effect; posts wait in Slack. Whether a thread post notifies is Slack's choice; the code's own comment on alerts says "Slack need not notify about a reply in a thread", which is why alerts are new messages. | The same. |
| The network is lost, or Slack can’t be reached | A message that never reaches the Worker depends on Slack retrying. | Pending replies retry transient failures. Permanent refusals such as an unknown channel end the attempt; a missing token means no post. |
| The sign-in runs out | Slack has no sign-in of its own: the linked Slack ID is the identity. The page's sign-in running out does not affect Slack, and it makes Slack alerts *more* likely (a signed-out device takes only a hint, so Slack is told too). | The same. |
| Second device, tab or member | A bound thread belongs to one linked person. | An answer from elsewhere can make a card stale. A Slack message appears in the conversation as the owner’s. |
| The target changes underneath | A message can restore the addressed agent; old posts keep old names. | A stop can end the operation unanswered. Replacing the sandbox does not change the thread binding. |
| The window changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Access and sharing.** An admin links a Slack identity with `cloud-agents users add <owner> --slack U…`. `slack-config` sets the bot token and signing secret. A member’s outgoing messages can use the primary owner’s bot when that member has none. An unlinked or disabled user gets no answer. A bound thread does not grant access to someone else. Channel members can read what is posted there, including an agent’s answer.

**What is kept, and where.** The Worker remembers thread → owner and, for that owner, thread → agent. An agent keeps a reply record per incoming Slack operation; binding a thread is not the same as subscribing it to every turn. Slack holds the posted messages.

**Parents and children.** `!ls` shows the tree. Children have no thread. A child's result goes to its parent, not to Slack. `!stop --tree` is the only Slack action on children. A child's approval card names the child.

**Archived agents.** Not in `!ls`. Their threads still work: a message restores the one agent. There is no archive or restore command.

**Offline and reconnection.** See the "network" row. Slack itself queues posts for a phone that is offline.

**Other devices and members.** See the "second device" row. The page shows no sign that an agent has Slack threads or that a message came from Slack.

**Notifications and unread.** Slack alerts and web push are alternatives, not a pair: Slack is told only when no signed-in device took the push in full. A post in a thread counts as "told", so a run answered into a thread sends neither alert nor push. Nothing in Slack marks the agent read on the page, and reading on the page changes nothing in Slack. Owned by [global/notifications.md](../global/notifications.md).

**Slack, the command line and Pi.** `!ls` and `cloud-agents ls` share the plain-language move line. Slack abbreviates ids. A decision in the CLI, Pi or the page does not rewrite an existing Slack card.

**Phone and desktop.** No difference on the Worker's side.

**Keyboard and assistive technology.** Slack renders the buttons. Approval actions are “Approve” and “Don’t”; question options use their own labels. A DM’s fallback text includes the agent name and the request or alert.

## Edge cases

- A channel mention in an existing human thread can start an agent. Later mentions in that thread address the same agent.
- One agent can have several bound threads; nobody is given a list of them. Older job and cost alerts sent before the bot recorded their thread references can still start a new agent on reply.
- A stale button does not silently approve a newer call with identical arguments. Older key-only buttons can be ambiguous. Use `!approvals` for a fresh card.
- The lists do not announce items beyond the display limit. A short id is not enough for a CLI command that needs the full agent id.

## Open questions and verification

Sent the same signed DM event twice to the local Worker, the second time after the stand-in model answered. Both returned 200; the transcript still had one user input “A blue kite” and one answer. No real Slack messages were sent. `test/slack.test.ts` checks parsing, card length, links and actions; `test/replies.test.ts` covers joined operations and overlapping deliveries. Actual Slack rendering, notifications, retries after a partial post and updating old copies across devices were not exercised. [Verdicts](../verdicts/slack.md).

Verified against tmustier/cloud-agents commit `d0454d4`.
