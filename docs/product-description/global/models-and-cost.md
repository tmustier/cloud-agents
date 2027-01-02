# The Models and Cost screens

## Summary

Both are in the menu on a phone and below the list on a wide screen, above “Settings”, and in the palette. They keep two kinds of figure apart and never add them up. **Models** (`/settings/models`) has the providers to sign in to, what is left of each subscription, and what the agents used, weighed at the prices of the providers’ APIs, which a subscription doesn’t charge. **Cost** (`/cost`) is what the reader is charged for a calendar month, and the place to have an agent look into it. The old `/usage` opens Cost.

Source: `web/menu.tsx`, `web/models-page.tsx`, `web/usage-models.tsx`, `web/cost.tsx`, `web/usage-bills.tsx`, `web/usage-projects.tsx`, `web/cost-ask.tsx`, `src/cost-sources.ts`, `src/bills.ts`, `src/control.ts`.

## The simple case

On Models, the row of a provider you signed in to has a bar for its week with “Week 76% left” and when that resets under it. Beside it a shorter bar each shows a weekly limit for one model, such as “Fable 38%”, and the 5-hour limit, “5h 67%”. A plan by the month leads with the month, as does one whose month has less left than its week. The leading bar is as long in every row. Once the 5-hour limit or the week is used up, the row says “Back 07:05”. That covers Claude, ChatGPT, Gemini, Grok, OpenCode Go and Radius. Radius counts its plan in dollars, so its card names the plan and says “Month $33.18 left”. When a provider doesn’t answer, its row says “Couldn’t read usage” and keeps the last figure until that window ends. Each row has the logo of whose models it offers, as in the model picker. Open the row and each limit has a bar across the card with its reset, a plan in dollars also what it began with. Below stand when you signed in, how old the figures are, and a row each for “Sign in again”, “Use an API key” and “Sign out”. Below the providers, “Used by your agents” starts on “7d”, and below that “Cache” has how much of what each provider was sent came from its cache, and why the rest of it that had been sent before did not.

Cost starts on this month. It shows the figures last seen on this device at once, then those the Worker has, and says “Updating…” at the top while providers are asked for newer ones. The first time, “Adding up *Month*…” and an outline of the page stand there. Then come a total, a column for each day and tables by project, service, agent, and what no agent had. The project table has what is billed, and beside it what the models would have cost without the subscriptions that cover them. Below the projects, “Not in a project” lists what has none yet by its name, such as a standalone Worker “docs-site”: “Choose project” puts all its cost, past months too, in one. Press a day, a part of a service such as “D1 databases”, or a project. The total and the rest of the page then name and count only that. “Explain”, “Test ideas” and “Cut it” open New thread with a task about what is on screen, written to be changed and sent. Text already in that box stays, with the task after it. Nothing starts until it is sent. Under the services, “Settings” has what happens by itself:

- **Alerts**, once a “Cloudflare costs” key is stored. After each day, when a Cloudflare service cost a multiple of its usual day and at least so much, or the whole account cost more than an amount, an agent looks into it. The choice is whether it fixes what is safe to fix, only reports, or does not start.
- **Idle sandboxes**: how many minutes after an agent’s last command its sandbox stops, how long while a program still waits there, and how long after its owner used it or wrote to its agent. An agent that runs follows a change from its next step, one that rests from its next message. “Test on past days” opens New thread with the task to work out what other times would have cost.

On Models, “Alerts” under “Cache” has the lowest share of cache hits that needs no look, 95% until it is changed, and how many million tokens a provider was sent that day before its rate counts, 100 until changed. Once a provider’s rate of the day is lower, an agent looks into it while the day goes on, and its owner hears of it in Slack. The choice is the same: it fixes what is safe to fix, only reports, or does not start. While the rate stays low there is one look. The next comes on a later day, once the rate was up again and falls.

On Models, “Cache warming” has a switch, “Keep idle threads cached”, which is on until changed, and says why it pays. Claude’s cache lasts an hour and reading it starts the hour anew, so a resting agent’s chat is read once every 55 minutes with a request for a single token, which wakes neither the agent nor its sandbox. That also goes for one that waits inside its work, such as for its owner’s yes to an email. For how many hours that goes on is learned once a day from the pauses of the last 28 days, per project, whether the agent was started by another, and how many messages it got (one, 2 to 5, 6 or more). A project with few pauses of its own goes by all agents of that kind. An archived agent’s cache isn’t renewed, nor is one that turned out to be gone. Below is what it saved in the days shown, less what it cost, and for each project for how long a resting agent’s chat is warmed now (the least and the most of its kinds of agent) and what that saved. Pressed, a project shows its kinds of agent, and how many of each came back in time. Switched off, only the amounts stay.

