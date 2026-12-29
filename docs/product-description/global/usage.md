# The Usage screen

## Summary

Open the menu on a phone, or look below the list on a wide screen, and choose “Usage”, or use the palette. `/usage` keeps two kinds of figure apart and never adds them up. **Bills** is what the reader is charged for a calendar month. **Models** is what is left of each subscription and what the agents used, weighed at the prices of the providers’ APIs, which a subscription doesn’t charge.

Source: `web/agent-list.tsx`, `web/usage.tsx`, `web/usage-bills.tsx`, `web/usage-models.tsx`, `src/control.ts`.

## The simple case

Start on “Bills” and this month. “Loading…” gives way to a total, a column for each day and tables by service, agent, scheduled job and project. Press a day, then a project. The total now names both. Press “With 5 agents it started” to see each of those agents’ own part, or an agent’s name to open its chat. “Models” starts on “7d”.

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

In Bills each month is its own report: up to four, the latest last. In Models “7d”, “14d”, “30d” and “90d” are. A column in Models is made of each provider’s part.

### Ending at once

Rest a finger on the chart to see that day’s amount. Slide across the columns to compare days and lift without changing the selection. With a mouse, hover for the same figures. Press a day to isolate it, a different day to include the period between them, and again to clear. Pressing a selected single day also clears it. Project selection changes the chart as well as the tables. “Show every project” removes that filter.

### Becoming a run

Choosing another month or range clears the previous figures, day span, project and expanded agent list. No agent runs to build the report. Separately, reading the account’s analytics can trigger a cost investigation.

### While the agent works

“Loading…” belongs to the selected range. Switch again and a slow response cannot populate the new selection. A failure offers “Try again”. While a report remains open, the list beside it can change without refreshing the consumption totals.

### When it ends

Without a Cloudflare key, a note directs the reader to Settings → Platform keys → Add key with the choice “Cloudflare costs” (`cloudflare-analytics`) and permission “Account Analytics Read”. Without a GitHub billing key, a row “GitHub Actions and storage” opens to a link that makes one and a field to paste it in. Each subscription has a row to enter its price, which only the owner knows. If something fails to be read, Bills says the total may be too low.

Source: `web/usage.tsx`, `web/hooks.ts`, `src/control.ts`, `src/cloudflare-costs.ts`.

## What each part counts

**Bills: total and columns.** What each day added to the month’s bill. Usage a plan includes adds nothing, so a column starts at the day an allowance ran out. Without a day or project chosen, the total also has the fixed plans: Cloudflare’s own and those whose price was entered.

**Bills: service.** Cloudflare by product, GitHub by product, each provider whose models are paid by key, and the fixed plans. GitHub Actions has its minutes too, and a line says how much of the plan’s allowance is gone.

**Bills: agent.** An agent answers for its sandbox, its Durable Object, and the Workers Builds and GitHub Actions of the commits it pushed. “No agent” is the rest: databases, storage, jobs, scheduled workflows, and pushes made elsewhere or before pushes were noted.

**Models.** Tokens, and what they would cost at the providers’ API prices. Each table gives a row’s share of that and, on a wide page, its tokens and how much came from the cache.

**Project.** An agent's spend goes to the project the agent is in *now*, or its top parent's; "No project" for agents in none; “Account-wide” for Cloudflare costs no agent of the reader's had (the Worker's own requests, jobs, storage, and other members' sandboxes). Moving an agent to another project moves all its past spend with it. Shown only while no project is selected.

**Model.** One row per model that answered, by its display name. This includes models the owner never chose: the judge's small model has its own row (seen in the offline Worker: one message to one agent produced "Claude Opus 5.5 20" and "Claude Haiku 5.5 20").

**Agent.** One row per *family head*: every agent's spend is added to the agent its owner started, named "*name* and *N* agents it started". Only the ten dearest until "Show all *N* agents". An agent no longer in the list shows as its raw id. A child cannot be seen on its own here.

**Subscription limits.** In Models each plan has a bar for its scarcest window, with the others in words. They are not filtered to the selected project or days. Bills uses UTC days, Models those of the installation’s time zone.

Source: `web/usage-model.ts`, `web/plan-limits.tsx`, `src/usage.ts`, `src/cloudflare-costs.ts`.

## How it relates to “At API prices” and “Tokens and cost”

The line under a chat’s message box has no dollars. Pressing it shows “At API prices”: this agent’s lifetime model use. “Tokens and cost” keeps “Models” and “Billed” apart, each with the agents it started on a line of its own. Usage groups those descendants under their family head and limits them to the dates chosen.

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
| Going elsewhere in the page | Everything chosen is lost (view, month or range, day, project, "Show all"). Returning starts at "Bills", this month and "Loading…": the last report is not kept. | The answer is dropped. |
| The agent finishes, asks or fails meanwhile | The list beside it (wide) updates; Usage does not re-read. | No effect. |
| An approval or another agent's question arrives | Wide: the card appears above the list. Narrow: nothing shows; Usage hides the list. | Same. |
| The agent is woken by something else | No effect on screen; its new spend is booked on the Worker. | No effect. |
| Reload | The screen reopens at `/usage` with "Bills", this month, nothing selected. | Same. |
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

**Slack, the command line and Pi.** `!ls`, `!status` and `cloud-agents ls` show each agent's own model use to date, “at API prices”. None has periods, projects or Cloudflare. The agent started for a cost jump is given the address of this screen in its task.

**Phone and desktop.** See Variants. The reasons are width only: "Cached" is dropped to fit three columns at 390 px.

**Keyboard and assistive technology.** The rows of buttons are groups named "Shown" and "Month" or "Days". The columns are a group "By day"; each column is a button whose name is the day, its amount and each provider's part, with pressed state. Tables have proper column and row headers. The legend square has no text of its own. The total is not announced when it changes.

## Edge cases

Moving an agent can reassign earlier spend to today’s project. A 90-day view does not guarantee 90 days of history: “Recorded since” identifies the model ledger’s start and a newly connected Cloudflare account has a limited backfill. A judge model can appear even if the reader never picked it.

## Open questions and verification

Seen at 390 px in the preview: both views, adding a GitHub key and a plan’s price, and unfolding a family. The Slack alert was not tested. What is billed and to whom is covered by test/cloudflare-costs.test.ts, test/github-costs.test.ts and test/pushes.test.ts. See [verdicts](../verdicts/settings.md).

Verified against tmustier/cloud-agents commit `f8ff6e2`.
