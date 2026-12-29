# Model, context and cost

## Summary

Three percentages can appear in a chat. The ring in the bar, on a phone around More’s dots, is the **subscription left** in its tightest active window. The context meter is the **space used** in the measured request. “Last request cached”, or “From cache” under “Latest request”, is the share of input read from cache. The ring is not a context dial. More room on one measure does not imply more on either of the others.

Source: `web/plan-limits.tsx`, `web/figures.tsx`, `web/chat.tsx`.

## The simple case

On a phone press More. In the preview’s “Rain alerts” sheet the first card has “Claude Opus 5.5” over “Off”, “Low”, “Med” and “High”: press the name for another model, a level for another one. The second card says “17% full, 84K/500K context”, “$1.27 at API prices” and “76% left of Claude”. The cost opens “Tokens and cost”: “Latest request” with “84K of 500K tokens (17%)” and “From cache” 93%, and “Models” with the cost at API prices. On a wide screen a press on the ring in the bar shows the subscription and how full the context is. These numbers are invented, not a bill.

On a desktop the owner uses the controls under the message box. Pressing the figures opens a panel first; choose “By model and tool”. When present, the subscription ring also offers “Tokens and cost”.

Source: `web/chat.tsx`, `web/model-picker.tsx`, `web/figures.tsx`, `web/plan-limits.tsx`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Current --> Choosing: open picker
    Choosing --> Current: dismiss
    Choosing --> Saving: pick
    Saving --> Saving: next pick waits its turn
    Saving --> Current: saved, follow live settings
    Saving --> Notice: last save failed
    Notice --> Saving: try another choice
```

### Starting

“Model” opens “Search models”, recent choices when available, and provider groups with newer models first. There is a path into a provider’s older models. Known subscriptions show what is left. “Thinking level” and “Speed” appear when the model offers a choice. Both are dropdowns, in the phone sheet too, where each is a row that says what is picked. A model names its provider there only when another offers one of the same name. New agent on a phone has every level as a button. “Persistent” can use more quota.

### Ending at once

Closing a list without a pick changes nothing. A model change tries to keep the current thinking level; if unavailable it fits a lower supported one or takes the first offered. Unsupported speed becomes standard. No separate confirmation appears for that adjustment.

### Becoming a run

Choosing a model, level or speed submits the combination without sending a message. The choice shows immediately. Subsequent picks save in order, independently of loading earlier messages or using the menu. Sending a message does not wait for those requests, so a request already under way can still use the previous model.

### While the agent works

A new measured answer updates context and cache. Until then the token count and limit stay paired with the measured model if known, not the optimistic choice. The denominator is its compaction limit when one is set, otherwise its context window. A model advertised as supporting a million tokens can compact at 500,000 here: 250,000 tokens then reads as half full, not a quarter. The meter changes colour at 80% and 95%. A summary or reset makes the count unknown until measured again. A missing model window is not an unlimited window.

The bar ring is for the owner and can be absent if there are no live plan windows. Press it for the provider, each window’s share left and reset time when used, “This chat” with its context percentage, and the link to the breakdown. Limits expire with time; opening this panel does not ask the provider to perform a new generation.

### When it ends

The controls return to the live setting after the last save; failure shows a notice. No extra message announces a change and ordinary answers don’t carry a visible model byline. A successful model switch also feeds recent choices on this device.

“Compact the conversation” can show “Compacting the conversation…” even at rest, beside a small cloud that squeezes itself between its paws. An immediate refusal says “This conversation is still too short to compact.” If the model fails after the request was accepted, the chat instead shows “Couldn’t compact the conversation:” and the reason below the last answer. Reopening the chat shows the failure again. This is not a failed agent run. To retry, choose “Compact the conversation” again. The failure is hidden during compaction and clears when a summary succeeds. A completed summary sits after the material it summarises. At the end of a settled chat, trailing summaries no longer suppress suggestions for the preceding answer. A reset or intervening turn is different.

Source: `web/chat.tsx`, `web/settled.ts`, `web/last-choice.ts`, `src/agent.ts`, `src/timeline-view.ts`.

### Reading the cost breakdown

“At API prices” is what this agent’s tokens would cost through the provider’s API, which a subscription doesn’t charge. The line under the message box leaves it out. In the dialog, “Models” has it, and “Billed” has what Cloudflare and GitHub charge for the agent, when known; the two are never added up. The agents it started have a row of their own in each. “Cached over all requests” can differ from the latest request. The model table includes request counts. The tool table estimates returned tokens from characters, not a separate provider bill. [Models and Cost](../global/models-and-cost.md) instead select a period and group descendants under their family head.

Source: `web/agent-usage.tsx`, `web/usage-model.ts`, `src/usage.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: More opens the sheet. Wide: controls in the footer. | Resize changes the layout, not the agent’s model. |
| The agent's state | Working, at rest, failed, stopped: all the same; the pickers work. Needs you with an approval: the same (seen). Archived: the same; changing the model does not restore the agent. "Compact the conversation" is offered in every state but busy, including archived. | A run starting while the list is open changes nothing in it. A run ending updates the figures. |
| Whose agent | Only the owner can configure. Members can read the breakdown. | The shared agent uses the owner’s plan. |
| Kind of agent | A child starts on its parent's model unless the parent named another. A runner agent has the same pickers. Project and repository change nothing here. | No effect. |
| Keys held | The model list is a combobox: typing filters, arrows move, Enter picks, Escape closes. No shortcut opens either picker or the dialog. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (a picker or panel open, or the request on its way) | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. A change that was sent stays. | Stopping the run does not undo a model change. Stopping an agent as a whole keeps its model. A compaction in progress during a stopped run: not determined. |
| Sending another message meanwhile | The message box stays usable with a picker's request on its way. A message sent in that instant may be answered by either model; the page does not order the two requests. | A steer is read at the next step, which is also when a new model takes over. |
| Going elsewhere in the page | An open list closes. A request on its way completes; if it fails, the chat that would show the notice is gone and nothing reports it. | No effect; the setting is the agent's, not the screen's. |
| The agent finishes, asks or fails meanwhile | The open list does not change. The figures behind it update. | The change simply applies to the next run. |
| An approval or another agent's question arrives | No effect. | No effect. |
| The agent is woken by something else | A change made a moment before applies to that run's first request or its second; the owner cannot tell which. | No effect. |
| Reload | An open list is gone. A request already sent is not lost; one not yet sent is. The page forgets its pick and shows what the Worker says. | No effect. |
| The page is hidden or closed and shown again | The model list is not read again. The limits are read again when the list is next opened. "Tokens and cost", if open, reads again on return. | Figures catch up through the live link and the list. |
| The network is lost | Pending values give way to the last live state on failure. | Figures can stay stale until reconnection. |
| The sign-in runs out | The request fails with "You're signed out."; the page reloads itself to sign in. The pick is lost. | No effect. |
| Second device or tab, or another member | The other device's pickers follow through the live link at once; "At API prices" follows within a list refresh. Two devices changing at once: the last request wins, and each shows its own pick until its live state arrives. A member cannot change either. | The same. |
| The target changes underneath | Archived, restored, renamed, moved: no effect. The provider signed out elsewhere: the page's model list is read again only after a sign-in change *in this tab*, so a stale list can offer a model the Worker now refuses ("no such model"). | The same. |
| The window changes | See Device. The on-screen keyboard opens only if the owner taps "Search models". | No effect. |

