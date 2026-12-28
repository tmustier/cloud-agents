# Slack

How agents, messages, runs, approvals and alerts appear in Slack. The unit is still a *turn*. Words in *italics* are defined in the [glossary](../glossary.md); the states are those of [foundations/agent-states.md](../foundations/agent-states.md).

**How this was checked.** Real Slack could not be used. Everything is read from the code, the tests and `specs/SlackBridge.tla`. In addition, the Worker's two Slack routes were driven on the offline Worker (`npm run dev:offline`) with hand-signed Slack events and button presses, and every message the Worker tried to post to Slack was captured by a temporary local stand-in for `slack.com` (an uncommitted edit of `offline/outside.ts`, reverted). Claims marked **seen (offline)** come from that run; the captured posts are in [pictures/slack/offline-slack-posts.txt](../pictures/slack/offline-slack-posts.txt). How Slack then *renders* a post (bold, links, whether a notification sounds) was never seen and is marked as inference where stated.

## Summary

Slack is two things that share one bot and little else:

1. **A thread is a conversation with one agent.** A direct message to the bot, or a mention of it in a channel, starts an agent and binds that Slack thread to it. Later messages in the thread are messages to the agent. The agent's answer to each of those messages is posted in the thread as plain text. Six words starting with "!" are commands instead of messages.
2. **A direct message from the bot is an alert.** An approval (with "Approve" and "Refuse" buttons), a question or failure of an agent that was not answered into a thread, or whatever an agent sends with `alert_owner`. Each alert is a new top-level direct message, and its thread is bound to the agent too, so replying *in the alert's thread* writes to the agent.

Slack shows nothing while an agent works, has no list beyond `!ls`, shows a run state only as a raw word, and cannot archive, rename, attach, choose a model or project, or see anything the agent made. It is the only interface in which one agent can have several conversations (threads) that each see only part of what was said.

## The simple case

The owner writes to the bot in a direct message: "Check why the nightly job failed". Within a second or two the bot replies in a thread under that message: "Started agent `3b0fb1f2` (anthropic/claude-opus-5-5). I'll reply here when done." Nothing more appears until the run ends, however long it takes. Then the agent's last answer is posted in the same thread. The owner replies in the thread; nothing acknowledges the reply; when that run ends its answer is posted in the thread.

Seen (offline) with a stand-in model that repeats the message: the posts were exactly `Started agent \`a7e07a3d\` (anthropic/claude-opus-5-5). I'll reply here when done.` and then `You said: Second task`, both with the thread's timestamp.

Source: `src/index.ts` (`handleSlackEvents`, `dispatchSlackMessage`), `src/agent.ts` (`#reconcile`, the `pending_replies` loop), `src/slack.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    state "message arrives" as arrive
    state "dropped silently" as drop
    state "command answered in the thread" as cmd
    state "thread unbound" as unbound
    state "agent started, thread bound; 'Started agent …' posted" as started
    state "delivered to the bound agent (no acknowledgement)" as delivered
    state "agent works; Slack shows nothing" as working
    state "approval card in the owner's direct messages" as approval
    state "answer posted in the thread" as answered
    state "'Agent ended unanswered (reason)…' posted" as unanswered

    [*] --> arrive
    arrive --> drop : bad signature, bot message, edit, deletion, file share, empty text, unlinked person, someone else's thread
    arrive --> cmd : !ls !fleet !approvals !status !stop !stop --tree
    arrive --> unbound : any other text, thread not bound
    arrive --> delivered : any other text, thread bound
    unbound --> started
    started --> working
    delivered --> working : at rest: starts a run; busy: queued, or steered with !steer / steer:
    working --> approval : a gated tool call (only if no signed-in device took the push)
    approval --> working : Approve / Refuse, here or elsewhere
    working --> answered : the message was answered
    working --> unanswered : failed, stopped, or Stop on the page
    answered --> [*]
    unanswered --> [*]
    cmd --> [*]
```

### Starting

Two ways in, and they differ:

