# The list of agents

## Summary

The list is the page's home: on a narrow page it is the whole first screen, on a wide page it is a 300 px column that stays on the left of everything else. It is headed "Agents" and shows, from the top: a bar of buttons; approval cards for agents other than the open one ([chat/approvals.md](../chat/approvals.md)); on a wide page a "Search" field; up to three filters with counts ("Needs you 6", "Unread 4", "Working 1"); a red notice if the last read failed; then *groups* of rows. A row stands for an agent together with every agent it started (a *family*, see [child-agents.md](child-agents.md)), and carries one *mark* for the whole family and a name, time, signs and status line for the head agent alone.

The list is where the owner decides what to open next. It answers three questions with three different mechanisms that do not agree with one another: "what needs me" (the mark, the order inside a group, the "Needs you" filter), "where does this belong" (the groups), and "what can I forget" (the fold "2 done · 1 quiet", "Archive done", the "Archived" group). This document owns groups, order, the row, the mark, filters, folds, the *held* row, the resting fold, "Archive done" as it appears here, and the list's loading, empty and error states. Swipes on a row are in [row-swipes.md](row-swipes.md); "Yes" and "No" under a row are in [answers-from-the-list.md](answers-from-the-list.md); every other way to archive is in [chat/archiving.md](../chat/archiving.md).

## The simple case

The owner opens the page on a phone. Under "Agents" are three pills, "Needs you 6", "Unread 4", "Working 1", and then:

- "Pinned ⌄" with one row, "Notes on the launch", "3d", grey line "Added the two dates you gave".
- "weather-app ⌄" with six rows. The first three have an amber "?" at the left; two of those names are bold. The fourth has a red "!" and a red line "Failed: The model's provider is overloaded". The fifth has a blue dot and a bold name, "Dark mode for the charts", "2h", "PR 38 released · Merged, checks green". The sixth has no mark, an eye beside "3h", and "PR 41 open · Opened a pull request, waits for its checks".
- "No project ⌄", "website ⌄", "Australia 2026 ⌄", "Shared with you ⌄", and at the bottom "Archived 1 ›", folded.

They tap "Dark mode for the charts". The chat slides in; the end of the conversation is on screen, so the agent is marked seen. They go back. The row is no longer in the group's rows: the group now ends with a line "› 1 done" and, at its right, "Archive done". They press "Archive done". The line disappears and "Archived" reads "2".

(Seen in the preview at 390×844, except that the row was marked read there with a swipe rather than by opening it.)

## The interaction, event by event

The list has no run of its own. The five phases below are those of the three things an owner does to the list itself: pressing a filter, folding or unfolding, and pressing "Archive done". Opening a row is described under "Starting" because it is the list's main exit.

```mermaid
stateDiagram-v2
    state "nothing read yet: 'Loading…'" as loading
    state "no agents: 'No agents yet. Start one with +.'" as empty
    state "groups showing" as shown
    state "one filter pressed" as filtered
    state "filter pressed, nothing passes (blank)" as blank
    state "old rows + red notice" as stale
    state "'Archive done' in flight (button disabled)" as sweeping

    [*] --> loading : a new tab
    [*] --> shown : a reload (the tab kept the last list)
    loading --> shown : first read returns
    loading --> empty : first read returns no agents
    loading --> stale : first read fails (notice, no rows)
    shown --> shown : every 5 s, on return, after an action (rows move, counts change)
    shown --> stale : a read fails
    stale --> shown : a read succeeds
    shown --> filtered : press a filter
    filtered --> shown : press it again, or reload
    filtered --> filtered : press another filter
    filtered --> blank : the last passing family stops passing
    blank --> filtered : a family passes again
    blank --> shown : press the filter again
    shown --> sweeping : press "Archive done"
    sweeping --> shown : every done family archived, list read again
    sweeping --> shown : one request fails (notice under the fold line; those before it stay archived)
```

### Starting

