# Model, thinking, context and cost

## Summary

Every agent has a model and a thinking level, and its chat shows three figures about it: how full the model's context is, how much of the last request was read from the provider's cache, and what the agent has cost. On a wide page all of this sits in one line under the message box: two pickers on the left ("Claude Opus 5.5", "med"), and on the right a small bar with "84K/1M", "CH 93%" and "$1.27". On a narrow page none of it is on the chat screen except one grey line under the title ("84K/1M · $1.27 · Opus 5.5 med"); the pickers and the figures are in the bottom sheet. Pressing the figures leads to a dialog, "Tokens and cost", with the agent's whole use by model and by tool. Only the owner can change the model or thinking level, at rest or in the middle of a run; a change counts from the next request to the model. When the context fills, the conversation is *compacted*: earlier entries stay on screen, the model goes on from a summary, and a fold titled "Earlier conversation, summarized" marks the place. The owner can ask for that by hand with "Compact the conversation".

There is no ring anywhere in these figures at `503c472`: the gauge is a straight bar. (On `main` a ring exists, but it is the list's new "waiting" mark and has nothing to do with context.)

## The simple case

The owner has "Rain alerts" open on a desktop. Under the message box, at the left, are "Claude Opus 5.5 ⌄" and "med ⌄". They press the first: a list opens upward with a "Search models" field, then two grey lines, "Claude, week — 69% left, resets Tue 20:38" and "As of — 5m ago", then the heading "Anthropic" and one row per model ("Claude Haiku 5.5 Anthropic", "Claude Opus 5.5 Anthropic" with a tick, "Claude Sonnet 5.5 Anthropic"). They press "Claude Sonnet 5.5". The list closes and the trigger reads "Claude Sonnet 5.5" at once. Nothing else on the screen changes; the next message they send is answered by Sonnet.

At the right of the same line they press "84K/1M CH 93% $1.27". A small panel opens above it: "Context — 84K of 1M tokens (8%)", "Read from cache — 93%", "Cost so far — $1.27", and a button "By model and tool". That button opens the dialog "Tokens and cost".

Seen in the preview at 1440×900 ([picture](../pictures/sharing/claude-limit-inside-model-picker-24h-clock-1440.png)); the preview's "settings" call does nothing, so there the trigger falls back to "Claude Opus 5.5" after the request. The change sticking was seen in the offline Worker.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> hidden : chat opens
    hidden --> shown : the model list and the chat's live state have both arrived
    shown --> picking : press "Model" or the thinking level
    picking --> shown : Escape, press elsewhere, or pick what is already chosen
    picking --> asked : pick another model or level (shown at once)
    asked --> shown : the Worker accepted it (the live state now carries the new value)
    asked --> shown : the Worker refused or could not be reached (old value back, red notice in the conversation)
    asked --> asked : a second pick while the first is on its way (shown, never sent)
    shown --> hidden : another member's agent (no pickers at all)
```

```mermaid
stateDiagram-v2
    [*] --> measured : an answer arrived with a token count
    measured --> measured : each further answer
    measured --> compacting : the context is nearly full during a run, or "Compact the conversation"
    compacting --> unknown : the summary entry lands ("Earlier conversation, summarized")
    compacting --> measured : "This conversation is still too short to compact."
    unknown --> measured : the next answer
    measured --> unknown : a reset entry ("New context")
```

### Starting

**Where the controls are.** On a wide page: the footer of the message box, pickers left, figures right. On a narrow page: the "More" (⋯) button or the grey line under the title opens the bottom sheet, which has, under the agent's name and "project · repository": the "Model" dropdown, a row of segments with every thinking level the model takes ("off", "low", "med", "high"), then a card with the bar and the three figures in words.

**When they exist.** The pickers and the wide figures are drawn only once two things have arrived: the list of models (read once per page load, and again after a sign-in to a provider changes) and the chat's live state. Until then the footer is empty, and the narrow line under the title shows the agent's status line from the list instead, or its repository, or nothing. In the sheet the same wait removes the pickers and the card and puts a "Tokens and cost" item among the actions.

**What the pickers show.** The model is, in order: the owner's pick while its request is on its way; the model the live state says the next request uses; the model on the agent's row in the list; the default ("anthropic/claude-opus-5-5"). The thinking level is the pick, then the live state's, then the default ("medium"); the list's row does not carry a thinking level, so before the live state arrives there is nothing to show (and nothing is shown). A model that is no longer offered (its provider was signed out) shows by a name worked out from its id, with no thinking picker at all, because the levels come from the list of offered models.

**The model list.** All models of every provider the owner is signed in to, grouped under the provider's name, each row "*name* *provider*", the current one ticked. In the offline Worker with an Anthropic key that is 18 rows in alphabetical order, from "Claude Fable 5" to "Claude Sonnet 5.6", including pairs such as "Claude Haiku 4.5" and "Claude Haiku 4.5 (latest)". Nothing in a row says what a model costs, how large its context is, or which thinking levels it takes. Typing in "Search models" ranks the rows and drops the group headings; with no match the list says "No model matches." On a device with a pointer the search field has the focus when the list opens; on a touch device it does not, so that the keyboard does not cover the list.

**The thinking levels.** Only those the chosen model takes, and no picker at all for a model with one level. On a wide page the trigger shows a short form ("min", "med") and the list the full words ("minimal", "medium"). The possible levels are "off", "minimal", "low", "medium", "high", "xhigh", "max"; the default model takes "low" to "max" in the real catalogue.

**Claude limits.** Between the search field and the models, when a model has answered on a Claude *subscription* (not an API key) and at least one of its windows has not ended: one line per window, "Claude, 5 hours" or "Claude, week", each "*N*% left, resets *time*" (a time such as "20:38" for the 5-hour window, "Tue 20:38" for the week), then "As of *5m* ago" (or "As of now"). The figures are from the last answer any of the owner's agents got, so they can be hours old; "As of" is the only sign of that. They are read when the list opens and re-evaluated every minute while it stays open; a window that has ended disappears rather than showing as full again. The same block is on the Usage screen. Nothing else in the page mentions the limit: no warning as it nears zero, nothing on the agent that hit it beyond the run's own failure text.

**The figures.** Three numbers, from three different places:

| Figure | What it is | Where it comes from | When it changes |
| --- | --- | --- | --- |
| "Context" (wide: "84K/1M"; in words: "84K of 1M tokens (8%)") | Tokens in the model's context after its newest answer, over the context window of the model *now chosen* | The newest entry of the loaded conversation that has a count, or a summary or reset (which make it unknown); the window from the model list | With each answer, through the live link. The denominator changes the instant another model is picked |
| "CH" (wide only) / "Read from cache" | The share of the *last* request's prompt that the provider read from its cache | The same entry | With each answer |
| "Cost so far" (wide and narrow line: "$1.27") | What the models cost, at the provider's list price, over the agent's whole life | The agent's row in the list | With the list: every 5 seconds while the page is visible |

Numbers are compact with at most one decimal ("84K", "1M", "477.3K"). A percentage above zero and under one shows as "<1%"; unknown shows as "–". Money is dollars with two decimals; above zero and under half a cent it is "<$0.01". The bar fills with the context share and has three colours: neutral under 80 %, a warning colour from 80 %, a negative colour from 95 %. Nothing else changes at those thresholds: no words, no notice, no offer to compact.

### Ending at once

- Picking the model or level that is already chosen does nothing.
- Escape or a press outside closes a picker with no change.
- Pressing the figures only opens a panel (wide) or the dialog (narrow, from the card in the sheet). Nothing is sent to the agent.
- "Compact the conversation" on a conversation with no older part answers within about a second and a half with a red notice at the end of the conversation: "This conversation is still too short to compact." Seen in the offline Worker ([picture](../pictures/sharing/compact-too-short-notice-offline-1440.png)).

### Becoming a run

**A model or level change** leaves the page as a request the moment the item is pressed; there is no "Save". The picker shows the new value at once. Changing the *model* also sends a thinking level: the same one if the new model takes it, otherwise the nearest lower one it takes, otherwise the model's first. So going from "off" to a model whose lowest is "low" silently turns thinking on, and going from "max" to a model that stops at "high" silently lowers it; the owner sees the level's label change and nothing else.

The Worker checks that the model is one of the *owner's* signed-in providers' ("no such model") and that the level is one of the seven words ("unknown thinking level"); it does not check that this model takes this level. It then changes what the next request uses, writes the new model to the agent's row, and, for an agent that Pi shows as a session, tells Pi.

It cannot be taken back, only changed again. Nothing is written into the conversation: no marker says "from here on, Sonnet", and answers do not say which model wrote them. The only record is in "Tokens and cost", which lists every model the agent has used.

**"Compact the conversation"** is one press with no confirmation, offered only at rest (the same menu slot holds "Stop it and its agents" while the agent is busy). The Worker starts the summary and answers after at most 1.5 seconds; the summary itself is written by the agent's model and takes as long as it takes.

### While the agent works

**Changing mid-run.** Both pickers stay usable while the agent works (seen in the offline Worker on an agent parked on an approval: the model changed and the row's model followed at once). The change applies "from the next model request on": the request in flight finishes on the old model, the next step of the same run uses the new one. The conversation shows nothing at the seam.

**The figures during a run.** "Context" and "CH" step with each answer the model gives, including the interim ones inside a turn. "Cost so far" lags by up to one list refresh.

**Compaction during a run.** When the context fills during a run the agent summarizes by itself (the threshold is inside the agent harness and was not read). While that is in progress the line under the conversation reads "Making room in its memory…" instead of "Working…", with the same pulsing dot. That line is drawn only while the agent is busy and the newest row is not a step line; a compaction the owner asked for at rest therefore shows no progress line at all (none seen in the offline Worker, sampled twice a second).

### When it ends

**After a change.** The live state arrives with the new model and level and the picker shows those. If the request failed, the picker goes back to the old value and a red notice appears at the end of the conversation with the reason ("no such model", "Can't reach the server."). On a narrow page the pickers are in the bottom sheet and the notice is in the conversation behind it.

**After compaction.** A fold "Earlier conversation, summarized ›" appears in the conversation; opening it shows the summary the model wrote. It stands where the compaction happened in time, which for one asked for at rest is *below the last answer*: the newest thing in the conversation is a line about the "earlier conversation" ([picture](../pictures/sharing/after-compact-marker-at-end-context-dash-offline-1440.png)). Every earlier entry is still there to read. The figures become "–/1M" and "CH –" and the bar empties until the next answer brings a new count. A reset of the context (an entry of kind "reset") shows the same kind of fold titled "New context"; what causes one was not found in the page.

**"Tokens and cost".** Opened from "By model and tool" (wide), the card in the sheet (narrow), the ⋯ menu item (wide, and narrow while the figures have not loaded), the palette, or `/` in the message box. It reads the agent's use once and shows "Loading…" until then:

- "Cost": the models' cost. If the owner has given the Worker a key to read Cloudflare's bills, "Cost" becomes models plus Cloudflare and two more lines follow, "Models" and "Cloudflare".
- "Agents it started": the summed cost of every agent below this one, only when above zero.
- "Tokens": everything sent and received, cached or not. "Read from cache": the share of everything ever sent that the cache held. "Written": output tokens.
- A table "Model | Requests | Tokens | Cached | Cost", largest cost first.
- A table "Tool | Calls | Output, about", largest output first, the output as "228K tokens", estimated at four characters a token.
- "Close".

Seen in the preview at 1440×900 with invented numbers.

Source: `web/chat.tsx` (`picked`, `configure`, `measured`, `figures`, `facts`, `pickers`), `web/model-picker.tsx`, `web/figures.tsx`, `web/figure-text.ts`, `web/agent-usage.tsx`, `web/usage-model.ts`, `web/claude-limit.tsx`, `src/claude-limits.ts`, `src/models.ts`, `src/index.ts` (`/models`, `/limits`, `settings`, `compact`, `usage`), `src/agent.ts` (`configure`, `compact`, `usage`, `NOTHING_TO_COMPACT_MS`), `src/timeline.ts`, `src/timeline-view.ts`, `web/chat-rows.tsx` (the marker), `test/models.test.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Wide: pickers and figures always in view under the message box; thinking is a dropdown; "CH" is shown; the figures open a small panel first. Narrow: one line under the title, cut with "…" when long (at 390 px "84K/1M · $1.27 · Opus …" lost the model's version and the thinking level beside a "+25 −15" changes pill); everything else is in the sheet; thinking is a row of segments; no "CH" on the line; the card goes straight to the dialog. With seven levels the segments' labels break in two ("of/f", "mi/n", "hig/h", "xhig/h") at 390 px: [picture](../pictures/sharing/sheet-seven-thinking-levels-offline-390.png). | Turning or resizing across 860 px moves the controls between footer and sheet; an open model list or sheet closes with its container. |
| The agent's state | Working, at rest, failed, stopped: all the same; the pickers work. Needs you with an approval: the same (seen). Archived: the same; changing the model does not restore the agent. "Compact the conversation" is offered in every state but busy, including archived. | A run starting while the list is open changes nothing in it. A run ending updates the figures. |
| Whose agent | Own: everything. Shared to read or to prompt: no pickers anywhere; the figures and "Tokens and cost" are there, with the *owner's* cost. On a wide page a read-only agent has no message box and so no footer: its figures are reachable only through ⋯ "Tokens and cost". On a wide page a prompt-shared agent shows figures but nowhere the model; on a narrow page the line under the title names it. | If the owner changes the model while a member has the chat open, the member's narrow line follows with the live state. |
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
| The network is lost | The pick shows for as long as the request takes to fail (up to 30 seconds), then goes back to the old value with "Can't reach the server." at the end of the conversation. The pickers are not disabled meanwhile. | Figures freeze at their last values with no sign of being stale. |
| The sign-in runs out | The request fails with "You're signed out."; the page reloads itself to sign in. The pick is lost. | No effect. |
| Second device or tab, or another member | The other device's pickers follow through the live link at once; "Cost so far" follows within a list refresh. Two devices changing at once: the last request wins, and each shows its own pick until its live state arrives. A member cannot change either. | The same. |
| The target changes underneath | Archived, restored, renamed, moved: no effect. The provider signed out elsewhere: the page's model list is read again only after a sign-in change *in this tab*, so a stale list can offer a model the Worker now refuses ("no such model"). | The same. |
| The window changes | See Device. The on-screen keyboard opens only if the owner taps "Search models". | No effect. |

After a failed change the owner is left in the chat with the old value showing and a notice that names no control.

## Interactions with other systems

**Access and sharing.** Changing the model, the thinking level and compacting are the owner's alone; the Worker refuses others with "only its owner can do this". A member's page asks for *its own* list of models, so the context window in a member's figures is found only if the member is signed in to the same provider; otherwise the figure is a bare count with no "of 1M" and an empty bar (read from code, not seen). The dialog shows a member the owner's costs, Cloudflare's included.

**What is kept, and where.** Model and level: the Worker, per agent. The pick in flight: the chat screen's memory. The default for *new* agents is the last pair chosen on the new-agent screen, kept on the device; changing an existing agent's model does not move it. The model list: the page's memory. The limits: the Worker, as last heard from Anthropic.

**Parents and children.** Each agent has its own setting; changing a parent changes no child. "Agents it started" in the dialog is the only place a family's cost is added up, and it leaves out the agent's own "Cost" line above it.

**Archived agents.** All of this works on an archived agent and none of it restores it.

**Offline and reconnection.** See the table. The figures have no "as of".

**Other devices and members.** See the table.

**Notifications and unread.** A change sends nothing. A compaction adds an entry after the run's last one, so the chat's "newest entry" is no longer the entry the suggested replies belong to, and the chat stops offering them until the agent runs again; the list still shows "Yes" and "No" under the row (read from `web/settled.ts` `repliesAt`; not seen, because neither the preview nor the stand-in model produces both a compaction and replies).

**Slack, the command line and Pi.** Slack and the CLI show the model id per agent (`!ls`, `cloud-agents ls`) and the cost; neither shows context. Pi is told the choice for a session it shows. `agents_list` gives agents each other's "model" and "spend".

**Phone and desktop.** The largest difference in this area: on a phone the model, the context and the cost are one truncated line and a sheet away; on a desktop they are always in view. The thinking control is a different widget on each.

**Keyboard and assistive technology.** The wide figures are one button named "Context 8% full, cost $1.27" (no cache share). The narrow line is a button named "About this agent: 84K/1M · $1.27 · Opus 5.5 med". The card in the sheet is one button whose name is the whole of "Tokens and cost by model and tool. Context: 84K of 1M tokens (8%), Read from cache: 93%, Cost so far: $1.27"; to the eye it is a plain grey card with nothing marking it as pressable. The bar is hidden from assistive technology.

## Edge cases

- **Two changes in quick succession.** The page runs one action per chat at a time and silently drops a second one started meanwhile. A second pick made before the first request returns is shown and never sent; when the first returns, the picker shows what the Worker has, which is the first pick. With requests slowed to 3 seconds in the preview: "high" then "low" showed "low" for two seconds and then went back. The same holds if *any* other action of the chat is running (loading earlier messages, a rename, a pin): the pick is shown, never sent, and in that case nothing ever clears it, so the picker shows a model the agent is not using until the owner leaves the chat (read from `web/chat.tsx` `configure` and `web/hooks.ts` `useAction`).
- **The denominator moves, the numerator does not.** Switching from a 1M-token model to a 200K one makes "84K/1M (8%)" into "84K/200K (42%)" at once, though the count is the old model's.
- **Two "cost"s.** "Cost so far" is models only and comes from the list; "Cost" in the dialog adds Cloudflare when that is known, and comes from the agent. They can differ for both reasons.
- **Two "read from cache"s.** In the panel it is the last request; in the dialog it is the agent's whole life. Same words.
- **List price.** Cost is "at the provider's list price", also for an agent that runs on a subscription and costs nothing per token.
- **A conversation that was only partly loaded.** The figures use the newest loaded entry with a count; long conversations load their newest page first, so this is normally right.
- **Compacting an agent that asked something.** See Notifications and unread.

## Open questions and verification

Seen in the preview (1440×900 and 390×844): the footer line, the panel, the model list with the Claude limit block, the thinking list, "Tokens and cost", the narrow line and the sheet, a member's sheet and footer. Seen in the offline Worker (1440×900, and 390×844 for the sheet): 18 real models, a model change on an agent parked on an approval, "This conversation is still too short to compact.", a real compaction with the marker below the last answer and the figures going to "–", the seven-level segment row breaking.

Read only: what triggers an automatic compaction and "Making room in its memory…" (not seen at all); the failure path of a change; the member's missing context window; the suggested replies after compaction; "New context".

Looks wrong:

- A second pick while a request is on its way is shown and dropped; behind another action it is shown, not sent and never cleared.
- Changing the model can change the thinking level without a word.
- Nothing in the conversation records a change of model, and no answer says which model wrote it.
- The bar turns amber at 80 % and red at 95 % and that is all; filling up is otherwise silent until "Making room in its memory…".
- "Earlier conversation, summarized" sits below the newest answer after a compaction by hand, and nothing shows while it is being made.
- "CH" is unexplained on the line; "Read from cache" means two things; "Cost so far" and "Cost" are two numbers.
- On a phone the model's name is cut from the only line that shows it; with seven levels the segments wrap mid-word.
- The limit's reset uses a 24-hour clock ("Tue 20:38") while the conversation uses "8:28 PM" (as rendered in this sandbox's Chrome).
- The Claude limit lives inside the model list and on Usage; an agent's chat says nothing when its owner is at 0 %.
- A member on a wide page cannot see which model a prompt-shared agent runs, and sees no figures at all on a read-only one.
- On `main` (seen at `b918d4b`, not described here) the picker gained a third control, "Speed", a "persistent" thinking level marked "Uses more quota", and the narrow line can end in the speed; the level row on a phone becomes a dropdown for models with "persistent".

Verified against tmustier/cloud-agents commit `503c472`
