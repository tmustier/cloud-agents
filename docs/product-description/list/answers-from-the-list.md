# From a list question to its answer

## Summary

A question on a row is a preview and link, not a set of answers. The owner answers in chat. Approvals are different: the list can show the actual request with “Approve” and “Don’t”.

## The simple case

In the preview “Rain alerts” has “Open a pull request for the rain alerts?” under the name. Pressing the line opens the conversation. Only there does “Open it” say what will happen and carry “agent pick”. Pressing the row did not approve anything.

## The interaction, event by event

### Starting

The row shows the first explicit question, with a count for several. A child can supply both its name and the question. The family row still opens the head; expand its child count to go straight to the asker.

### Ending at once

Folding or scrolling past the question does not answer it. Reading an inferred question can take it out of Needs you. Explicit questions stay open until answered, skipped, replaced or withdrawn.

### Becoming a run

A single choice can submit an answer; multiple questions allow a selection and a separate send, including “Send N of M”. “Something else…” allows a written answer where offered. “Skip” or “Skip all” is distinct from a written reply. None of these controls is on a list row.

### While the agent works

The list observes changes to the open questions and agent state. It need not wait for a final response to show the agent working. A decision about a tool call resumes or refuses that call; it is not a choice of what the agent should say next.

### When it ends

The next state can be Ready, Working, Waiting, Done or another request. A pinned question stays under Pinned. A family can still need the owner because of someone else below it.

```mermaid
stateDiagram-v2
    [*] --> Row
    Row --> Chat: open
    Chat --> Row: back
    Chat --> Question: explicit ask
    Question --> Chat: answer or skip
    Question --> Chat: withdrawn
```

Source: `web/agent-list.tsx`, `web/approvals.tsx`, `web/questions.tsx`, `web/answered.ts`, `web/main.tsx`, `src/outcome.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone or wide | On wide the chat replaces a separate view of the selected approval in the list. |
| The agent’s state | A question can coexist with work | Working does not turn the row into an input. |
| Whose agent | Owner decides | Shared access is not approval authority. |
| Kind of agent | Child or head | Expand first for the child’s own conversation. |
| Keys held | J or K outside a field | Numbers act on offered choices in chat, not on rows. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No run to stop by reading | Stopping is separate from answering. |
| Another message | Drafting does not answer | A sent reply can settle a question. |
| Go elsewhere | The row is a link | Work continues in the old chat. |
| Agent finishes, asks or fails | Preview can change | A fresh question can replace the old one. |
| Another approval or question | Separate row or card | The count is of families, not questions. |
| Another wake | No action taken by the row | New work may update the question. |
| Reload | Selection comes from the address | Current questions come from the agent. |
| Hide and return | Hidden is not an answer | A held submission can be sent on hide. |
| Network loss | Cached previews can be old | Look for an error at the action. |
| Sign-in ends | Sign in to open the chat | Sign-in loss is not a decision. |
| Another device or member | Someone else may have acted | The next read can remove the request. |
| Target changes | Rename changes the link label | Archived is outside the attention count. |
| Window or touch changes | A swipe is not an answer | The same conversation persists across widths. |

## Interactions with other systems

**Access and sharing.** Only an owner gets the tool decision.

**What is kept, and where.** The agent holds explicit questions; row previews are part of list data.

**Parents and children.** One family may represent several independent questions.

**Archived agents.** Restoring is a separate action from replying.

**Offline and reconnection.** The chat and the list can update at different times.

**Other devices and members.** A second tab can change the answer before the first acts.

**Notifications and unread.** A push is not an answer. A blue dot alone is not a question.

**Slack, the command line and Pi.** A Slack decision can remove an approval from the list.

**Phone and desktop.** Returning to the phone list takes the question card out of view.

**Keyboard and assistive technology.** Tab reaches a row link. A family expansion button has its own count and expanded state.

## Edge cases

An approval alone can replace a leaf row with a card. Selecting that chat removes the duplicate list decision. A long question can be clipped after two lines; opening the chat gives the full wording.

## Open questions and verification

Seen in Chrome preview: a question-only row next to a decision card, then the question with its options in chat. Read-state and replacement rules checked in source. See [list verdicts](../verdicts/list.md).

Verified against tmustier/cloud-agents commit `5985339`.
