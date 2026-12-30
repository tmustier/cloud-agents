# Child agents

## Summary

An agent can start another conversation to do part of its work. The child has its own name, timeline and state. The parent gets a report. One family row can therefore change even when nobody has written in the head conversation.

## The simple case

In the [phone preview](../pictures/current/active-children.png), “Offline mode” has **2** beside it. One child asks whether to go on without Samsung Internet. Another is working. Expanding the two shows them and a separate “3 finished” fold. Reading the parent does not answer the child’s question.

## The interaction, event by event

### Starting

The turn that started a child records the call. Once the list knows the new agent, the line is a link with its current name and mark. Several calls in a turn sit behind “Started N agents”. Of more than eight it shows eight and “Show N more”. A separate line near the end of the conversation is for the current family, not just that turn. Up to eight agents it opens in place; of more it leads to their page, below.

### Ending at once

Expanding the list or either chat fold is local. A requested child without a known row is a bare name. The count includes descendants at all depths still working, awaiting approval, needing the owner, unread, pinned, put off, contacted directly or keeping a watch or schedule. A branch containing such a child stays visible when expanded. The rest have a separate “finished” line: a fold for up to eight, else a way to their page, with only the one on screen in the list. With no children in play, the row has no count button. The chat still has the earlier calls. A wide child conversation links back to its parent; the phone sheet says “Started by”.

### Finding one among many

`/a/<id>/agents` lists every agent below one, at all depths: over the chat on a phone, beside it on a wide screen. The line at the end of the chat, “N agents” in the phone sheet, “N finished” in the list and “Show its agents” in the search lead there. Search and a filter for each state stay in place above the list. Each agent stands under its own state, whatever those it started are up to: those that need the owner, then those at work, waiting and unread, then the rest by day. Its row has what it last did, how many it started and, where another agent below started it, which one. Back from an agent’s chat, the search, the filter and the place in the list are as they were; opened anew, the page starts at the top.

### Becoming a run

The child gets a separate run. Direct messages to it go there, not to its parent. A report can wake the parent without another owner message. Waiting for one child does not imply that all the others are idle.

### While the agent works

Family marks give priority to an explicit need over failure, then active work (including retry), unread, waiting and landed work. A missed schedule can displace a lesser mark. List children and the chat’s current family fold put requests, failures, working, retries, waiting and unread before the rest. Within each the one that last did something is first; those at work go by their start, the newest first, so that their rows keep still. The turn itself preserves which calls were made. In a chat only its own agent juggles: a child under its turn and the line that counts the family have a plain icon, or the cloud of a child that asks, failed or missed a run. Opened folds of several children mark each as the list does.

### When it ends

A report goes to the parent. A top-level parent’s response to a report can itself be owed to the owner. A child answering the owner directly can notify them about a question or a failure. An ordinary report to its parent cannot. A direct approval is a separate event. Active and archived family counts are computed separately; historic call links can still lead to archived chats.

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

Source: `web/agent-list.tsx`, `web/chat-rows.tsx`, `web/chat.tsx`, `web/started.ts`, `web/started-view.tsx`, `web/sections.ts`, `clients/pi-roam/agent-tree.ts`, `clients/pi-roam/agent-groups.ts`, `src/agent.ts`, `src/control.ts`, `src/outcome.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Nested links in either layout | Parent link moves into More on a phone. |
| The agent’s state | Different states in one family | The strongest family mark wins. |
| Whose agent | Sharing follows the parent at creation | Later sharing changes can apply below a selected agent. |
| Kind of agent | Runner and sandbox children have separate work | A project move follows the whole family. |
| Keys held | Tab reaches the count | J and K include expanded descendants. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No child to stop before creation | Family stop and single-agent stop are different scopes. |
| Another message | An instruction goes to the open agent | A child can be prompted separately. |
| Go elsewhere | The list remembers expanded counts | Chat folds are local to the conversation view. |
| Agent finishes, asks or fails | A new child can appear late | A child’s request can surface on the head. |
| Another approval or question | Separate requests remain independent | Multiple requests can share one family count. |
| Another wake | No new parent merely by opening | A report can start another parent run. |
| Reload | List expansion is device-local | Reports already recorded remain. |
| Hide and return | No interaction required | A family can grow while hidden. |
| Network loss | The call may have no link yet | Live chat and list can disagree until refresh. |
| Sign-in ends | Access can end | The relationship in storage is unaffected. |
| Another device or member | Another member may prompt a shared agent | The owner still controls approvals. |
| Target changes | A renamed child keeps its identity | An archived branch leaves active family counts. |
| Window or touch changes | Selecting a descendant reveals its fold | The owner can collapse it again. |

## Interactions with other systems

**Access and sharing.** The owner and the immediate sender need not be the same person or agent.

**What is kept, and where.** The Worker keeps the parent link. List expansion uses a local mark; a turn’s disclosure is transient.

**Parents and children.** A missing parent makes a visible agent a root of the available list, not a newly created agent.

**Archived agents.** An archived branch has its own tree. A live parent’s current fold omits that branch.

**Offline and reconnection.** A call and its later appearance in the list are separate observations.

**Other devices and members.** Reordering follows the family’s state, not which device saw it first.

**Notifications and unread.** Reading the parent through the end also marks answers below it read, except for conversations the owner addressed directly (`writeSeenBelow`). A child’s explicit question or approval still needs the owner. An approval names the asking child.

**Slack, the command line and Pi.** The fleet tree and Pi need not use the page’s section order.

**Phone and desktop.** The narrow Back button counts other individual agents with news.

**Keyboard and assistive technology.** The count’s accessible name can include working, held-up and asking totals.

## Edge cases

A single start can appear both under the turn and at the end of chat. One is history; one is current membership. A failed or not-yet-listed call may never become a link. A project move from a child can move its siblings as well.

## Open questions and verification

Seen in preview: family counts, child-supplied line and parent conversations. Checked the split tree against a unit case with an archived child and grandchild. Report and delivery paths read in source.

Verified against tmustier/cloud-agents commit `5985339`.