Press “With 5 agents it started” to see each of those agents’ own part, or an agent’s name to open its chat.

Source: `web/usage-bills.tsx`, `web/cost-ask.tsx`, `web/cost-settings.tsx`, `src/cost-settings.ts`, `src/keep-warm.ts`, `src/keep-warm-jobs.ts`, `src/sandbox-report-tool.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Loading --> Report: range received
    Loading --> Error: failed
    Error --> Loading: another range
    Error --> Report: retry succeeds
    Report --> Loading: new range
    Report --> Selected: press day, service or project
    Selected --> Report: clear selections
    Selected --> Loading: new range
```

### Starting

On Cost each month is its own report: up to four, the latest last. On Models “7d”, “14d”, “30d” and “90d” are. A column on Models is made of each provider’s part.

### Ending at once

Rest a finger on the chart to see that day’s amount. Slide across the columns to compare days and lift without changing the selection. With a mouse, hover for the same figures. Press a day to isolate it, a different day to include the period between them, and again to clear. Pressing a selected single day also clears it. Project selection changes the chart as well as the tables. “Show every project” and “Show every service” remove those filters.

### Becoming a run

Choosing another month or range clears the previous figures, except those of a month already seen since the page was opened, and the day span, project, service and expanded agent list. No agent runs to build the report. Separately, reading the account’s analytics can trigger a cost investigation, and agents’ work one of cache misses.

### While the agent works

“Loading…”, or the outline on Cost, belongs to the selected range. Switch again and a slow response cannot populate the new selection. A failure offers “Try again”. While a report remains open, the list beside it can change without refreshing the consumption totals.

### When it ends

Without a Cloudflare key, a note directs the reader to Settings → Platform keys → Add key with the choice “Cloudflare costs” (`cloudflare-analytics`) and permission “Account Analytics Read”. Without a GitHub billing key, a row “GitHub Actions and storage” opens to a link that makes one and a field to paste it in. Each subscription has a row to enter its price, which only the owner knows. If E2B or Sailbox usage cannot be read, a notice says it is left out or uses the last reading. If Cloudflare or GitHub fails to be read, Cost says the total may be too low.

Source: `web/usage-bills.tsx`, `web/usage-models.tsx`, `web/hooks.ts`, `src/control.ts`, `src/cloudflare-costs.ts`, `src/sailbox-costs.ts`.

## What each part counts

**Cost: total and columns.** What each day added to the month’s bill, including credits where providers report them. Usage a plan includes adds nothing, so a column starts at the day an allowance ran out. Without a day, service or project chosen, the total also has the fixed plans: Cloudflare’s own and those whose price was entered.

**Cost: service.** Cloudflare by product, GitHub by product, E2B and Sailbox metered sandbox usage, each provider whose models are paid by key, and the fixed plans. GitHub Actions has its minutes too, and a line says how much of the plan’s allowance is gone. Sailbox estimates reflect CPU, memory and disk used rather than reserved, and can take a few minutes to appear.

**Cost: agent.** An agent answers for its sandbox (Cloudflare, E2B or Sailbox), its Durable Object, and the Workers Builds and GitHub Actions of the commits it pushed. It also answers for the test copies of cloud-agents it deployed. “No agent” is the rest, which “Not by an agent” lists one by one: Workers with the databases, buckets and objects they use, buckets and databases no Worker uses, scheduled jobs not already in a project, scheduled workflows, builds of pushes made elsewhere or before pushes were noted, and “Deleted Workers”, whose names Cloudflare no longer says.

**Models.** Tokens, and what they would cost at the providers’ API prices. Each table gives a row’s share of that and, on a wide page, its tokens and how much came from the cache.

**Cache misses.** What the request before had already sent and the provider’s cache no longer had, when it is more than 2,000 tokens and 5% of the request. New messages are no miss, nor is the first request of a chat. The price is what reading it cost beyond what the cache would have. Each has one cause, the first that holds: “Chat compacted”, “Model or thinking changed”, “Old pictures left out” to fit a request, “Cache expired in a pause” (an hour for Claude, 30 minutes for OpenAI’s models, 5 minutes for others), “Tools changed”, “Instructions changed”, else “Unexplained”. “Antigravity CLI restarted” is a request of Gemini through Antigravity after its session was opened anew, by a new CLI or after its instructions or tools changed. “Misses” beside a provider is their share of all tokens sent to it on the days since they are recorded, for Antigravity since 3 January 2027. “Cache hits” is what came from the cache of all tokens sent, as “Cached” in the other tables, for every provider. Hits and misses don’t add up to all: the rest was new. The days and project picked above hold here too.

