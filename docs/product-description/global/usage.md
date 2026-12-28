# The Usage screen

## Summary

Usage, at `/usage`, shows what all of the reader's agents used over the last 7, 14, 30 or 90 days: one total, a column for each day, and tables by project, by model, by Cloudflare product and by agent. It counts in dollars at the provider's list price ("Cost") or in tokens ("Tokens"). If a Cloudflare analytics key is stored it also shows what the whole Cloudflare account cost and what Cloudflare's bill for the month comes to. If the reader's Claude subscription has answered an agent recently it shows how much of the subscription's 5-hour and weekly limits is left. Nothing on the screen changes anything on the Worker; every control only changes what is shown. It is reached from the bar-chart icon in the list's bar (labelled "Usage") and from the palette command "Usage of all agents".

It is one of three places the product shows cost, and the three give different numbers for the same agent: "Cost so far" in a chat, the "Tokens and cost" dialog of one agent, and this screen. See [how it relates to the chat's figures](#how-it-relates-to-cost-so-far-and-tokens-and-cost).

## The simple case

On a phone the owner presses the bar-chart icon at the top of the list. The screen slides in, headed "Usage" with a back arrow. Two rows of segmented buttons: "Cost | Tokens" and "7d | 14d | 30d | 90d", with "Cost" and "7d" chosen. For a moment the word "Loading…" shows under them. Then:

- a total line: "**$277.70** in the last 7 days", and under it in grey "$247.60 on models, ■ $30.10 on Cloudflare. 425.6M tokens, 94% read from cache" (the small brown square is the legend for the Cloudflare part of each column);
- seven black columns with a brown foot each, and under them "Sun 20 Dec" at the left and "Today" at the right;
- a table "Project | Tokens | Cost" (on a desktop also "Cached"): "weather-app 209.7M $136.06", "No project", "website", "Australia 2026", "Account-wide 0 $0.86". Each name is an underlined link;
- a table "Model | Tokens | Cost": "Claude Opus 5.5 425.6M $247.60";
- a table "Cloudflare | Cost": "Agents' sandboxes $28.13", "Durable Objects $1.33", "Jobs' containers $0.48", "Workers $0.14", "R2 storage $0.03";
- a table "Agent | Tokens | Cost" with the ten dearest: "Offline mode and 5 agents it started 108.5M $70.13" and so on, then a button "Show all 17 agents";
- a small list: "Claude, week: 69% left, resets Tue 20:39", "As of: 4m ago";
- two grey paragraphs: "Recorded since 16 November 2026. An agent’s figures include those of the agents it started. Costs are at list price, which a subscription doesn’t charge." and "Cloudflare’s costs are for the whole account, as its analytics count them, in days of UTC. Read 6m ago. Its bill for this month so far comes to about $23.40: the $5 plan, and what went past the usage the plan includes."

The owner presses a column: the total becomes "$38.98 on Tue 22 Dec…", that column stays black and the others grey out, and every table now counts that day only. They press "weather-app": the Project table is replaced by a button "Show every project", the total reads "$22.86 on Wed 23 Dec in weather-app", and the columns, tables and total count that project only. They press an agent's name and are in its chat.

(Figures are the preview's invented ones, seen at 390×844 and 1440×900.)

Source: `web/usage.tsx`, `web/usage-table.tsx`, `web/claude-limit.tsx`, `web/figure-text.ts`, `scripts/preview-page.mjs` (`usageReport`, `LIMITS`).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> loading : open /usage (nothing read yet)
    loading --> shown : report arrives
    loading --> failed_empty : read fails (notice, nothing else)
    failed_empty --> shown : page shown again, or another range pressed, and the read works
    shown --> stale : another range pressed (old report stays, new button lit)
    stale --> shown : new report arrives (day and project selection, "Show all" forgotten)
    stale --> failed_stale : read fails (notice above the old report, new button still lit)
    failed_stale --> stale : another range pressed
    shown --> shown : Cost/Tokens, a day, a second day, a project, "Show every project", "Show all N agents"
    shown --> shown : page shown again (silent re-read, selection kept)
    shown --> [*] : back, an agent's name, anything in the list
```

Inside *shown* there are three independent selections: the day span (none → one day → a span of days → none), the project (none or one), and whether all agents are listed.

### Starting

Pressing the icon or the palette command moves the page to `/usage`. The screen always opens on "Cost" and "7d": neither is in the address nor remembered. Two requests go out, one for the report of 7 days and one for the Claude limits. Until the report arrives the screen shows the two rows of buttons and "Loading…". The limits block is not announced: it appears when both the report and the limits have arrived, and is absent with no word if there are none.

What is decided at that instant, on the Worker:

- "The last 7 days" are the 7 calendar days ending today in the installation's time zone (`TIME_ZONE`), so "7d" is six full days and today so far.
- Only the reader's own agents are counted. Agents another member shared with the reader are in the list but never in Usage.
- If the reader has stored a key named `cloudflare-analytics`, and the Worker's copy of Cloudflare's figures is older than 15 minutes, the Worker reads Cloudflare's analytics before answering, so the first open after a while is slower. Otherwise the report carries no Cloudflare part.

### Ending at once

Every control on the screen is local and immediate, except the range:

- **"Cost" / "Tokens"** changes the bold total ("425.6M tokens" instead of "$277.70"), swaps which figure sits in the grey line, changes the column heights to tokens, and re-sorts every table by the chosen measure. In "Tokens" the columns lose their brown foot (Cloudflare has no tokens) but the grey line still says "$… on models, ■ $… on Cloudflare" with the brown legend square. The table columns do not change: both "Tokens" and "Cost" always show.
- **A column.** The first press shows that day alone ("on Tue 22 Dec"). A press on a different day then shows the span between the two, whichever order ("from Tue 22 Dec to Fri 25 Dec"). A third press anywhere, or a second press on the same single day, shows all days again. The column heights never change with the day selection; pressed columns are black and the rest grey. Hovering a column (desktop) shows "Tue 22 Dec: $38.98, $4.58 of it Cloudflare"; on a phone that sentence is only the button's accessible name, so a column's amount cannot be read without pressing it.
- **A project's name** narrows total, columns and tables to that project and replaces the Project table with "Show every project". The columns are re-scaled to the project's own dearest day.
- **"Show all *N* agents"** lists every agent instead of ten. There is no way to fold it again short of changing the range.
- **An agent's name** opens its chat (⌘/Ctrl-click opens it in a new tab). The selections are lost; coming back opens Usage at "Cost", "7d", nothing selected.

### Becoming a run

Only a range button sends anything. At the press the button lights at once and a request for that many days goes out. The report on screen stays exactly as it was, total line included, with no sign that it is being replaced: for as long as the request takes, "30d" is lit above "**$277.70** in the last 7 days" ([picture](../pictures/settings/usage-30d-chosen-7d-shown.png), seen with every answer delayed 3 s). When the new report arrives it replaces the old one and the day selection, the project selection and "Show all" are forgotten. Pressing another range meanwhile is fine: an answer to a range that is no longer the chosen one is dropped.

> Technical note: the selections are forgotten because the report is drawn under `key={report.days.length}`, so a report with a different number of days is a new component. A re-read of the same range (page shown again) keeps them.

### While the agent works

No run belongs to this screen, but agents working elsewhere change it. The Worker books what an agent used each time the agent reports its state, so a working agent's cost reaches the ledger during its run. The screen itself re-reads only when the page becomes visible again, comes back online, or is restored by the browser; it does not poll. An owner who leaves Usage open on a desktop sees figures as old as the last time the tab was hidden and shown. The Claude block is the exception in one direction only: every 60 seconds it re-checks whether a window has passed its reset time and drops it, but it does not fetch newer figures.

The names in the Agent table, the "and *N* agents it started" counts, and the project each agent falls under come from the list, which is read every 5 seconds, so a rename, a move to another project or a new child shows within seconds even though the money figures do not move.

### When it ends

Nothing is committed anywhere. Leaving by the back arrow (phone), an agent's name, or anything in the list (desktop; there is no back arrow or close button at 860 px and over) discards "Cost/Tokens", the range and the selections.

If a read fails, a red notice shows between the buttons and the report: "Can't reach the server." (or the Worker's own words, or the sign-in notice with a "Sign in" button). If nothing had been read yet, the notice stands alone, with no retry button; pressing a range button is the only way to ask again short of hiding and showing the page. If a report was on screen, it stays, under the notice, with the newly pressed range still lit: "90d" lit, "Can't reach the server.", "**$1,183.02** in the last 30 days" ([picture](../pictures/settings/usage-unreachable-old-figures.png)). A failed read of the Claude limits shows nothing at all.

Source: `web/usage.tsx` (`Usage`, `Report`, `Days`, `CloudflareNote`), `web/usage-model.ts` (`pressed`, `sharesOf`, `placesOf`), `web/hooks.ts` (`useRead`, `useShown`), `web/claude-limit.tsx`, `src/index.ts` (`/usage-report`, `/limits`), `src/control.ts` (`usageReport`, `#readCloudflare`, `reportAgentState`), `src/usage.ts` (`UsageLedger`); tests `test/usage-model.test.ts`, `test/usage.test.ts`.

## What each part counts

**Total and columns.** Model cost at list price plus, when there is a Cloudflare part, Cloudflare's cost at list price. The grey line splits it "on models" and "on Cloudflare" only when a Cloudflare part exists. "read from cache" is cache reads over everything sent (input + cache reads + cache writes) and is left out when no tokens were sent. Amounts under half a cent show as "<$0.01"; token counts are compact ("425.6M", "1.8B").

**Project.** An agent's spend goes to the project the agent is in *now*, or its top parent's; "No project" for agents in none; "Account-wide" for Cloudflare costs no agent of the reader's had (the Worker's own requests, jobs, storage, and other members' sandboxes). Moving an agent to another project moves all its past spend with it. Shown only while no project is selected.

**Model.** One row per model that answered, by its display name. This includes models the owner never chose: the judge's small model has its own row (seen in the offline Worker: one message to one agent produced "Claude Opus 5.5 20" and "Claude Haiku 5.5 20").

**Cloudflare.** One row per product, cost only: "Agents' sandboxes", "Durable Objects", "Workers", "Jobs' containers", "Other containers", "R2 storage", "D1 databases", "Workers Builds". Shown only when the selection has any Cloudflare cost.

**Agent.** One row per *family head*: every agent's spend is added to the agent its owner started, named "*name* and *N* agents it started". Only the ten dearest until "Show all *N* agents". An agent no longer in the list shows as its raw id. A child cannot be seen on its own here.

**Claude limits.** "Claude, 5 hours" and "Claude, week", each "*N*% left, resets 14:30" (or "resets Tue 20:39" for the week), then "As of: 4m ago" or "As of: now". They are what Anthropic's last answer to any of the reader's agents said, so "as of" can be hours old; a window whose reset time has passed is dropped (nothing can be known about the new one until a model answers); the whole block is absent when no window is left, when the reader uses an API key, and after signing out of or replacing the Claude sign-in. The percentage is not affected by the range, day or project selection, although it sits between the tables and the notes.

**The notes.** "Recorded since *date*" is when this installation began keeping the ledger; what agents used before it is in no row. Without a Cloudflare key the last paragraph is "Cloudflare’s costs are left out until Control has a key to read them; the README says how." With one it says when the figures were read and what the month's bill comes to, and a further paragraph "Some figures could not be read: …" when any dataset failed.

> Technical note: Cloudflare's figures are kept per day of UTC and models' per day of the installation's time zone, and both go into the same column. Cloudflare's "bill for this month" is computed by the Worker from list prices and the Workers Paid plan's allowances as they were on the day the code was written (`METERS`, `PLAN = 5` in `src/cloudflare-costs.ts`); it is not read from Cloudflare's billing. Cloudflare's analytics reach back 30 days at most, so in "90d" the first 60 columns have models only.

Source: `web/usage.tsx`, `web/usage-model.ts`, `src/usage.ts`, `src/cloudflare-costs.ts` (`CloudflareLedger.report`, `rowOf`, `monthCharge`, `REACH_DAYS`), `src/claude-limits.ts`, `src/control.ts` (`#keepLimits`, `#forgetLimits`).

## How it relates to "Cost so far" and "Tokens and cost"

| Where | Label | What it counts |
| --- | --- | --- |
| Under the message box (desktop), in the bottom sheet (phone) | "Cost so far" | This agent's own model cost since it was created. No children, no Cloudflare. |
| The dialog that figure opens | "Tokens and cost": "Cost", and with a Cloudflare key "Models" and "Cloudflare"; "Agents it started" | This agent since it was created: "Cost" is models plus its own Cloudflare cost; children are a separate line. Also requests per model and tool output, which Usage has not. |
| Usage, Agent table | "Cost" | The family head plus every agent below it, models plus Cloudflare, only within the chosen days, only since "Recorded since". |

So one agent can show $1.27 under its message box, a different "Cost" in its dialog, and a third figure in Usage, with nothing on any of the three saying which it is. The dialog and Usage share the table component; the chat's figures are described in [chat/model-context-cost.md](../chat/model-context-cost.md). Slack (`!ls`, `!status`) and the CLI print the first figure to four decimals.

Source: `web/figures.tsx`, `web/agent-usage.tsx`, `web/chat.tsx` (`spent: agent?.usageCost`), `src/agent.ts` (`usage`), `src/control.ts` (`cloudflareSpentOf`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: the screen replaces the list, has a back arrow ("All agents") and swipe-back; the two rows of buttons stack; under 480 px the "Cached" column is hidden in every table; a column's amount has no visible form. Wide: beside the list, 760 px wide at most, no back or close control, "Cached" shown, hover shows each column's amount. | Narrowing a wide window below 860 px keeps the screen and adds the back arrow; below 480 px "Cached" goes. Selections are kept. |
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
| The network is lost | Nothing shows until something asks: the report stays with no "last read" time. On the next read, the notice "Can't reach the server." above the old report. Coming back online re-reads. | The notice appears above the old report; the pressed range stays lit over the old range's figures. |
| The sign-in runs out | The next read shows the sign-in notice with "Sign in"; the page also reloads itself when the list notices ([navigation](../foundations/navigation.md#sign-in)). | Same. |
| Second device or tab, or another member | Independent; nothing is shared between tabs. Two members each see only their own agents; both see the same Cloudflare account costs if each stored a key. | Same. |
| The target changes underneath | An agent renamed, moved or archived shows under its new name or project within 5 s. A project removed: its agents fall under "No project"; if that project was the selected one, total and tables go to zero and empty with the heading still "in *id*" (the raw project id replaces the name). | Same. |
| The window changes | See Device. The keyboard never opens here. | Same. |

## Interactions with other systems

**Access and sharing.** Every member, admin or not, has the same screen over their own agents. The role changes nothing here. The Cloudflare part depends on a key stored by that member, under their own keys; an admin's key does not show Cloudflare costs to others. A member who stores one sees the whole account's costs, including other members' sandboxes folded into "Account-wide".

**What is kept, and where.** On the Worker: the ledger of use per day, agent and model since "Recorded since"; a copy of Cloudflare's daily readings (30 days back at most, the last 2 days re-read each time because Cloudflare's counts still grow); the last Claude limits per member. In the tab: nothing. On the device: nothing. Measure, range and selections live only while the screen is mounted.

**Parents and children.** Always summed into the family head; "and *N* agents it started" counts the agents now in the list under it. The dialog in a chat keeps them apart; Usage cannot.

**Archived agents.** Counted and named as any other. Their names link to their chats.

**Offline and reconnection.** No stored copy; an offline open shows only the buttons and the notice.

**Other devices and members.** No interaction.

**Notifications and unread.** None from this screen. Separately, with a Cloudflare key stored, the Worker checks once a day whether yesterday's Cloudflare cost "jumped" (a product at three times its 7-day median and at least $3, or the whole day at $10 or more, the latter at most once a week), and if so starts an agent named "Cloudflare costs on *day*" and tells the owner in Slack with a link. That agent appears in the list like one the owner started. Nothing on the Usage screen says that this happened or will.

**Slack, the command line and Pi.** `!ls`, `!status` and `cloud-agents ls` show each agent's own model cost to date. None has periods, projects or Cloudflare. The agent started for a cost jump is given the address of this screen in its task.

**Phone and desktop.** See Variants. The reasons are width only: "Cached" is dropped to fit three columns at 390 px.

**Keyboard and assistive technology.** The two rows of buttons are groups named "Shown" and "Days". The columns are a group "By day"; each column is a button whose name is the day, its amount and Cloudflare's part, with pressed state. Tables have proper column and row headers. The legend square has no text of its own. The total is not announced when it changes.

## Edge cases

- **No use yet.** "**$0.00** in the last 7 days", "0 tokens", seven columns of no height (still seven pressable buttons with nothing to see), no tables, the notes. Seen on a fresh offline Worker ([picture](../pictures/settings/usage-empty-offline-phone.png)).
- **A wrong or under-scoped Cloudflare key.** The screen says "Read now ago. Its bill for this month so far comes to about $5.00: the $5 plan…" although nothing was read, followed by "Some figures could not be read:" and the same reason ten times, once per dataset ("Durable Objects: Cloudflare's answer has no account; the token may be for another one; Containers: …"). Seen in the offline Worker with a made-up key ([picture](../pictures/settings/usage-cloudflare-problem-phone.png)). After the key is corrected the Worker does not ask Cloudflare again until its last attempt is 15 minutes old, so the problem text outlives the fix (read from `#readCloudflare`; not waited for).
- **A span that begins before "Recorded since".** Days before recording began are empty columns; nothing marks where recording starts on the chart.
- **An agent created before recording began.** Its first report after the ledger existed is taken as its starting point, so what it had used before is in no day.
- **An agent with Cloudflare cost only on a day** shows "0" tokens and a cost.
- **"Today"** is written under the last column, whose own label is its date ("Sat 26 Dec"); the first column's date is written out. For Cloudflare the last column is today in UTC, for models today in the installation's zone.
- **The judge's spend from before the ledger kept models apart** is booked once to a stand-in model and to no day, so an agent's dialog total can exceed the sum of its days.
- **The request accepts 1 to 999 days**; the screen offers four.

## Open questions and verification

Seen in the preview (invented figures) at 390×844 and 1440×900: the whole screen at both sizes; "Cost"/"Tokens"; one day, a span, back to all; a project and "Show every project"; the selection being forgotten on a change of range; "Cached" hidden at 390 and shown at 1440; the 760 px column on a desktop with no back control. With `PREVIEW_SLOW_MS=3000`: "Loading…", and the old report under a newly lit range. With the preview server stopped: the notice above the old report, and the notice alone on a fresh open.

Seen in the offline Worker at 390×844: the empty screen with no key; two model rows from one message (the judge's); the note and the problem paragraph with a made-up `cloudflare-analytics` key.

Read only: the Claude 5-hour window (the preview has only the weekly one), the 60-second tick, the midnight shift of columns, a removed project while selected, the cost-jump agent, a member's view of the Cloudflare part, the 15-minute wait after correcting a key.

Could not see: real Cloudflare figures, a real subscription's limits, 90 days of real data.

`main` was at ten commits past `503c472` when this was written; none touched the files of this screen.

Looks wrong:

- Three different "cost of this agent" figures under near-identical labels in three places ("Cost so far", "Cost" in the dialog, "Cost" in Usage), none saying what it includes.
- A newly pressed range is lit above the previous range's figures with no loading sign, and stays lit over them after a failure.
- Changing the range forgets the day and project selection; changing Cost/Tokens does not.
- "Read now ago." And a bill "of about $5.00" stated when no figure could be read.
- The same failure reason printed ten times in one paragraph.
- "…until Control has a key to read them; the README says how": two words of the implementation ("Control", "the README") shown to someone who may be on a phone, with no link, and no mention that the key is added on the Settings screen under "Add a key" with the exact name `cloudflare-analytics`.
- The brown legend square remains in "Tokens", where no column has brown in it.
- A column's amount is invisible on a phone.
- A project's past spend follows the agent when it is moved; "Account-wide" silently includes other members' sandboxes.
- The judge's model appears as a model the owner uses, with no explanation.
- The Claude limits sit inside the report, between the Agent table and the notes, though no selection affects them; they are absent without a word when unknown, so the owner cannot tell "no subscription", "not asked lately" and "failed to load" apart.
- Desktop has no way to close the screen other than opening something else; nothing marks the bar-chart icon as the open screen.
- Nothing re-reads while the screen stays visible, and nothing says how old the model figures are (only Cloudflare's "Read … ago" and the limits' "As of").
- The Worker starts an agent by itself over Cloudflare costs; the screen that shows those costs says nothing of the thresholds or of the agent.

Verified against tmustier/cloud-agents commit `503c472`