**What is on screen before anything is pressed.** Each time the list is read (every 5 seconds while the page is visible, see [navigation](../foundations/navigation.md#staying-up-to-date)) the page rebuilds everything from the rows the Worker returned: groups, the order of groups, the order of rows, marks, counts, and what is folded as resting. Nothing about the layout is stored except which folds are open.

**Groups, top to bottom.**

| Group | Heading | Holds | Has a "+" | Has a resting fold | Starts folded |
| --- | --- | --- | --- | --- | --- |
| Pinned | "Pinned" | own families in which any member is pinned, whatever their project | no | no | no |
| one per project | the project's name | own unpinned families whose head agent is in that project | "New agent in *name*" | yes | no |
| no project | "No project" | own unpinned families whose head is in none | "New agent in no project" | yes | no |
| shared | "Shared with you" | other members' families the reader may open | no | yes | no |
| archived | "Archived" | archived agents, as families among themselves | no | no | yes |

A group with nothing in it is not shown. There is no heading for an empty project, so a project just created in Settings is invisible in the list until an agent is in it.

**Order of groups.** "Pinned" is first, "Shared with you" and "Archived" are last. Between them the project groups, *including "No project"*, are ordered by the family whose head agent the owner wrote to most recently (or, never written to, was created most recently). "No project" is therefore not a fixed last group: in the preview it sits second of four, between "weather-app" and "website". Writing to any agent can move its whole group to the top at the next read.

**Order of rows in a group.** Four bands, by the family's mark: needs you and failed together; then unread; then working; then everything else. Inside a band, the family whose head agent the owner wrote to most recently comes first; never written to counts as when it was created. What the agent did most recently does not move it. Ties fall back to most recent activity of any member. In "Archived" the order is most recent activity only. The bands do not follow the mark's own priority (the mark ranks working above unread; the order ranks unread above working; see [agent-states](../foundations/agent-states.md#the-mark-what-the-list-shows-for-a-family)).

**The row.** One link per agent, 48 px tall at least on a narrow page and 38 px on a wide one, in a grid: mark (18 px), name, state at the right, and under them a status line.

| Part | Shows | About |
| --- | --- | --- |
| Mark | amber disc with "?", red disc with "!", a turning green ring, a blue dot, a green tick, or empty space | the whole family |
| Name | the agent's name, one line, cut with "…"; bold when the head agent is unread | the head agent |
| Signs | a calendar ("has a schedule") and an eye ("watching for news"), in that order, before the time | the head agent; **not shown while it is working** |
| Time | "now" (under a minute), "5m", "3h", "2d" (days never become weeks: "30d"); nothing while the head is working | when the head agent last did something |
| Status line | up to three parts joined by " · ": the owner's name (shared agents only), the landing label ("PR 12 open", in the text colour), then the line | the first and third about the head; the landing label about the family |

The line itself is "Waits for your approval" when an approval waits; "Failed: *reason*" (or "Failed") when the run state is `failed`; otherwise the agent's current step while working or the judge's account of the last run at rest ([glossary](../glossary.md), *status line*). It is grey; in the text colour when the head needs you with a question or an approval; red when the head needs you with a failure. A row with no line at all (a stopped agent, the minute after a run ends, an agent that never ran) is a single line of name and time. Hovering shows the whole line as a tooltip; on a phone there is no way to read a line that was cut.

The landing labels, exactly: "Not pushed", "*N* branches not pushed", "On *branch*, not merged", "PR *n* not on the main branch", "*N* branches not merged", "PR *n* open", "*N* PRs open", "PR *n* closed", "*N* PRs closed", "Merged", "Merged, not released", "PR *n* merged", "PR *n* merged, not released", "Released", "PR *n* released". While any branch of the family is still on its way, the label is about the least advanced ones; once all are *over*, about the furthest.

Under a row there can be two more things that are not part of the link: "Yes"/"No" buttons ([answers-from-the-list.md](answers-from-the-list.md)) and the "*N* agents" fold ([child-agents.md](child-agents.md)).

**The filters.** A pill is shown only while its count is above zero, or while it is the one pressed. The count is the number of *families* (rows at the top level, resting ones included, archived ones not) in which any member: needs you in any of the three ways ("Needs you"); is unread ("Unread"); is `running` ("Working"). A family can be counted by all three. Other members' shared agents can only ever count towards "Working".

**The bar.** Narrow: a magnifier ("Search"), a bell ("Notifications", [global/notifications.md](../global/notifications.md)), bars ("Usage"), a cog ("Settings"); the "+" is a round 56 px button floating at the bottom right. Wide: bell, bars, cog, "+" (tooltip "New agent. Drag it onto a project to start one there."); search is the "Search" field with "⌘ K" / "Ctrl K" under the approval cards. Both "+" buttons can be dragged onto a project's group ([start/new-agent.md](../start/new-agent.md)).

**Opening a row.** A tap or click goes to `/a/<id>`. On a wide page with an agent already open it replaces the history entry; otherwise it adds one. ⌘- or Ctrl-click opens a new tab. The page notes the place the row had at that instant (its band) so it can be *held*.

Source: `web/agent-list.tsx` (`AgentList`, `Group`, `Rows`, `Row`, `State`, `lineOf`, `ago`, `Filters`, `passes`, `HEADINGS`, `FOLDED`), `clients/pi-roam/agent-groups.ts` (`groupsOf`, `PLACES`, `placeOf`, `lastAsked`, `signOf`), `clients/pi-roam/agent-tree.ts` (`treeOf`, `lastActive`), `clients/pi-roam/agent-landing.ts`, `web/page.css` (`.list a`, `.line[data-kind]`, `.sign`), `clients/pi-roam/test/agent-groups.test.ts`. Seen in the preview at 390×844 and 1440×900.

### Ending at once

Everything about filters and folds is local and immediate; none of it reaches the Worker.

- **Pressing a filter** shows only the groups that have a passing family, each with only its passing families; resting families are mixed back in after the others with no fold line; "Archived" is hidden; "Archive done" is gone. Pressing it again shows everything. Pressing another switches. The filter lives in the page's memory: a reload, or opening the page from a notification, shows the unfiltered list.
- **Pressing a group's heading** folds it to one line: the marks that its unfolded rows would show (only "?", "!", the ring and the blue dot, each once, in that order; never the tick), the heading, a count of its families (resting ones included) and "›". Unfolded, the heading shows no marks and no count. The choice is kept on the device per group.
- **Pressing "› 2 done · 1 quiet"** shows the resting families under the line, ticks at the left of the done ones. The choice is kept on the device per group.
- **Pressing "› 5 agents · 1 working · 1 for you"** shows the children. Kept on the device per parent.

A filter does not unfold a folded group. With "Working" pressed and "weather-app" folded, the entire list is one line, "? weather-app 1 ›" (seen; [picture](../pictures/list/phone-working-filter-folded-group-only-heading.png)).

### Becoming a run

Only "Archive done" leaves the page. It appears at the right of a resting fold line that counts at least one done family, in project groups and "Shared with you" only. One press, with no confirmation and no arming, sends one archive request per done family of that group, one after another, with the button disabled; then the list is read again. Quiet families in the same fold are not touched. What archiving does to each family (ends watches and schedules for good, closes portals, marks seen) is in [chat/archiving.md](../chat/archiving.md).

> Technical note: "done" here is the fold's own test, the family's mark being the tick. The open agent is never in a fold (see *held* below), so "Archive done" pressed while a done agent is open archives the others and leaves that one.

### While the agent works

The list keeps itself current by reading; nothing in it is live. What changes without the owner doing anything:

- A row's mark, line and time change at the next read, up to 5 seconds after the fact. The open agent's own row is no faster: the chat can say "Working…" while its row still shows the last run's line and a time.
- Rows change band and so jump up or down the group. Groups change order. A family that becomes done drops into the fold at the end of its group; one that has been quiet for 3 days drops into it on the minute (the page re-sorts by its own clock every 60 seconds even if nothing was read).
- Counts in the filters change; a pill appears or disappears, shifting the others sideways.
- With a filter pressed, a family that stops passing vanishes at the next read, and one that starts passing appears.
- Times ("2m") advance when the list is redrawn, which the 60-second tick guarantees.

**The held row.** The open agent's family is treated specially for as long as it is open: its band is never lower than the band it had when it was opened, and it is never folded as resting. So an unread agent that the owner opens stays in the unread band although opening it made it read. News can still move it up. The hold is taken once, when the agent is opened, from the list as it was then; it applies only when the open agent is the head of a family (opening a child holds nothing); and it ends the moment another agent, or no agent, is open, at which point the row goes to where its state puts it.

The second half of the rule has a visible side effect: a family that *was* in the resting fold leaves the fold when its head is opened. In the preview at 1440×900, opening "Typos on the about page" from under "2 done" moved it up into the group's rows with its tick, and the line changed to "1 done" ([picture](../pictures/list/wide-open-done-row-leaves-fold.png)). Selecting something else put it back.

### When it ends

- After "Archive done": the families are under "Archived" (folded; its count rises), the fold line shows what is left ("1 quiet") or disappears. Nothing offers to undo; each family can be restored one at a time from "Archived" ([row-swipes.md](row-swipes.md), [chat/archiving.md](../chat/archiving.md)).
- If a request fails part-way, the families before it are archived, the rest are not, a red notice shows under the fold line ("Can't reach the server.", or the Worker's "still running: *names*"), and the list is *not* read again by the action; it catches up at the next 5-second read.
- A filter has no end; it stays pressed until pressed again or the page reloads, including when its count reaches 0. Then the list under the pills is blank: no words, no groups ([picture](../pictures/list/phone-filter-with-nothing-is-blank.png)).

Source: `web/agent-list.tsx` (`Filters`, `useFold`, `Resting`, `Started`, `useHeld`, `useGroups`), `clients/pi-roam/agent-groups.ts` (`hold`, `placeOf`, `isResting`, `QUIET_MS`), `web/hooks.ts` (`useAgents`, `useAction`, `LIST_MS`). Seen in the preview at both sizes; the part-way failure was read, and seen only as the notice with the server stopped.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: the list is the whole screen and is hidden while any other screen shows; rows are 48 px; magnifier in the bar; floating "+"; each group's "+" is always visible on a device without hover. Wide: a fixed 300 px column, always visible, the open row shaded; rows are 38 px; "Search" field; "+" in the bar; each group's "+" appears only on hover or focus. At 300 px most status lines are cut ("PR 12 open · Asks whether to merg…"). | Crossing 860 px keeps filter, folds, scroll position and a swiped row as they are. |
| The agent's state | Working: ring, no time, no signs, current step as the line. At rest: time and signs; mark from unread, done, or none. Needs you: "?" or "!", line in the text colour or red. Waits for an approval: "?", "Waits for your approval", time shown, not counted as "Working". Stopped: no mark, usually no line; nothing says "stopped". Archived: only under "Archived". | A change shows at the next read. The row may jump to another band, into or out of the resting fold, or to "Archived". |
| Whose agent | Own: everything above. Shared to read or to prompt: under "Shared with you", the owner's display name first in the line, never bold, never "?", "!" or a blue dot, no "Yes"/"No", no swipes that do anything. A shared family can still show the ring, the tick, and rest as done or quiet. | If sharing is withdrawn the row disappears at the next read; if it was open, the chat fails. |
| Kind of agent | Started by an agent: not a row of its own while its parent is in the same list; inside the parent's fold, indented, on one line. Runner or sandbox: no difference in the list. In a project: under that project's group; in none: under "No project". | Moving the head agent to another project moves the family's row at the next read. A child whose parent is archived (or the reverse) becomes a top-level row. |
| Keys held | ⌘ or Ctrl with a click on a row lets the browser open it in a new tab. Tab reaches, in order, each heading, each "+", each row, "Yes"/"No", the "*N* agents" line, the fold line, "Archive done". Enter or Space presses. | No effect. |

## Cancel and interrupt

The list's own actions are a filter press, a fold press and "Archive done". "Before it becomes a run" is: filter or fold pressed, or "Archive done" pressed and its requests not yet answered. "While the agent works" is: the list on screen while agents in it run.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | There is no Stop in the list. "Archive done" cannot be cancelled once pressed; the requests already sent complete. | An agent cannot be stopped from the list, by button or swipe. The owner opens it. After a stop the row loses its mark and its line at the next read. |
| Sending another message meanwhile | The only message the list sends is "Yes"/"No". Sending one while "Archive done" runs is independent (each has its own in-flight state). | A message written to a head agent moves its row to the top of its band, and its group above the other project groups, at the next read. |
| Going elsewhere in the page | Narrow: the list is hidden but stays mounted; a filter, open folds and the scroll position are as left when the owner comes back. "Archive done" in flight completes. Wide: the list never leaves. | Opening an agent holds its row; leaving it releases the row, which may jump or fold at that moment. |
| The agent finishes, asks or fails | "Archive done" acts on what the page last read. If a done family became busy in the meantime, the Worker refuses that one with "still running: *names*", the sweep stops there with that notice, and the families after it in the fold are not archived. | The row changes mark, line and band at the next read; a "?" row gets "Yes"/"No" if those are the replies. Under the finger this is a row moving up to 5 seconds after the fact, with no animation. |
| An approval or another agent's question arrives | A card appears above the search and filters and pushes every row down by its height (about 190 px on a phone, 240 px on a wide page with the text wrapped). | The same; the asking row also turns "?" with "Waits for your approval" and goes to the first band. |
| The agent is woken by something else | No effect on a filter or fold. A done family that is woken is no longer done; if "Archive done" reaches it while it runs, see above. | The row turns to the ring, loses its time and signs, and shows the step. A resting family leaves the fold by itself; the count in the fold line drops. |
| Reload | Filter gone. Folds as kept on the device. Scroll at the top. An "Archive done" in flight: the requests already sent complete; the rest never go; nothing says so. | The list shows at once as this tab last read it, then is corrected by the first read. |
| The page is hidden or closed and shown again | The list is not read while hidden. On return it is read at once; several minutes of changes land in one redraw, and resting folds are recomputed against the present time. | The same. |
| The network is lost | A fold or filter still works (they are local). "Archive done" fails at the first request with "Can't reach the server." under the fold line. | The rows stay as last read, with a red "Can't reach the server." between the filters and the first group for as long as reads fail ([picture](../pictures/list/phone-server-unreachable.png)). Times keep advancing, so the stale list looks alive. Nothing says how old it is. |
| The sign-in runs out | "Archive done" fails with the sign-in notice. | The read fails as signed out: the kept list is forgotten and the page reloads itself, unless a field has focus ([navigation](../foundations/navigation.md#sign-in)). |
| Second device or tab | Filters are per page. Folds are per device but each group reads its stored fold only when it first appears, so a fold changed in one tab shows in another only after that tab reloads. "Archive done" pressed in two tabs: the second finds the families already archived; archiving twice is harmless. | Both read the same rows; each lags by its own 5 seconds. Seeing an agent on one device clears its bold name on the other at its next read. |
| The target changes underneath | A family archived elsewhere drops out of the fold; if "Archive done" was already disabled-in-flight it archives it again, harmlessly. A project renamed changes the heading; the fold stays as it was (it is keyed by the project's id). A project deleted: its families appear under "No project", whose fold state is separate. | Renamed: the name changes. Moved: the row changes group. Archived by itself or by time: the row goes to "Archived". Restored: back to its group. Stopped by its parent: the child's row loses mark and line. |
| The window changes | No effect. | No effect, apart from the line being cut differently. The floating "+" covers the right end of whichever row is under it, including that row's time and signs ([picture](../pictures/list/phone-list-top-plus-covers-row.png)). |

## Interactions with other systems

**Access and sharing.** The reader's own agents and, in one group, every agent another member shares with the workspace. A shared row is stripped of everything private to its owner (unread, needs you, replies, pin, when it was last written to, when it was last seen), so in "Shared with you" the order is by creation and "quiet" counts only from the agent's own last activity. Archived agents of other members are not sent at all.

**What is kept, and where.** On the Worker: everything a row shows. In the tab: the list as last read (survives a reload, not a new tab). On the device: which groups, resting folds and child folds are open, under a hash of the group's or parent's id. In the page's memory only: the filter, the held row, a swiped row, "Archive done" in flight.

**Parents and children.** One row per family; the mark, the band, the filters, resting and the landing label are about the family; everything else on the row is about its head. See [child-agents.md](child-agents.md).

**Archived agents.** In "Archived", folded by default, at the bottom, as families among themselves (an archived child whose parent is not archived is a top-level row there). They are in no filter and no count. Their rows are ordinary rows: an archived family with landed branches shows a tick, and one marked unread by a swipe shows a blue dot and a bold name, which also puts a blue dot on the folded "Archived" heading (seen in the preview). The tick on an archived row is read from the code (the mark is computed the same way for every row), not seen. Like the other groups, "Archived" shows its count only while folded, which is its default.

**Offline and reconnection.** See the table. The list is read again at once when the browser reports it is online.

**Other devices and members.** Nothing in the list shows that another device or person is looking at or writing to an agent, other than the agent's state changing.

**Notifications and unread.** The mark and the bold name are the list's whole account of unread. Opening an agent and having the end of its conversation on screen marks it seen ([agent-states](../foundations/agent-states.md#unread-and-needs-you)); the row un-bolds at the next read but is held in place. The four most recent unread agents are fetched ahead whenever the set changes, so they open at once.

**Slack, the command line and Pi.** `cloud-agents ls` and `!ls` print the same agents as a tree with the raw run state and none of the list's groups, marks, filters or folds. The grouping model lives in the Pi plugin's folder (`clients/pi-roam/agent-groups.ts`) but at this commit only the page calls it; see [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** Same groups, order, marks and filters. Differences: row height (48 / 38 px); the search (magnifier / field); the "+" (floating / in the bar); group "+" buttons (always shown without hover / on hover); the list hidden while a chat is open / always visible, which is the only place the held row can be seen working; swipes need touch ([row-swipes.md](row-swipes.md)); children's rows put name and line on one line, which at 300 px leaves the line three to five letters ("Offl…", "Ask…").

**Keyboard and assistive technology.** The list is a section labelled "Agents"; each group heading is an `h2` holding a button with `aria-expanded`; rows are links, the open one `aria-current="page"`; the mark is an image labelled "needs you", "failed", "working", "unread" or "done"; the signs are images labelled "has a schedule" and "watching for news"; filters are buttons with `aria-pressed`. A row's accessible name is its mark, name, time and line run together. The palette offers "Next agent in the list" (Ctrl+Alt+↓) and "Previous agent in the list" (Ctrl+Alt+↑); at this commit neither does anything (see below).

## Edge cases

- **A family pinned through a child** sits in "Pinned" although its head is not pinned; see [child-agents.md](child-agents.md).
- **Pinned families never rest.** A done pinned family keeps its tick in view and is never offered "Archive done"; a pinned family quiet for a month stays where it is and is never archived by time.
- **A question folded as quiet.** A family whose mark is "?" for a question (not an approval), and which nobody has touched or looked at for 3 days, is in the "*N* quiet" fold while still counted in "Needs you" ([agent-states](../foundations/agent-states.md)). The "Needs you" filter is then the only way to see it without opening the fold.
- **"Quiet" counts looking.** The 3 days run from the later of any member's last activity and the owner's last look at any member. Swiping "Read" counts as a look.
- **"Done" needs a landed branch.** A family with no branch is never done, never ticked, and reaches the fold only by being quiet. A family with a watch or a schedule is never done either.
- **A done family with news** (unread) is not done: the blue dot wins, and it leaves the fold until read. Marking it read from the list drops it into the fold at the next read, out from under the finger (seen).
- **The fold line while a child of a resting family is open.** The fold opens by itself to show it, and pressing the line then does nothing visible: it stays open for as long as that agent is open, while the press is stored as "closed" (seen for the "*N* agents" line at 1440×900; the resting line has the same code).
- **Two groups can show the same landing.** Two families that each worked on one branch both show "PR 7 open"; inside one family a branch is counted once.
- **"No agents yet. Start one with +."** shows only when the Worker returned no rows at all, archived and shared included. An owner whose every agent is archived sees no such words: only "Archived *N* ›" (seen in the offline Worker).
- **Loading** is the single grey word "Loading…" with no filters and no groups, and only in a tab that has never read the list; a reload shows the kept list instead. If the very first read fails there is a red notice and nothing else.
- **A status line that is not about the mark.** "? Offline mode / npm test -- --run src/offline": the "?" belongs to a child; the head is working and the row shows no ring.
- **The time is the head's.** A family whose child finished a minute ago shows the head's "3d".

## Open questions and verification

Seen in the preview (`node scripts/preview-page.mjs`), at 390×844 and 1440×900 unless one is named:

- Groups and their order ("Pinned", "weather-app", "No project", "website", "Australia 2026", "Shared with you", "Archived 1"); the four bands; every mark; the row's parts; the three filters, their counts and what each shows; reload dropping the filter.
- Folding a group: "Pinned 1 ›", "? ! ● weather-app 6 ›" with no ring although a member works ([picture](../pictures/list/phone-folded-group-hides-working.png)), "? No project 4 ›".
- The resting fold, "Archive done" (one press, "Archived" went from 1 to 2), and a row leaving the fold when opened (1440×900).
- A fold line that cannot be closed while a child inside it is open (1440×900).
- A filter with nothing passing: blank. A filter with a folded group: a heading only.
- "Loading…" with `PREVIEW_SLOW_MS=4000` in a tab with nothing kept; "Can't reach the server." with the server stopped.
- "Next agent in the list" doing nothing: `document.querySelectorAll(".list li > a")` returns 0 elements against 16 rows, and Ctrl+Alt+↓ left the address unchanged (1440×900).

Seen in the offline Worker (`npm run dev:offline`, 1440×900): a list with nothing but "Archived"; a family in "Pinned" through a pinned child; "Needs you 1" beside "3 agents · 3 for you".

Read only: the order among project groups when written to (from `groupsOf` and its test); the 60-second tick; "Archive done" failing part-way; two tabs; a deleted project; shared rows resting; the signs hidden while working.

Looks wrong (each is an entry in [raw/list.md](../raw/list.md)):

- "Next agent in the list" and "Previous agent in the list" are dead.
- A filter does not open folded groups, shows nothing at all when nothing passes, and is lost on reload.
- The filters count families while the family line and the back button count agents, so "Needs you 1" sits beside "3 for you" and "3 with news".
- A row jumps out of the resting fold when opened, and "Archive done" then skips it.
- A fold line that opened by itself cannot be closed and silently records the press.
- A folded group's marks hide "working" behind "?" and never show "done"; its count appears only when folded.
- "No project" moves among the projects.
- Order inside a band is by when the owner last wrote, so an agent that just finished something unprompted (a schedule, a watch) does not move within its band.
- The calendar and eye disappear while the agent works.
- The floating "+" covers the end of a row.
- On a wide page the list is 300 px and most lines are cut; the full line is a hover tooltip only.
- Nothing in the list says how old it is when reads fail.
- The open agent's row lags its own chat by up to 5 seconds (`withLive`, which would fix it, is defined and tested but not called by the page).

Not determined: how the list behaves with hundreds of agents (there is no paging or virtual scrolling in the code; every row is drawn).

The preview's data has two agents with the id "trip" ("Trains to Lisbon" and "Two weeks from Sydney to Cairns"); that is a fault of the preview script, not of the product, and React warns about the duplicate key.

Verified against tmustier/cloud-agents commit `503c472`
