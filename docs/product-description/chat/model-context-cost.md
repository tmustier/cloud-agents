# Model, context and cost

## Summary

Three percentages can appear in a chat. The ring in the bar, on a phone around More’s dots, is the **subscription left** in its tightest active window. The context meter is the **space used** in the measured request. “Last request cached”, or “From cache” under “Latest request”, is the share of input read from cache. The ring is not a context dial. More room on one measure does not imply more on either of the others.

Source: `web/plan-limits.tsx`, `web/figures.tsx`, `web/chat.tsx`.

## The simple case

On a phone press More. In the chat sheet the first card shows the model (for example “Claude Opus 5.5”), its thinking level and speed: press a row to change it. The second card says how full the context is (for example “17% full, 84K/500K context”), the cost at API prices (“$1.27 at API prices”) and what is left of the subscription (“76% left of Claude”). Pressing the cost opens “Tokens and cost”: “Latest request” with the context ratio and “From cache”, and “Models” with the cost at API prices. On a wide screen a press on the ring in the bar shows the subscription and how full the context is.

On a desktop the owner uses the pickers under the message box (Model, Thinking level, Speed). Pressing the figures opens a panel first; choose “By model and tool”. When present, the subscription ring also offers “Tokens and cost”.

Source: `web/chat.tsx`, `web/chat-sheet.tsx`, `web/model-picker.tsx`, `web/figures.tsx`, `web/plan-limits.tsx`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Current --> Choosing: open picker
    Choosing --> Current: dismiss
    Choosing --> Saving: pick model, thinking or speed
    Saving --> Saving: next pick waits its turn
    Saving --> AwaitingEcho: saved, kept visible until stream catches up
    AwaitingEcho --> Current: live stream echoes saved choice
    Saving --> Failed: last save failed (exact retry offered)
    Failed --> Saving: retry or try another choice
```

### Starting

“Model” opens “Search models”, recent choices when available, and provider groups with newer models first. There is a path into a provider’s older models. Known subscriptions show what is left, evaluated against the shared minute clock (`web/plan-limits.tsx`, `web/minute.ts`) so old subscription windows expire even while the picker stays open: after a reset or returning to the tab, it shows the week or month, or the 5-hour limit while that is used up, and drops the balance if none is known.

“Thinking level” (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, plus `persistent` for GPT-6.3 Astra alone) and “Speed” (`standard`, `fast`, `ultrafast`) appear when the model offers a choice. Both are dropdowns, in the phone sheet too, where each row states what is picked. A model names its provider there only when another offers one of the same name. New agent on a phone has every level as a button. “Persistent” (for GPT-6.3 Astra) keeps going until the goal is reached and verified and can use more quota; faster speeds cost more of the subscription where supported.

### Ending at once

Closing a list without a pick changes nothing. A model change tries to keep the current thinking level; if unavailable it fits a lower supported one or takes the first offered. Unsupported speed becomes `standard`. No separate confirmation appears for that adjustment.

### Becoming a run

Choosing a model, thinking level or speed submits the combination without sending a message. The choice shows immediately and stays visible through saving and while waiting for the live chat stream to echo it (`web/chat-choice.ts`), so delayed stream echoes do not flash the old setting back. Subsequent picks save in order, independently of loading earlier messages or using the menu. If a save fails, the page shows the error and offers an exact retry of that choice in the phone sheet or chat. Sending a message does not wait for those requests, so a request already under way can still use the previous model.

### While the agent works

A new measured answer updates context and cache. Until then the token count and limit stay paired with the measured model if known, not the optimistic choice. The denominator is its compaction limit when one is set, otherwise its context window. A model advertised as supporting a million tokens can compact at 500,000 here: 250,000 tokens then reads as half full, not a quarter. The meter changes colour at 80% and 95%. A summary or reset makes the count unknown until measured again. A missing model window is not an unlimited window.

The bar ring is for the owner and can be absent if there are no live plan windows. It shows the week or month, or a weekly limit of the chat’s own model when that has less left, and the 5-hour limit only while it is used up. Press it for the provider, each window’s share left and reset time when used, “This chat” with its context percentage, and the link to the breakdown. Limits expire with time using the shared minute clock; opening this panel does not ask the provider to perform a new generation.

### When it ends

Once the live chat stream echoes the saved choice, the controls follow the live setting again. No extra message announces a change and ordinary answers don’t carry a visible model byline. A successful model switch also feeds recent choices on this device.

“Compact the conversation” can show “Compacting the conversation…” even at rest, beside a small cloud that squeezes itself between its paws. An immediate refusal says “This conversation is still too short to compact.” If the model fails after the request was accepted, the chat instead shows “Couldn’t compact the conversation:” and the reason below the last answer. Reopening the chat shows the failure again. This is not a failed agent run. To retry, choose “Compact the conversation” again. The failure is hidden during compaction and clears when a summary succeeds. A completed summary sits after the material it summarises. At the end of a settled chat, trailing summaries do not suppress suggestions for the preceding answer. A reset or intervening turn is different.

Source: `web/chat.tsx`, `web/chat-choice.ts`, `web/settled.ts`, `web/last-choice.ts`, `src/agent.ts`, `src/timeline-view.ts`.

### Reading the cost breakdown

“At API prices” is what this agent’s tokens would cost through the provider’s API, which a subscription doesn’t charge. The line under the message box leaves it out. In the dialog, “Models” has it, and “Billed” has what Cloudflare and GitHub charge for the agent, when known; the two are never added up. The agents it started have a row of their own in each. “Cached over all requests” can differ from the latest request. The model table includes request counts. The tool table estimates returned tokens from characters, not a separate provider bill. [Models and Cost](../global/models-and-cost.md) instead select a period and group descendants under their family head.

Source: `web/agent-usage.tsx`, `web/usage-model.ts`, `src/usage.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: More opens the sheet. Wide: controls in the footer. | Resize changes the layout, not the agent’s model. |
| The agent's state | Working, at rest, failed, stopped: all the same; the pickers work. Needs you with an approval: the same. Archived: the same; changing the model does not restore the agent. "Compact the conversation" is offered in every state but busy, including archived. | A run starting while the list is open changes nothing in it. A run ending updates the figures. |
| Whose agent | Only the owner can configure. Members can read the breakdown. | The shared agent uses the owner’s plan. |
| Kind of agent | A child starts on its parent's model unless the parent named another. A runner agent has the same pickers. Project and repository change nothing here. | No effect. |
| Keys held | The model list is a combobox: typing filters, arrows move, Enter picks, Escape closes. No shortcut opens either picker or the dialog. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (a picker or panel open, or the request on its way) | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. A change that was sent stays. | Stopping the run does not undo a model change. Stopping an agent as a whole keeps its model. |
| Sending another message meanwhile | The message box stays usable with a picker's request on its way. A message sent in that instant may be answered by either model; the page does not order the two requests. | A steer is read at the next step, which is also when a new model takes over. |
| Going elsewhere in the page | An open list closes. A request on its way completes; if it fails, the chat that would show the notice is gone and nothing reports it. | No effect; the setting is the agent's, not the screen's. |
| The agent finishes, asks or fails meanwhile | The open list does not change. The figures behind it update. | The change simply applies to the next run. |
| An approval or another agent's question arrives | No effect. | No effect. |
| The agent is woken by something else | A change made a moment before applies to that run's first request or its second; the owner cannot tell which. | No effect. |
| Reload | An open list is gone. A request already sent is not lost; one not yet sent is. The page forgets its pick and shows what the Worker says. | No effect. |
| The page is hidden or closed and shown again | The model list is not read again. Limits expire against the shared minute clock and refresh when reopened. "Tokens and cost", if open, reads again on return. | Figures catch up through the live link and the list. |
| The network is lost | Pending values give way to the last live state on failure, with an exact retry offered. | Figures can stay stale until reconnection. |
| The sign-in runs out | The request fails with "You're signed out."; the page reloads itself to sign in. The pick is lost. | No effect. |
| Second device or tab, or another member | The other device's pickers follow through the live link at once; "At API prices" follows within a list refresh. Two devices changing at once: the last request wins, and each keeps its saved pick visible until its live state catches up. A member cannot change either. | The same. |
| The target changes underneath | Archived, restored, renamed, moved: no effect. The provider signed out elsewhere: the page's model list is read again only after a sign-in change *in this tab*, so a stale list can offer a model the Worker now refuses ("no such model"). | The same. |
| The window changes | See Device. The on-screen keyboard opens only if the owner taps "Search models". | No effect. |

