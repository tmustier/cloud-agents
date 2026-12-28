# The Usage screen

## Summary

Open “Settings and more” in the list and choose “Usage”, or use the palette. `/usage` counts the reader’s agents over a period. Model costs are list prices, not what a subscription charged. With a Cloudflare analytics key it includes the entire Cloudflare account, not just this reader’s agents.

Source: `web/agent-list.tsx`, `web/usage.tsx`, `src/control.ts`.

## The simple case

Start on “Cost” and “7d”. Beneath the two rows of buttons, “Loading…” gives way to a total, seven daily columns and tables. In the phone preview: “$420.26 in the last 7 days”, split into “$376.10 on models” and “$44.16 on Cloudflare”, then “646.5M tokens, 94% read from cache”. These are invented figures. Press a day, then a project. The total now names both. Press an agent to open its chat.

Source: `web/usage.tsx`, `scripts/preview-page.mjs`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Loading --> Report: range received
    Loading --> Error: failed
    Error --> Loading: another range
    Error --> Report: retry succeeds
    Report --> Loading: new range
    Report --> Selected: press day or project
    Selected --> Report: clear selections
    Selected --> Loading: new range
```

### Starting

“7d”, “14d”, “30d” and “90d” request different reports. “Cost” and “Tokens” use the same report. The former shows Cloudflare as a coloured foot on the columns when included. Tokens have no Cloudflare component or coloured legend.

### Ending at once

Rest a finger on the chart to see that day’s amount. Slide across the columns to compare days and lift without changing the selection. With a mouse, hover for the same figures. Press a day to isolate it, a different day to include the period between them, and again to clear. Pressing a selected single day also clears it. Project selection changes the chart as well as the tables. “Show every project” removes that filter. Changing measure keeps both choices.

### Becoming a run

Choosing another range clears the previous figures, day span, project and expanded agent list. It retains the measure. No agent runs to build the report. Separately, reading the account’s analytics can trigger a cost investigation.

### While the agent works

“Loading…” belongs to the selected range. Switch again and a slow response cannot populate the new selection. A failure offers “Try again”. While a report remains open, the list beside it can change without refreshing the consumption totals.

### When it ends

Without a Cloudflare key, [the note](../pictures/current/missing-costs.png) directs the reader to Settings → Platform keys → Add key with the choice “Cloudflare costs” (`cloudflare-analytics`) and permission “Account Analytics Read”. If any dataset fails, the month’s bill estimate is withheld. Other figures can include earlier successful readings. Matching errors share one explanation. Correcting the key makes the next analytics read eligible immediately.

Source: `web/usage.tsx`, `web/hooks.ts`, `src/control.ts`, `src/cloudflare-costs.ts`.

## What each part counts

**Total and columns.** Model cost at list price plus, when there is a Cloudflare part, Cloudflare's cost at list price. The grey line splits it "on models" and "on Cloudflare" only when a Cloudflare part exists. "read from cache" is cache reads over everything sent (input + cache reads + cache writes) and is left out when no tokens were sent. Amounts under half a cent show as "<$0.01"; token counts are compact ("425.6M", "1.8B").

**Project.** An agent's spend goes to the project the agent is in *now*, or its top parent's; "No project" for agents in none; "Account-wide" for Cloudflare costs no agent of the reader's had (the Worker's own requests, jobs, storage, and other members' sandboxes). Moving an agent to another project moves all its past spend with it. Shown only while no project is selected.

**Model.** One row per model that answered, by its display name. This includes models the owner never chose: the judge's small model has its own row (seen in the offline Worker: one message to one agent produced "Claude Opus 5.5 20" and "Claude Haiku 5.5 20").

**Cloudflare.** One row per product, cost only: "Agents' sandboxes", "Durable Objects", "Workers", "Jobs' containers", "Other containers", "R2 storage", "D1 databases", "Workers Builds". Shown only when the selection has any Cloudflare cost.

**Agent.** One row per *family head*: every agent's spend is added to the agent its owner started, named "*name* and *N* agents it started". Only the ten dearest until "Show all *N* agents". An agent no longer in the list shows as its raw id. A child cannot be seen on its own here.

**Subscription limits.** Each available plan gets a heading and a row for each live window, such as “5 hours” and “This week”. These limits and the month-to-date Cloudflare estimate are not filtered to the selected project or date span. Cloudflare uses UTC days, while model days follow the installation’s time zone. The $5 base plan and allowances are included in the estimate, not the daily list prices.

Source: `web/usage-model.ts`, `web/plan-limits.tsx`, `src/usage.ts`, `src/cloudflare-costs.ts`.

## How it relates to “Model cost” and “Tokens and cost”

The chat’s “Model cost” is lifetime model spend for this agent. “Tokens and cost” adds this agent’s Cloudflare costs when known, then lists the agents it started separately. Usage groups those descendants under their family head, limits them to the date selection, and includes account-wide rows that no individual chat owns. The same dollar amount is not expected in all three places.

Source: `web/figures.tsx`, `web/agent-usage.tsx`, `web/usage-model.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: the screen replaces the list, has a back arrow ("All agents") and swipe-back; the two rows of buttons stack; under 480 px the "Cached" column is hidden in every table; touch a column to see its amount. Wide: beside the list, 760 px wide at most, no back or close control, "Cached" shown, hover shows each column's amount. | Narrowing a wide window below 860 px keeps the screen and adds the back arrow; below 480 px "Cached" goes. Selections are kept. |
| The agent's state | No effect on what is shown. A working agent's figures grow on the Worker but the screen does not re-read. Archived agents are counted and named like any other. | No effect until the page is hidden and shown. |
| Whose agent | Own agents only. An agent shared with the reader (to read or to prompt) is never counted, even though the cost of a run a member prompts goes to the agent's owner. | No effect. |
| Kind of agent | A child is counted under the agent at the top of its family and cannot be seen alone. An agent on a runner has model cost but no sandbox cost. An agent in no project is under "No project". The agent the Worker starts by itself when Cloudflare costs jump ("Cloudflare costs on *day*") is an ordinary agent here. | Moving an agent to another project re-files all its spend within 5 s. |
| Keys held | Tab reaches every button and column; Enter or Space presses. ⌘/Ctrl-click on an agent's name opens a new tab. Escape does nothing. No shortcut opens Usage; the palette command does. | No effect. |