After a failed change the owner is left in the chat with the old value showing and a notice that names no control.

## Interactions with other systems

**Access and sharing.** Changing the model, the thinking level and compacting are the owner's alone; the Worker refuses others with "only its owner can do this". A member's page asks for *its own* list of models, so the context window in a member's figures is found only if the member is signed in to the same provider; otherwise the figure is a bare count with no "of 1M" and an empty bar (read from code, not seen). The dialog shows a member the owner's costs, Cloudflare's included.

**What is kept, and where.** The Worker keeps the agent’s model, thinking and speed. Pending choices live in this chat. Successful model switches feed device-local recent choices for future agents.

**Parents and children.** Each agent has its own setting; changing a parent changes no child. "Agents it started" totals descendants separately from this agent.

**Archived agents.** All of this works on an archived agent and none of it restores it.

**Offline and reconnection.** See the table. The figures have no "as of".

**Other devices and members.** See the table.

**Notifications and unread.** No alert for a pick. A summary is a new entry for read tracking but does not displace suggestions by itself.

**Slack, the command line and Pi.** Slack and the CLI show the model id per agent (`!ls`, `cloud-agents ls`) and the use “at API prices”; neither shows context. Pi is told the choice for a session it shows. `agents_list` gives agents each other's "model" and use at API prices.

**Phone and desktop.** See the simple case. The phone header no longer has a model subtitle.

**Keyboard and assistive technology.** Search models accepts typing and arrow navigation. The figures button identifies context. In the sheet each row’s name says what is picked, such as “Model: Claude Opus 5.5”.

## Edge cases

The picker can show a model that has stopped being available on another device. A member’s catalogue may not contain the owner’s model, leaving the denominator unknown. Changing devices during an in-flight save does not transfer the queue of unsent picks. The chat shows the latest compaction failure only if it was a manual request, not a history of failures.

## Open questions and verification

Previewed phone controls, the desktop footer and the plan ring. With the first save held in Chrome, High then Low produced two requests in order. In `test/offline.e2e.test.ts` at `f5edf49`, Chrome showed the reason after the offline Worker restarted and removed it after a successful retry with a different model. `test/settled.test.ts` checks summary and reset handling. No paid model call was made. See [verdicts](../verdicts/sharing.md).

Verified against tmustier/cloud-agents commit `f8ff6e2`, with manual compaction updated at `f5edf49`.