- **A direct message to the bot.** Every top-level message starts a **new** agent. A reply in a thread goes to the agent of that thread. There is no "current agent" in the direct-message channel: a follow-up typed at the top level instead of in the thread is a new agent with that sentence as its *task*.
- **A mention in a channel** ("@Cloud Agents do X"). The mention is stripped from the front of the text. The thread the mention is in (or the message itself, if top-level) becomes the agent's thread. In a channel **every later message must mention the bot again**: the Slack app subscribes only to `app_mention` and `message.im`, so an unmentioned reply in a channel thread never reaches the Worker (read from `slack-app-manifest.yaml`; nothing tells the owner).

At that instant the Worker decides, in this order: is the request signed by Slack and less than 5 minutes old; is it a new message by a person (not a bot, not an edit or any other message with a Slack `subtype`); is the text non-empty; is the sender a member whose Slack ID an admin linked and who is not disabled; and, if the thread already belongs to an agent, is the sender that agent's owner. Any "no" ends it silently with HTTP 200 and nothing posted.

Then the text is read as a command or a message:

| Text (exact, after trimming) | Read as |
| --- | --- |
| `!ls` or `!fleet` | list the owner's agents |
| `!approvals` | post a card for each pending approval |
| `!status` | the thread's agent |
| `!stop` | stop the thread's agent as a whole |
| `!stop --tree` | stop it and every agent below it |
| `!steer <text>` or `steer: <text>` (any case, at least one space, some text) | a message that *steers* |
| anything else, including `!help`, `!STOP`, `!stop  --tree` with two spaces, `!steer` alone | an ordinary message |

A new agent started from Slack always has: the default model (`anthropic/claude-opus-5-5`), a sandbox, no project, no repository, default thinking, the workspace's default sharing, and the first 60 characters of the message as its name (newlines included) until the *judge* gives it a title.

Source: `src/slack.ts` (`parseSlackEventPayload`, `parseSlackCommand`, `stripBotMention`, `verifySlackSignature`), `src/index.ts` (`handleSlackEvents`, `dispatchSlackMessage`, `keepNew`), `src/directory.ts` (`resolveSlackUser`, `slackThreadOwner`), `slack-app-manifest.yaml`, `test/slack.test.ts`.

### Ending at once

Nothing becomes a run in these cases.

**Dropped without a word** (HTTP 200, no post): a message from a Slack user nobody linked; a linked member writing in a thread bound to someone else's agent; an edited message; a deleted message; **a message with a file or picture attached in a direct message** (Slack gives it the subtype `file_share`, and every subtype is ignored, so the text is lost with the file); a mention with nothing after it. Seen (offline): an event with `subtype: "file_share"` and one with `subtype: "message_changed"` produced no agent and no post.

**Commands.** Each answers in the thread of the command message itself. Exact output, seen (offline):

- `!ls` / `!fleet`: one line per agent that is not archived, at most 25, no "and more":
  `• \`9c650171\` [waiting_approval $0.0005] *name*`. The parts are: eight characters of the id; the *run state* as a raw word; ` sandbox` if its sandbox is running; the cost to four decimals if above zero; the name in bold. Children are indented two spaces per level under their parent; top-level agents are newest first, children oldest first. With no agents: "No cloud agents yet." It works anywhere, including in a channel, where it prints the owner's whole list to the channel.