After a failed change the owner is left in the chat with the old value showing and a notice with a retry for the failed choice.

## Interactions with other systems

**Access and sharing.** Changing the model, thinking level, speed and compacting are the owner's alone; the Worker refuses others with "only its owner can do this". A member's page asks for *its own* list of models, so the context window in a member's figures is found only if the member is signed in to the same provider; otherwise the figure is a bare count with no denominator and an empty bar. The dialog shows a member the owner's costs, Cloudflare's included.

**What is kept, and where.** The Worker keeps the agent’s model, thinking and speed. Pending choices and `awaitingEcho` state live in this chat (`web/chat-choice.ts`). Successful model switches feed device-local recent choices for future agents.

**Parents and children.** Each agent has its own setting; changing a parent changes no child. "Agents it started" totals descendants separately from this agent.

**Archived agents.** All of this works on an archived agent and none of it restores it.

**Offline and reconnection.** See the table. The figures have no "as of".

**Other devices and members.** See the table.

**Notifications and unread.** No alert for a pick. A summary is a new entry for read tracking but does not displace suggestions by itself.

**Slack, the command line and Pi.** Slack and the CLI show the model ID per agent (`!ls`, `cloud-agents ls`) and the use “at API prices”; neither shows context. Pi is told the choice for a session it shows. `agents_list` gives agents each other's model and use at API prices.

**Phone and desktop.** See the simple case. The phone header has no model subtitle.

**Keyboard and assistive technology.** Search models accepts typing and arrow navigation. The figures button identifies context. In the sheet each row’s name says what is picked, such as “Model: Claude Opus 5.5”.

## Edge cases

- The picker can show a model that has stopped being available on another device.
- A member’s catalogue may not contain the owner’s model, leaving the denominator unknown.
- Changing devices during an in-flight save does not transfer the queue of unsent picks.
- The chat shows the latest compaction failure only if it was a manual request, not a history of failures.
- Switching away from GPT-6.3 Astra while a recorded WAV voice chip is in the composer blocks Send until the chip is removed or Astra is re-selected ([voice.md](voice.md)).
