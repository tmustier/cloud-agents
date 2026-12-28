# Glossary additions: Slack

Terms used in [interfaces/slack.md](../interfaces/slack.md) that the glossary does not have, or has more narrowly.

**Binding** (Slack). The permanent link from one Slack thread (a channel and the timestamp of the thread's first message) to one agent. It is made when a message in an unbound thread starts an agent, and when the bot posts an alert or an approval card (the bot's own message becomes the first message of a bound thread). It is never changed or removed. An agent can have many bound threads; a thread has one agent. The page shows none of them.

**Starting thread.** The thread whose first message created the agent. The only thread that gets "Started agent `id` (model). I'll reply here when done."

**Alert thread.** The thread under a direct message the bot sent about an agent (a question, a failure, an `alert_owner` message, an approval card). Replying in it writes to the agent; the alert's grey line says "reply in this message's thread to answer it".

**Card** (Slack). An approval as Slack shows it: a bold line naming the agent and the tool, the arguments in a code block, a grey line with the agent's id and eight characters of the key, and the buttons "Approve" and "Refuse". After a press on it, the buttons are replaced by "*Approved* by @person" or "*Refused* by @person". Several cards can exist for one approval (the alert and one per `!approvals`); only the pressed one changes.

**Reply owed to a thread.** A record the agent keeps for each message that came from Slack until that message is settled, at which point one post is made in the message's thread: the answer, "(finished with no text answer)", or "Agent ended unanswered (*reason*). Run `!status` for details." It is per message, not per run, which is why one answer can be posted several times.

**Linked** (Slack). A member is linked when an admin has stored their Slack user ID on their account (`cloud-agents users add <owner> --slack U…`). Only linked, enabled members can start agents, write in their own agents' threads and press their own cards; everyone else is ignored without a reply.

**Command** (Slack). One of `!ls`, `!fleet`, `!approvals`, `!status`, `!stop`, `!stop --tree`, matched exactly and case-sensitively after trimming, answered by the Worker in the thread and never shown to the agent. `!steer <text>` and `steer: <text>` are not commands in this sense: they are messages that *steer*. Any other text starting with "!" is an ordinary message.
