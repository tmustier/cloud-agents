# Glossary additions from the `instructions` cluster

Terms [interfaces/agent-instructions.md](../interfaces/agent-instructions.md) needed and the glossary does not have. Written in the glossary's style; not merged.

**Preamble.** The first and largest part of what every agent is told before it reads its task: who it works for, what its machine is, what its tools are for, and the paragraphs on showing a change, ending a turn, its last message and reaching its owner. It is built from code on every model request, so a release changes it for every existing agent at once. The code's name is `buildPreamble`. Everything after it in the system prompt (added connectors, skills, the repository's paragraph and `AGENTS.md`, secrets, the owner's standing instructions) is a tagged part; of those, the standing instructions and `AGENTS.md` are fixed when the agent starts.

**Standing instructions.** The owner's own rules for every agent, in two texts: *shared* (fetched from a published file) and *personal* (kept on the Worker). They are copied into an agent when it is created and never refreshed. Not to be confused with a repository's `AGENTS.md`, which is copied the same way but belongs to the repository, or with the preamble, which is the product's.

**Routing line.** The line `[source=… author=… requester=…]` that the Worker puts above every message that is not the agent's owner's own, for the model to read. `source` is one of `user`, `agent`, `child_result`, `approval`, `schedule`, `webhook`, `watchdog`. The page strips it before showing the message. The agent is never told what it means. The code has no name for it ("the routing line" in one comment; `formatDeliveredMessage` builds it).

**Interim answer.** Text the agent wrote during a turn before its *last answer*. Shown live while the turn is open, then folded inside "Worked for …". Read by nobody else: not the judge, not a parent, not Slack. If the turn's final step has no text, the newest interim answer is treated as the last answer by the page and the judge.

**Verdict.** What the *judge* returns for one ended run: a title, a *status line*, whether it *needs an answer*, and *suggested replies*. A verdict for a run that is no longer the agent's last is thrown away. The code says `Verdict`; once stored with the entry and "owed" it is the `Outcome`.

**Unsure.** A verdict made without a model, because no small model exists for the agent's provider, the request failed, or the reply was not the JSON asked for. The status line is the answer's first line with Markdown marks removed, it *needs an answer*, there are no replies, and the owner is not *told*. An unsure verdict does not stop an agent from archiving itself.

**Report.** A child's last answer as its parent receives it: the text `Child agent "name" (id) finished operation …:` followed by the answer, or "ended unanswered (*reason*)". It arrives as the result of a waiting `agent_start` or `agent_send`, or as a message that wakes the parent. Only the answer to the message that carried a reply address is reported; a child's later answers are not. The page shows a report as its own kind of row in the parent's conversation.

**Sandbox note.** A sentence the Worker attaches, as a warning, to the result of the agent's next `read`, `write`, `edit` or `bash` call to tell it something happened to its machine: it was replaced, a backup failed, secrets did not load, a site may be blocking it. The agent sees it once. The owner sees it only by opening that step. (The code calls it a "notice", which the glossary already uses for red text in the page.)

**Nudge and interruption.** The two things the watchdog does to a working agent. A *nudge* is a steered message saying an observer "thinks you may be going in circles", at most twice per message. An *interruption* stops a tool call that has blocked the agent for 10 minutes and steers in a message beginning "wut interrupted you", at most once per message. Both show in the chat as event rows from "Watchdog".

**Told elsewhere.** A run is told elsewhere when its answer was already posted to a Slack thread, or the agent called `alert_owner` during it. The end-of-run *tell* is then skipped, whatever the last answer asks.