**Cache warming.** What the renewals cost, and what agents saved that went on over an hour after their last request and found their chat in the cache: writing it again less reading it, at API prices. By project for all projects together. Renewals count as use, but not towards the hit rate, which they would flatter.

**Project.** An agent’s spend goes to the project the agent is in *now*, or its top parent’s; “Agents in no project” for agents in none. An agent that another one started in the repository of another project counts for that project, with those it started itself, wherever the list keeps it. What no agent had counts for the project its owner chose, else for the one with its repository or whose name or repository it is named after (“acme-files” for “acme”), else it stands by itself. Scheduled jobs already in a project count there; jobs without a project of their own are grouped together. Moving an agent to another project moves all its past spend with it. “API price” leaves out models paid by key, which are billed. The table is shown only while no project is selected.

**Model.** One row per model that answered, by its display name. This includes models the owner never chose: the judge’s small model has its own row.

**Agent.** One row per *family head*: every agent’s spend is added to the agent its owner started, named “*name* and *N* agents it started”. Only the ten dearest until “Show all *N* agents”. An agent no longer in the list shows as its raw id. A child cannot be seen on its own here.

**Subscription limits.** On Models the row of a provider signed in to with a plan leads with its week or month, and shows limits of single models and of hours beside it. They are not filtered to the selected project or days. An open Models screen or model picker re-checks every minute while visible so expired subscription windows drop out without a reload. Cost uses UTC days, Models those of the installation’s time zone; new model charges land on their UTC billing day without shifting local Models totals.

**Metered sandbox comparison (`sandbox_report`).** Agents also have a read-only `sandbox_report` tool that compares the owner’s Cloudflare, E2B and Sailbox agents over a time window: active turn hours, metered USD, cost per active agent-hour, start and wake times, failures, unfinished attempts and foreground test durations. With `scope: "trial"`, it covers only randomized trial agents, grouped by their original provider assignment (including the cost of any switch to Cloudflare).

Source: `web/usage-model.ts`, `web/usage-misses.tsx`, `web/plan-limits.tsx`, `src/usage.ts`, `src/miss-counter.ts`, `src/cache-misses.ts`, `src/miss-task.ts`, `src/cloudflare-costs.ts`, `src/sandbox-report.ts`, `src/sandbox-report-tool.ts`.

## How it relates to “At API prices” and “Tokens and cost”

The line under a chat’s message box has no dollars. Pressing it shows “At API prices”: this agent’s lifetime model use. “Tokens and cost” keeps “Models” and “Billed” apart, each with the agents it started on a line of its own. These screens group those descendants under their family head and limit them to the dates chosen.