## Cancel and interrupt

"Before it becomes a run" is read here as: the screen is open and showing a report. "While the agent works" as: a range has been pressed and its report has not arrived.

| Event | Report on screen | A range's report on its way |
| --- | --- | --- |
| Stop | No effect: nothing here can be stopped, and stopping an agent does not change its past figures. | No effect; a request for a report cannot be cancelled, only superseded by pressing another range. |
| Sending another message meanwhile | Not possible from this screen (the chat is not on screen at either width). | Same. |
| Going elsewhere in the page | Everything chosen is lost (measure, range, day, project, "Show all"). Returning starts at "Cost", "7d" and "Loading…": the last report is not kept. | The answer is dropped. |
| The agent finishes, asks or fails meanwhile | The list beside it (wide) updates; Usage does not re-read. | No effect. |
| An approval or another agent's question arrives | Wide: the card appears above the list. Narrow: nothing shows; Usage hides the list. | Same. |
| The agent is woken by something else | No effect on screen; its new spend is booked on the Worker. | No effect. |
| Reload | The screen reopens at `/usage` with "Cost", "7d", nothing selected. | Same. |
| The page is hidden or closed and shown again | The report and the limits are read again silently; selections are kept. If the day has changed, the columns shift by one and a selected span keeps its dates, so it can now cover a day that is no longer shown. | The pending answer still applies if it arrives. |
| The network is lost | A failed foreground refresh can retain the same period’s last report. | A newly selected range has only its own error and Try again. |
| The sign-in runs out | The next read shows the sign-in notice with "Sign in"; the page also reloads itself when the list notices ([navigation](../foundations/navigation.md#sign-in)). | Same. |
| Second device or tab, or another member | Independent; nothing is shared between tabs. Two members each see only their own agents; both see the same Cloudflare account costs if each stored a key. | Same. |
| The target changes underneath | An agent renamed, moved or archived shows under its new name or project within 5 s. A project removed: its agents fall under "No project"; if that project was the selected one, total and tables go to zero and empty with the heading still "in *id*" (the raw project id replaces the name). | Same. |
| The window changes | See Device. The keyboard never opens here. | Same. |

## Interactions with other systems

**Access and sharing.** Every member, admin or not, has the same screen over their own agents. The role changes nothing here. The Cloudflare part depends on a key stored by that member, under their own keys; an admin's key does not show Cloudflare costs to others. A member who stores one sees the whole account's costs, including other members' sandboxes folded into "Account-wide".

**What is kept, and where.** The Worker keeps daily model figures, Cloudflare measurements and recent subscription limits. Report selections live only on this screen.

**Parents and children.** Always summed into the family head; "and *N* agents it started" counts the agents now in the list under it. The dialog in a chat keeps them apart; Usage cannot.

**Archived agents.** Counted and named as any other. Their names link to their chats.

**Offline and reconnection.** No stored copy; an offline open shows only the buttons and the notice.

**Other devices and members.** No interaction.

**Notifications and unread.** With a Cloudflare key a daily cost jump can start “Cloudflare costs on *day*” and send a Slack link. Usage mentions the investigation, not its outcome. Opening the report does not mark individual chats read.

**Slack, the command line and Pi.** `!ls`, `!status` and `cloud-agents ls` show each agent's own model cost to date. None has periods, projects or Cloudflare. The agent started for a cost jump is given the address of this screen in its task.

**Phone and desktop.** See Variants. The reasons are width only: "Cached" is dropped to fit three columns at 390 px.

**Keyboard and assistive technology.** The two rows of buttons are groups named "Shown" and "Days". The columns are a group "By day"; each column is a button whose name is the day, its amount and Cloudflare's part, with pressed state. Tables have proper column and row headers. The legend square has no text of its own. The total is not announced when it changes.

## Edge cases

Moving an agent can reassign earlier spend to today’s project. A 90-day view does not guarantee 90 days of history: “Recorded since” identifies the model ledger’s start and a newly connected Cloudflare account has a limited backfill. A judge model can appear even if the reader never picked it.

## Open questions and verification

Seen at 390 px in the preview: defaults, total, project and model tables. A deliberately failed 30d read replaced 7d totals with Loading, then Try again. The provider’s actual bill and Slack alert were not tested. Analytics failure grouping and invalidation are covered by test/cloudflare-costs.test.ts. See [verdicts](../verdicts/settings.md).

Verified against tmustier/cloud-agents commit `f8ff6e2`.