- `!status`: `Agent \`<full id>\` (*name*): busy=true, sandbox=false, cost=$0.0005`. In a thread with no agent: "No agent is bound to this thread yet."
- `!approvals`: one card per pending approval **of the owner, across all agents** (not the thread's), at most 10, each exactly like the alert card below, posted in the thread where the command was typed. With none: "No pending approvals."
- `!stop`: `Stopped 1 agent(s): \`87e88113\``. `!stop --tree`: `Stopped 2 agent(s): \`e1aa86be\`, \`78f39316\`` (children listed before the agent itself). Unbound thread: "No agent is bound to this thread yet." See "Cancel and interrupt" for what it does.

Commands never reach the agent and are not in its conversation.

**A press on a stale card.** Pressing "Approve" or "Refuse" on a card whose approval was already decided and delivered, expired, or duplicated replaces the card's text with "Could not apply decision: No pending approval 35b378b6…" (the full 64-character key), or "…The same call was asked for more than once. Decide on the page, or send !approvals in Slack for new buttons". Seen (offline).

Source: `src/index.ts` (`dispatchSlackMessage`, `handleSlackInteractions`), `src/protocol.ts` (`formatFleetTree`, `collectDescendants`), `src/approvals.ts` (`approvalToDecide`, `onlyCall`).

### Becoming a run

For a message in an unbound thread: the agent is created (once per channel and thread), the thread is bound to it, its first message is delivered, and "Started agent `<8 chars>` (<model>). I'll reply here when done." is posted. From here the task cannot be taken back or edited; `!stop` is the only undo.

For a message in a bound thread: it is delivered to the agent as the owner's message. **Nothing is posted**: no "queued", no "steering", no reaction (the app has no reaction scope). If the agent is at rest, a run starts. If it is *busy*, the message is *queued* behind the run, or with `!steer` / `steer:` it is *steered* into it. A message to an archived agent restores that one agent (seen offline). A message to a `stopped` agent starts it again (seen offline).

The agent gets the bare text. It is not told the message came from Slack, nor that its answer will be read in Slack.

> Technical note: a thread reply is delivered under the id `slack:<message timestamp>`, so Slack re-sending the same reply is ignored. The first message is delivered under `task:<agent id>` instead. If Slack re-sends the *first* message after the thread was bound (it retries when the Worker has not answered within 3 seconds), the retry is treated as a thread reply with a different id and the task is delivered a second time. Seen (offline): one starting event sent twice gave "You said: Second task" twice in the thread and two runs. `specs/SlackBridge.tla` asserts `AtMostOneMessagePerEvent`, but it models delivery as one counter and does not have this path.

Source: `src/index.ts` (`dispatchSlackMessage`), `src/agent.ts` (`start`, `deliver`, `#recordPendingReply`), `src/control.ts` (`bindSlackThread`, `spawnAgent`), `specs/SlackBridge.tla`.

### While the agent works

Slack shows **nothing**: no step, no "working", no typing, no reaction, no partial answer. The only way to learn anything is to type `!status` (which says `busy=true`) or `!ls` (which says `[running]` or `[waiting_approval]`). Neither says what it is doing; the page's status line (the current step) is not in either.

What the owner can do meanwhile, in the thread: write (queued), `!steer` (steered), `!status`, `!stop`, `!stop --tree`. Anywhere: `!ls`, `!approvals`.

**Approvals.** When the agent calls a gated tool the owner is sent a card as a **new direct message**, never in the thread, including for an agent started in a channel (seen offline). It is sent only if no signed-in device of the owner's took a web push for it; otherwise Slack stays quiet and `!approvals` is the only way to get the card. The card:

- a bold line `Cloud agent "<name>" wants to run \`<tool>\`` and the arguments as indented JSON in a code block;
- a grey line: `Agent \`<full id>\` · Key \`<8 chars>\``;
- two buttons: "Approve" (green) and "Refuse" (red).

The name and tool are each cut at 200 characters and the whole text at 3,000, **with no sign that the arguments were cut** and no link to the page. The notification text is "<name> wants to run <tool>".

Pressing a button decides the approval for the agent at once and replaces the card: the same bold line with "—" instead of "wants to run", the arguments, and "*Approved* by @person" or "*Refused* by @person". The buttons are gone. A refusal from Slack reaches the agent as "Your owner refused this, so it was not run. Their reason: Refused from Slack"; Slack has no way to give a reason. Seen (offline), both the card and its replacement.

Any other copy of the same card (one in the direct messages and one from `!approvals`, or two `!approvals`) keeps its live buttons; so does a card decided on the page or the command line, and one that expired after 24 hours. Pressing those gives "Could not apply decision: …" as above.

Replying in the thread of an approval card writes to the agent (the card's thread is bound to it); while it waits for the approval that message is queued.

Source: `src/control.ts` (`requestApproval`, `#notify`, `#messageOwner`, `#messageInSlack`), `src/owner-message.ts` (`tellOwner`), `src/slack.ts` (`buildApprovalBlocks`, `buildApprovalResolvedBlocks`, `approvalText`), `src/index.ts` (`handleSlackInteractions`), `test/slack.test.ts`, `test/owner-message.test.ts`.

### When it ends

**In the thread.** For each message that was sent from Slack, once it is settled, one post in its thread:

- the text of the answer that settled it, as plain text, split into several posts of at most 3,800 characters (at a line break when one exists in the second half of the piece). Seen (offline): a 6,100-character answer arrived as two posts;
- "(finished with no text answer)" if the run ended with no answer text;
- "Agent ended unanswered (<reason>). Run `!status` for details." if the message got no answer. Reasons seen (offline): `aborted` (after `!stop`, and after Stop on the page), `model_error`, `no_model`. `!status` does not give details: it prints only busy, sandbox and cost.

Three things follow from "one post per Slack message" and were seen (offline):

- **The same answer is posted more than once** when one answer settles several Slack messages. A task plus a `!steer` during the run gave the final answer twice. A task plus one queued reply, then `!stop`, gave "Agent ended unanswered (aborted)…" four times (two messages, each posted twice), followed by "Stopped 1 agent(s)".
- **Runs not caused by a Slack message post nothing in the thread.** A message from the page or the command line, a schedule, a watch, or a child's report wakes the agent and its answer never reaches the thread, so "I'll reply here when done" holds for the first answer only. Seen (offline): an agent that started a child answered in the thread about starting it; its later run on the child's report posted nothing.
- **The answer is the agent's Markdown, sent as Slack's own markup.** Headings, `**bold**`, tables and `[text](url)` links are not converted, and `<`, `>` and `&` are not escaped in thread answers (they are in alerts and command output). Inference: Slack shows the Markdown signs literally and may read `<…>` in an answer as a link or mention.

Files, pictures, before-and-after pairs, started agents, branches and landings that the run made are not posted or mentioned.

**As an alert (direct message).** For a run that was *owed*, ended asking or failed, and whose answer did not already go into a Slack thread and was not preceded by `alert_owner` in the same run: 15 seconds after judging, unless the owner has seen the entry on a page by then, and only if no signed-in device took the web push. Seen (offline), 15.5 s after a page-started agent failed:

- text: the answer rendered as Markdown (Slack's `markdown` block). For a question it is the judge's line in bold above the answer, unless the answer already contains that line; an answer longer than 2,500 characters is cut to "… " plus its last 2,500. For a failure: "**It stopped before it was done**", a blank line, and the reason ("Model openai/gpt-none is not available");
- a grey line: "<agent name> · reply in this message's thread to answer it", and "Open it" linking to `https://<domain>/a/<id>` only when the owner is the primary owner and a domain is configured (not seen: the offline member had no link);
- notification text: "<name>: <text>".

Retries after a passing Slack error start at one minute and double to an hour. If Slack is not set up for this person, or Slack refuses for good, the tell counts as done and nothing more is tried.

`alert_owner` (the agent's own tool) sends the same shape of message immediately with the agent's text (at most 3,000 characters, else the tool refuses: "Give message, at most 3000 characters."). The agent is answered "Sent." or "<why>, so this did not reach your owner. Say so in your answer." Seen (offline). The tool's description says "through Slack", but with a signed-in push device the alert goes by push only and there is then no thread to reply in.

**Replying to an alert.** A reply *in the alert's thread* is a message to the agent, and that message's answer is posted in the alert's thread (seen offline). A reply typed at the top level of the direct-message channel starts a new, unrelated agent.

**Elsewhere.** The list and the chat on the page change as for any run ([turn-model](../foundations/turn-model.md)). A run answered into a Slack thread is still *unread* and can still *need you* on the page; it only skips the alert and the push.

Source: `src/agent.ts` (`#reconcile`, `#tellOwner`, `#toldElsewhere`, `#noteTold`, the `alert_owner` tool, `MAX_ALERT`), `src/outcome.ts` (`outcomeAlert`, `MAX_TOLD`, `tellAt`, `afterTelling`), `src/control.ts` (`postSlackReply`, `alertUnlessSeen`, `#alert`), `src/slack.ts` (`chunkSlackText`, `buildAlertBlocks`), `src/owner-message.ts` (`agentPage`, `deliverToOwner`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Slack's own apps; the Worker cannot tell phone from desktop and sends the same posts. The alert's "Open it" link opens the page, which then follows its own narrow or wide layout. | No effect. |
| The agent's state | Working: a thread message queues (or steers with `!steer`). At rest: it starts a run. Needs you (approval): the message queues behind the approval; (question, failure): the message is the answer and clears the question, as on the page. Stopped: a message starts it again; nothing in the thread had said it was stopped except the `!stop` reply. Archived: a message restores that one agent; `!status` and `!stop` work on it and do not say it is archived; `!ls` omits it. | The state changing during the run posts nothing until the end. |
| Whose agent | Only the agent's owner can write in its thread or use its buttons. A member with read or prompt access to a shared agent has no way to reach it from Slack; their messages in its thread are dropped silently. Each member's alerts go to that member's own direct messages. The "Open it" link is offered to the primary owner only. | An owner whose Slack ID is unlinked or who is disabled mid-run: later messages are dropped; the pending thread answer is still posted. |
| Kind of agent | Started from Slack: always a top-level agent in a sandbox, no project, no repository, default model. Agents started elsewhere (page, CLI, Pi, by another agent, on a runner) have no thread until an alert about them creates one. A child's own questions and failures are never alerted; its approvals are. | `!stop --tree` covers children started during the run. |
| Keys held | Not applicable: Slack's own keys send the message. `!steer` is the only modifier, and it is text. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | A sent Slack message cannot be unsent: editing or deleting it does nothing (both are ignored). | `!stop` in the thread stops the agent **as a whole** (run aborted, schedules, watches and portals removed, sandbox shut down), the same as "Stop it and its agents" without the children; `!stop --tree` includes every agent below it, archived ones too. There is no Slack equivalent of the page's Stop button (end the run only). Each unanswered Slack message gets "Agent ended unanswered (aborted). Run `!status` for details." (seen: twice each), then "Stopped 1 agent(s): …". Messages that were queued are withdrawn and are not given back anywhere in Slack. A pending approval is **not** withdrawn: its card keeps its buttons, the agent shows `[stopped]` at first and then `[waiting_approval]` in `!ls` again after its next message, while at rest, and pressing "Approve" then shows "*Approved* by @you" although nothing runs (seen offline). Any sandbox warning the stop produced is dropped. Stop on the page during a Slack-started run: the thread gets "Agent ended unanswered (aborted)…" once (seen). |
| Sending another message meanwhile | A second top-level direct message is a second agent. A second message in the same thread that arrives before the binding is written finds the agent already made for that thread, makes no second one, and its own text is dropped (read only; inference from `keepNew` and `start`). See also the retry note above. | Queued, silently. With `!steer` / `steer:` it is steered. Each gets its own post at the end, so answers repeat. |
| Going elsewhere | Not applicable: Slack keeps no state for the Worker. | Leaving the thread or Slack changes nothing; the answer is posted regardless. |
| The agent finishes, asks or fails meanwhile | Not applicable. | The thread gets the answer or the "ended unanswered" line. No alert, no push for a run answered into a thread. A question is not marked as a question in Slack: it is just the answer. |
| An approval or another agent's question arrives | A new direct message from the bot, unrelated to any thread; it does not interrupt typing. | The approval of this very agent arrives as a separate direct message (or only as a push), not in the thread. Nothing in the thread says the agent is waiting. |
| The agent is woken by something else | No effect. | A schedule, watch, child report, page or CLI message: its run posts nothing in the thread. If it ends asking or failed and is owed, a new alert message arrives in the direct messages with its own thread. |
| Reload | Not applicable. Slack re-sending the event (its form of retry): a thread reply is ignored the second time; a starting message can be delivered twice (seen). | No effect. |
| Hidden or closed and shown again | No effect; posts wait in Slack. Whether a thread post notifies is Slack's choice; the code's own comment on alerts says "Slack need not notify about a reply in a thread", which is why alerts are new messages. | The same. |
| The network is lost, or Slack can't be reached | An event that never reaches the Worker is lost unless Slack retries. A signature older than 5 minutes is refused. | A thread answer that Slack refuses is retried every 5 seconds with no limit and no report, and while it is retried the agent's own request to be archived is held back. A multi-part answer that failed part-way is posted again from the first part. Command replies and "Started agent" are tried once and failures swallowed. An alert retries from 1 minute to 1 hour for passing errors only. |
| The sign-in runs out | Slack has no sign-in of its own: the linked Slack ID is the identity. The page's sign-in running out does not affect Slack, and it makes Slack alerts *more* likely (a signed-out device takes only a hint, so Slack is told too). | The same. |
| Second device, tab or member | The same agent open on the page: the Slack message appears there as the owner's ordinary bubble with no sign of Slack; if the page is showing the end of the conversation, the run is marked seen at once. | The page can steer, stop or answer the same run. Messages typed on the page are invisible in the thread, and their answers are not posted there, so the thread shows a partial conversation. |
| The target changes underneath | Archived: a thread message restores that one agent (not its family). Renamed: later commands show the new name; old posts keep the old. Moved to a project: no effect. | Archived while working is refused by the Worker. Stopped by its parent or anyone: "Agent ended unanswered (aborted)…". Sandbox replaced: no effect on Slack. The thread's root message deleted in Slack: the binding stays; what Slack does with a post to that thread was not determined. |
| The window changes | Not applicable. | Not applicable. |

## Interactions with other systems

**Access and sharing.** A person can use the bot only if an admin linked their Slack user ID to their account (`cloud-agents users add <owner> --slack U…`; the page has no control for it and Settings never mentions Slack apart from a hint that a key can be named "slack-bot") and the account is not disabled. One bot token and signing secret serve everyone (`cloud-agents slack-config`); a member without their own token uses the primary owner's. A thread belongs to the owner of its agent; nobody else's messages or button presses count. Unlinked people get no reply at all. Buttons posted in a channel by `!approvals` are visible, with the tool's arguments, to everyone in the channel; only the owner's press works, others are ignored silently.

**What is kept, and where.** On the Worker: thread → agent (per owner) and thread → owner (workspace-wide), written once and never changed or removed; per agent, one "reply owed" row per Slack message until its answer is posted; the last 50 inputs whose answers reached Slack; per agent, the newest entry the owner was told about. In Slack: every post, for good; the Worker never edits or deletes a post except to replace an approval card after a press. Nothing on a device.

**Parents and children.** `!ls` shows the tree. Children have no thread. A child's result goes to its parent, not to Slack. `!stop --tree` is the only Slack action on children. A child's approval card names the child.

**Archived agents.** Not in `!ls`. Their threads still work: a message restores the one agent. There is no archive or restore command.

**Offline and reconnection.** See the "network" row. Slack itself queues posts for a phone that is offline.

**Other devices and members.** See the "second device" row. The page shows no sign that an agent has Slack threads or that a message came from Slack.

**Notifications and unread.** Slack alerts and web push are alternatives, not a pair: Slack is told only when no signed-in device took the push in full. A post in a thread counts as "told", so a run answered into a thread sends neither alert nor push. Nothing in Slack marks the agent read on the page, and reading on the page changes nothing in Slack. Owned by [global/notifications.md](../global/notifications.md).

**Slack, the command line and Pi.** `!ls` and `cloud-agents ls` print the same raw run state. An approval decided on the command line or in Pi leaves the Slack card untouched. Two more Slack messages come from outside any agent's thread: job-watch alerts and the daily "Cloudflare costs" message with a link to the investigating agent. Neither is bound to an agent, so replying in their threads starts a new agent whose task is the reply.

**Phone and desktop.** No difference on the Worker's side.

**Keyboard and assistive technology.** Slack's own. The card's buttons carry the labels "Approve" and "Refuse"; the alert's fallback text is "<name>: <text>" and the approval's is "<name> wants to run <tool>".

## The states, and the words

What Slack shows for each situation of [agent-states](../foundations/agent-states.md#the-same-states-place-by-place). "—" means nothing tells it from an agent at rest.

| Situation | In its thread (if it has one) | `!ls` | `!status` | Direct message from the bot |
| --- | --- | --- | --- | --- |
| Working | nothing | `[running]`, `[running sandbox]` | `busy=true` | — |
| Waits for an approval | nothing | `[waiting_approval]` | `busy=true` | the card with "Approve" / "Refuse", unless a push took it |
| Asked a question (owed) | the answer, unmarked, if the run answered a Slack message | `[idle]` | `busy=false` | an alert after 15 s if the answer did not go to a thread, unless seen or pushed |
| Finished, not yet seen | the answer, if the run answered a Slack message | `[idle]` | `busy=false` | — |
| Finished, seen | — | `[idle]` | `busy=false` | — |
| Finished, all branches landed | — | `[idle]` | `busy=false` | — |
| Finished, waiting on a watch or schedule | — | `[idle]` | `busy=false` | — |
| Failed (owed) | "Agent ended unanswered (<reason>). Run `!status` for details." | `[failed]` | `busy=false` | "**It stopped before it was done**" + reason, if not already in a thread |
| Run stopped with Stop (page) | "Agent ended unanswered (aborted)…" | `[idle]` | `busy=false` | — |
| Agent stopped as a whole | the same, then "Stopped *n* agent(s): …" if by `!stop` | `[stopped]` | `busy=false` | — |
| Stopped with an approval still pending | — | `[waiting_approval]` once it reports again | `busy=false` | the old card, buttons live |
| Child asked something | — (no thread) | `[idle]`, indented | — | never |
| Quiet for 3 days | — | `[idle]` | `busy=false` | — |
| Archived | — | not listed | as if not archived | — |

Slack's words against the page's:

| Slack says | The page says |
| --- | --- |
| "agent", "cloud agent", "Cloud agent "name"" | agent |
| "thread", "bound to this thread" | no equivalent (a conversation is the agent) |
| `[running]`, `busy=true` | "Working" |
| `[waiting_approval]`, "Pending approval", "wants to run" | "Waits for your approval" |
| `[idle]`, `busy=false` | nothing (at rest), or "?", blue dot, tick |
| `[failed]`, "Agent ended unanswered (reason)", "It stopped before it was done" | "!", "Failed: reason", "The run ended: detail" |
| `[stopped]`, "Stopped 1 agent(s)" | nothing |
| "Approve" / "Refuse"; "*Approved* by", "*Refused* by" | "Approve" / "Refuse" |
| `!stop` | "Stop it and its agents" (without the children); **not** the Stop button |
| `!stop --tree` | "Stop it and its agents" |
| `!steer`, `steer:` | typing in the box while it works |
| a plain reply while it works | "Queued" |
| `!ls`, `!fleet` | the list |
| "Open it" | the agent's address `/a/<id>` |
| "sandbox" (in `!ls`, `!status`) | no word; the desktop and portal views exist only while it runs |
| "cost=$0.0005" | "Tokens and cost" |
| "Started agent … I'll reply here when done." | no equivalent |
| "reply in this message's thread to answer it" | the message box |

## What each side cannot do

**Slack cannot:** see what the agent is doing, its steps or a partial answer; see files, pictures, changes, branches, landings or the desktop; send a file or picture (a direct message with one is dropped whole; in a channel mention the text arrives without it); choose a model, thinking level, project, repository or runner; end the run without stopping the whole agent; take a queued message back; archive, restore, rename, pin, mark read or unread; see or stop schedules, watches and portals individually; see unread or needs-you; give a reason for a refusal; reach a shared agent of another member; see why a run failed beyond one reason word; compact; search.

**The page cannot:** show that an agent has Slack threads, or which; show that a message came from Slack; post into a thread; link a Slack ID; show whether an alert went to Slack, to push, or nowhere.

## Edge cases

- A top-level `!status` or `!stop` in a direct message answers "No agent is bound to this thread yet." There the "thread" is the command message itself, and it can never become bound by a command.
- `!help` (or any unknown `!word`) starts an agent whose task is "!help" (seen offline). `steer: X` at the top level starts an agent whose task is "X". `!STOP` in a bound thread is sent to the agent as text (seen offline: the agent answered "You said: !STOP").
- A mention in the middle of someone's existing channel thread binds that whole thread to a new agent whose task is only the mention's text; the agent does not see the thread's earlier messages.
- One agent can be bound to many threads (its starting thread plus one per alert and approval card). Each shows only the answers to messages typed in it.
- A thread's binding is permanent. There is no way to detach a thread, or to point a new thread at an existing agent other than replying to one of its alerts.
- `!approvals` typed in a channel posts every pending approval of the owner there, arguments included.
- Two identical gated calls share a key. A card from before the second call refuses with "The same call was asked for more than once. Decide on the page, or send !approvals in Slack for new buttons" (`test/offline.e2e.test.ts`).
- A repeated press of the same button after the decision reached the agent returns an error and overwrites the "*Approved* by" card text with "Could not apply decision: No pending approval …" (seen offline). The spec says a repeated same decision is idempotent; that holds only until the decision is delivered.
- An approval card is sent to Slack only when push did not take it, so with the bell on, a thread-started agent that needs an approval shows nothing in Slack at all: the thread is silent and no card arrives.
- If the bot token is missing when a thread answer is due, the answer is dropped and marked delivered; the later alert path is then the only route.
- The name in `!ls`, `!status` and the cards can contain a line break (first 60 characters of a multi-line task), which breaks Slack's bold markers (inference from the captured text).

## Open questions and verification

**Seen on the offline Worker with signed events and a stand-in for Slack's API** (not real Slack): starting by direct message and by channel mention; "Started agent …"; the thread answer; replies queued and `!steer`; every command's output including the empty-thread and unknown-command cases; the approval card, its replacement after "Approve", the stale-card error; the unlinked user's press and message being ignored; the failure alert 15.5 s after the run; `alert_owner`'s message; replying in an alert's thread; `!stop` and `!stop --tree`; page Stop during a Slack run; a message restoring an archived agent; an answer split in two; edits and file shares ignored; a re-sent starting event delivering the task twice.

**Only read:** how Slack renders any of it; the "Open it" link (needs the primary owner and a domain); a second linked member in someone's thread; the push-took-it path that keeps Slack quiet; alert retries; unmentioned replies in a channel thread not arriving (from the manifest's event list); the 25-row and 10-card caps; truncation of long approval arguments (`test/slack.test.ts` covers the length, not the missing marker). `specs/SlackBridge.tla` was read, not re-run.

**What looks wrong** (details in [raw/slack.md](../raw/slack.md)):

- One answer is posted once per Slack message it settles, and twice again under a race at stop: the thread repeats itself.
- A re-sent starting event runs the task twice; the spec that says otherwise does not model it.
- Only answers to Slack-sent messages reach the thread; later runs are silent there despite "I'll reply here when done".
- A top-level direct message always starts a new agent, including a reply to an alert typed in the wrong place, and any unknown `!command`.
- A direct message with a file or picture is dropped whole, silently.
- In a channel thread, replies without a mention never arrive, and nothing says so.
- `!stop` is the heavy stop; there is no light one; it leaves the approval pending with live buttons that then "approve" nothing.
- Approval cards are never updated when decided elsewhere, and long arguments are cut without a mark.
- The thread never says the agent is waiting for an approval, and the card may not come to Slack at all.
- "Run `!status` for details" points to a command with no details.
- Thread answers are raw Markdown, unescaped.
- A failed post retries every 5 s forever.
- `!ls` and `!approvals` in a channel publish the owner's list and pending tool arguments.
- People who are not linked, or who write in another member's thread, get no reply of any kind.
- Replying in the thread of a job alert or the Cloudflare-costs message starts an unrelated agent.

`main` was not looked at.

Verified against tmustier/cloud-agents commit `503c472`