Source: `web/figures.tsx`, `web/agent-usage.tsx`, `web/usage-model.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: the screen replaces the list, has a back arrow (“All threads”) and swipe-back; under 480 px the “Cached” column is hidden in every table; touch a column to see its amount. Wide: beside the list, 760 px wide at most, no back or close control, “Cached” shown, hover shows each column’s amount. | Narrowing a wide window below 860 px keeps the screen and adds the back arrow; below 480 px “Cached” goes. Selections are kept. |
| The agent’s state | No effect on what is shown. A working agent’s figures grow on the Worker but the screen does not re-read. Archived agents are counted and named like any other. | No effect until the page is hidden and shown. |
| Whose agent | Own agents only. An agent shared with the reader (to read or to prompt) is never counted, even though the cost of a run a member prompts goes to the agent’s owner. | No effect. |
| Kind of agent | A child is counted under the agent at the top of its family and cannot be seen alone. An agent on a runner has model cost but no sandbox cost. An agent in no project is under “No project”. The agent the Worker starts by itself when Cloudflare costs jump (“Cloudflare costs on *day*”) is an ordinary agent here. | Moving an agent to another project re-files all its spend within 5 s. |
| Keys held | Tab reaches every button and column; Enter or Space presses. ⌘/Ctrl-click on an agent’s name opens a new tab. Escape does nothing. No shortcut opens either screen; the palette commands do. | No effect. |

## Cancel and interrupt

“Before it becomes a run” is read here as: the screen is open and showing a report. “While the agent works” as: a range has been pressed and its report has not arrived.

| Event | Report on screen | A range’s report on its way |
| --- | --- | --- |
| Stop | No effect: nothing here can be stopped, and stopping an agent does not change its past figures. | No effect; a request for a report cannot be cancelled, only superseded by pressing another range. |
| Sending another message meanwhile | Not possible from this screen (the chat is not on screen at either width). | Same. |
| Going elsewhere in the page | Everything chosen is lost (month or range, day, service, project, “Show all”). Returning starts at this month or “7d”. Cost has its last figures at once; Models says “Loading…”. | The answer is dropped. |
| The agent finishes, asks or fails meanwhile | The list beside it (wide) updates; the screen does not re-read. | No effect. |
| An approval or another agent’s question arrives | Wide: the card appears above the list. Narrow: nothing shows; the screen hides the list. | Same. |
| The agent is woken by something else | No effect on screen; its new spend is booked on the Worker. | No effect. |
| Reload | The screen reopens at its address, on this month or “7d”, with nothing selected. | Same. |
| The page is hidden or closed and shown again | The report and the limits are read again silently; selections are kept. If the day has changed, the columns shift by one and a selected span keeps its dates, so it can now cover a day that is no longer shown. | The pending answer still applies if it arrives. |
| The network is lost | A failed foreground refresh can retain the same period’s last report. | A newly selected range has only its own error and Try again. |
| The sign-in runs out | The next read shows the sign-in notice with “Sign in”; the page also reloads itself when the list notices ([navigation](../foundations/navigation.md#sign-in)). | Same. |
| Second device or tab, or another member | Independent; nothing is shared between tabs. Two members each see only their own agents; both see the same Cloudflare account costs if each stored a key. | Same. |
| The target changes underneath | An agent renamed, moved or archived shows under its new name or project within 5 s. A project removed: its agents fall under “No project”; if that project was the selected one, total and tables go to zero and empty with the heading still “in *id*” (the raw project id replaces the name). | Same. |
| The window changes | See Device. The keyboard never opens here. | Same. |

## Interactions with other systems

**Access and sharing.** Every member, admin or not, has the same screen over their own agents. The role changes nothing here. The Cloudflare part depends on a key stored by that member, under their own keys; an admin’s key does not show Cloudflare costs to others. A member who stores one sees the whole account’s costs, including other members’ sandboxes folded into “Account-wide”.

**What is kept, and where.** The Worker keeps daily model figures, Cloudflare, E2B and Sailbox measurements, and recent subscription limits. Report selections live only on this screen. The device keeps the latest month’s bill without the agents behind it, until the sign-in ends; those tables are an outline until the Worker answers. The Worker asks Cloudflare and GitHub again when its figures are over 15 minutes old, after it has answered with what it has.

**Parents and children.** Always summed into the family head; “and *N* agents it started” counts the agents now in the list under it. The dialog in a chat keeps them apart; these screens cannot.

**Archived agents.** Counted and named as any other. Their names link to their chats.

**Offline and reconnection.** Cost shows the latest month as last seen, under the notice. Models has no stored copy; an offline open shows only the buttons and the notice.

**Other devices and members.** No interaction.

**Notifications and unread.** With a Cloudflare key a daily cost jump can start “Cloudflare costs on *day*” and send a Slack link. Cost mentions the investigation, not its outcome. Opening the report does not mark individual chats read.

**Slack, the command line and Pi.** `!ls`, `!status` and `cloud-agents ls` show each agent’s own model use to date, “at API prices”. None has periods, projects or Cloudflare. The agent started for a cost jump is given the address of this screen in its task.

**Phone and desktop.** See Variants. The reasons are width only: “Cached” is dropped to fit three columns at 390 px.

**Keyboard and assistive technology.** The row of buttons is a group named “Month” or “Days”. The columns are a group “By day”; each column is a button whose name is the day, its amount and each provider’s part, with pressed state. Tables have proper column and row headers. The legend square has no text of its own. The total is not announced when it changes.

## Edge cases

Moving an agent, or choosing another project for a Worker, can reassign earlier spend to today’s project. A 90-day view does not guarantee 90 days of history: “Recorded since” identifies the model ledger’s start and a newly connected Cloudflare account has a limited backfill. A judge model can appear even if the reader never picked it. Without the “Cloudflare deploys” key, databases show by the start of their id and Durable Objects under “Deleted Workers”, as only that login can list what belongs to which Worker. E2B costs are reported when a machine pauses or stops, and Sailbox bills whole minutes, so active sessions lag until settled.
