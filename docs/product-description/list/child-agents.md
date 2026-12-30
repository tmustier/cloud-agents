# Child agents

## Summary

An agent can start another conversation to do part of its work. The child has its own name, timeline and state. The parent gets a report. One family row can therefore change even when nobody has written in the head conversation.

## The simple case

In the list, “Offline mode” has **2** beside it: one child asks whether to go on without an older browser, and another is working. Expanding the count shows those two and a separate “3 finished” fold. Reading the parent does not answer the child’s question.

## The interaction, event by event

### Starting

The turn that started a child records the call. Once the list knows the new agent, the line becomes a link with its current name and mark. Several calls in a turn sit behind “Started N agents”; of more than eight, it shows eight and “Show N more”. A separate line near the end of the conversation tracks the current family rather than just that turn: up to eight agents it opens in place, and above eight it leads to their dedicated page.

### Ending at once

Expanding the list count or either chat fold is local. A requested child without a known row shows as a bare name. Parents and children are grouped only when they belong to the same owner and share access scope (own versus shared), keeping each owner’s families separate.

The count on a parent row includes descendants at all depths still in play: working, waiting for approval, needing the owner, unread, pinned, put off with Later, contacted directly by the owner (`askedAt`), or keeping a watch or schedule. Any branch containing an in-play descendant stays visible when expanded. Finished descendants sit behind a separate “N finished” line: an inline fold for up to eight, otherwise a link to their page, leaving only a currently selected finished child visible in the list. With no children in play, the row has no count button, though the chat still shows earlier start calls. A wide child conversation links back to its parent; the phone sheet says “Started by”.

### Finding one among many

`/a/<id>/agents` lists every agent below one, at all depths: over the chat on a phone, beside it on a wide screen. The line at the end of the chat, “N agents” in the phone sheet, “N finished” in the list (when over eight) and “Show its agents” in search all lead there. Search and state filter chips (`All`, `Needs you`, `Working`, `Waiting`, `Unread`, `Finished`) with live counts stay pinned above the list. Each agent stands under its own state, whatever those it started are up to, with `Finished` grouped by day. Each row shows what it last did, how many agents it started, and “From \<parent\>” when a descendant started it. Returning from a child’s chat restores the search text, filter and scroll position from history; opening the page anew starts at the top.

### Becoming a run

The child gets a separate run. Direct messages to it go there, not to its parent. A report can wake the parent without another owner message. Waiting for one child does not imply that all other children are idle.

### While the agent works

Family marks give priority to an explicit need over failure, then active work (including retry), unread, waiting and landed work. A missed schedule can displace a lesser mark. Expanded list children and the chat’s current family fold order requests, failures, working, retries, waiting and unread before the rest. Within each group, the most recently updated comes first, except running agents, which sort by creation time (newest first) so working rows stay still. The turn itself preserves call order.

In a chat, only its own agent juggles: a child under its turn and the family summary line show a plain tree icon, unless a child asks, failed or missed a run, in which case its alert cloud shows. Opened folds of several children mark each as the list does.

### When it ends

A report goes to the parent. A top-level parent’s response to a report can itself be owed to the owner. A child answering the owner directly can notify them about a question or a failure; an ordinary report to its parent does not. A direct approval is a separate event. Active and archived family trees are computed separately; historic call links can still lead to archived chats.

```mermaid
stateDiagram-v2
    [*] --> Requested
    Requested --> Listed: child appears
    Listed --> Working: task or follow-up
    Working --> Waiting: approval
    Waiting --> Working: decision
    Working --> Report: ends
    Report --> Working: another message
    Report --> Archived: put away
```

Source: `web/agent-list.tsx`, `web/chat-rows.tsx`, `web/chat.tsx`, `web/started.ts`, `web/started-view.tsx`, `web/sections.ts`, `web/list-writes.ts`, `clients/pi-roam/shared/agent-tree.ts`, `clients/pi-roam/shared/agent-groups.ts`, `src/agent.ts`, `src/control.ts`, `src/outcome.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Nested links in either layout | Parent link moves into the phone sheet. |
| The agent’s state | Different states in one family | The strongest family mark wins. |
| Whose agent | Sharing follows the parent at creation | Later sharing changes can apply below a selected agent. |
| Kind of agent | Runner and sandbox children have separate work | A project move follows the whole family. |
| Keys held | Tab reaches the count | `J` and `K` include expanded descendants. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No child to stop before creation | Family stop and single-agent stop are different scopes. |
| Another message | An instruction goes to the open agent | A child can be prompted separately. |
| Go elsewhere | The list remembers expanded counts | Chat folds are local to the conversation view. |
| Agent finishes, asks or fails | A new child can appear late | A child’s request bubbles up to the head and gets its own card in Focus. |
| Another approval or question | Separate requests remain independent | Multiple requests share one family row in Threads and appear as separate cards in Focus. |
| Another wake | No new parent merely by opening | A report can start another parent run. |
| Reload | List expansion is device-local | Reports already recorded remain. |
| Hide and return | No interaction required | A family can grow while hidden. |
| Network loss | The call may have no link yet | Live chat and list can disagree until refresh. |
| Sign-in ends | Access can end | The relationship in storage is unaffected. |
| Another device or member | Another member may prompt a shared agent | The owner still controls approvals. |
| Target changes | A renamed child keeps its identity | An archived branch leaves active family counts. |
| Window or touch changes | Selecting a descendant reveals its fold | The owner can collapse it again. |

## Interactions with other systems

**Access and sharing.** The owner and the immediate sender need not be the same person or agent. Families never merge across different owners or across owned and shared scopes.

**What is kept, and where.** The Worker keeps the parent link. List expansion uses a device-local mark; a turn’s disclosure is transient; `/a/<id>/agents` keeps its search, filter and scroll position in browser history state.

**Parents and children.** A missing parent makes a visible agent a root of the available list, not a newly created agent.

**Archived agents.** An archived branch has its own tree in Archive. A live parent’s active fold omits archived branches.

**Offline and reconnection.** A call and its later appearance in the list are separate observations.

**Other devices and members.** Reordering follows the family’s state, not which device saw it first.

**Notifications and unread.** Reading the parent through the end also marks answers below it read, except for descendants the owner addressed directly (`askedAt`). A child’s explicit question or approval still needs the owner and is never cleared by reading the parent. An approval names the asking child, and Focus cards show “\<child\> for \<head\>”.

**Slack, the command line and Pi.** The fleet tree and Pi need not use the page’s section order.

**Phone and desktop.** The narrow Back button counts other individual agents with news.

**Keyboard and assistive technology.** The count’s accessible name summarizes working, held-up and asking totals (for example, “3 agents · 1 working · 1 asks you”).

## Edge cases

A single start can appear both under its turn and at the end of chat: one is history, the other is current membership. A failed or not-yet-listed call may never become a link. A project move from a child moves its whole family.
