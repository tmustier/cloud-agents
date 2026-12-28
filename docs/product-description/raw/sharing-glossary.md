# Glossary additions: model and cost, sharing, archiving

Terms used in [chat/model-context-cost.md](../chat/model-context-cost.md), [chat/sharing.md](../chat/sharing.md) and [chat/archiving.md](../chat/archiving.md) that the glossary does not have, or has more loosely.

**Thinking level.** How much the model reasons before it answers, one of "off", "minimal", "low", "medium", "high", "xhigh", "max"; each model takes only some of them. The page shows "min" and "med" for two of them on its triggers and segments and the full words in lists. Changing the model can change the level (to the nearest lower one the new model takes, else its first). Code: `thinking`, `thinkingLevel`.

**The figures.** The three numbers the chat shows about an agent's use: *context*, *read from cache* and *cost so far*. On a wide page they are a line under the message box with a bar; on a narrow page a line under the title (without the cache share) and a card in the bottom sheet. The page has no name for them as a set; the code says `Figures`.

**Context (the figure).** The number of tokens the model had in its context after the agent's newest answer, as the provider counted them, shown over the context window of the model now chosen: "84K/1M", or "84K of 1M tokens (8%)". Unknown ("–") before the first answer and after a compaction or reset until the next answer. Not to be confused with the conversation, which keeps every entry however full the context is.

**Read from cache.** In the figures: the share of the last request's prompt that the provider read from its cache ("CH 93%" on a wide page). In "Tokens and cost": the share of everything the agent ever sent that the cache held. The same words for both.

**Cost so far.** What the agent's model requests have cost at the provider's list price over its whole life, in dollars; "<$0.01" under half a cent. It is a notional figure for an agent on a subscription. It leaves out the agents it started and what Cloudflare charged; "Cost" in "Tokens and cost" includes the latter when the Worker can read it.

**The gauge.** The bar beside or above the figures that fills with the context share and changes colour at 80 % and 95 %. A bar, not a ring. (On `main` after `503c472` the list has a ring, which is the mark for an agent that waits for a watch or a one-off schedule; unrelated.)

**Claude limit.** How much of a Claude subscription's 5-hour and weekly allowance was left when a model last answered on it: "Claude, week — 69% left, resets Tue 20:38", "As of 5m ago". Shown in the model list and on Usage, only for a subscription sign-in, and only for windows that have not ended.

**Compacting.** Having the model summarize the older part of a conversation so that the context has room. It happens by itself during a run when the context is nearly full ("Making room in its memory…") or when the owner presses "Compact the conversation". The entries stay visible; the summary appears as a fold, "Earlier conversation, summarized", at the point in time where it was made.

**Marker.** A fold in the conversation that stands for a change of context rather than for something said: "Earlier conversation, summarized" (a compaction) or "New context" (a reset).

**Workspace default (sharing).** How a new agent is shared when neither its starter nor its project says: "private" until an admin changes it under Settings → Workspace → "New agents". Changing it changes no existing agent.

**Project sharing.** A project's own setting for the agents in it: "As the workspace says", or private, read, prompt. Unlike the workspace default, setting it re-shares the agents already in the project, and moving a family into the project re-shares the family.

**Author.** The person recorded as having written a message. For the owner's own messages it is the owner; for a member's prompt it is the member, the model is told so in a line above the text, and other readers see the member's name on the bubble. Names appear on bubbles only once two different people have written in a conversation.

**Treated as own.** What the page does with an agent it has no list row for: it shows the full owner's chat. Reached by opening an agent before the list has loaded, or by an agent leaving the reader's list while open. The Worker still refuses what the reader may not do.

**Armed (archive).** The title bar's archive icon after its first press: for 3 seconds it is a filled button reading "Archive" and a second press on it archives. A press anywhere else, or the time passing, disarms it. No other way to archive has this state. (`raw/approvals-glossary.md` defines *armed* generally.)

**The sweep.** The archiving of families that have been at rest, read and unlooked-at for seven days, done by the Worker each time the owner's list is read. Silent. The page has no word for it; the code says `archiveQuiet`.

**Archive itself.** An agent's request, through its `agent_archive` tool with no ids, to be archived "once this turn has ended, unless it fails, asks your owner something or gets another message". Pending requests are invisible in every interface and are dropped by any accepted message.

**Split family.** A family some of whose members are archived and some not. The list shows the two halves separately: the archived ones under "Archived", the others under their project, each half's top members as top-level rows. Reached by a message to one archived member, or by archiving a child alone.
