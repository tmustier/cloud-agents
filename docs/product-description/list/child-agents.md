# Agents started by agents

## Summary

An agent can start other agents (`agent_start`), stop them (`agent_stop`), write to them (`agent_send`) and archive them (`agent_archive`). The started agent is its *child*; an agent with everything below it is a *family*. The owner never starts a child and is never asked; children appear by themselves, do their work silently, and report to their parent rather than to the owner.

The page shows a family in four places, each drawn differently from the same list of agents:

1. **In the list**, a family is one row. Under it is a line such as "› 5 agents · 1 working · 1 for you" that opens to the children, indented.
2. **In a child's chat**, the parent's name is a small grey link above the child's name in the title.
3. **In the parent's conversation, under the turn that started them**, a line per child, or "Started 5 agents ›" folding those lines when there are several.
4. **At the end of the parent's conversation**, one more fold with marks, "? ◌ 5 agents · 1 working · 1 for you ›", opening to a line per child.

And a child's result comes back into the parent's conversation as a *report*: "‹child's name› finished ›".

Most of what the list says about a row is about the whole family (the mark, the order, the filters, resting, the landing label, pinning, whether it can be archived), while the words on the row are the head's alone. This document owns the four places, the report, how state rolls up, and what stopping and archiving do to a family.

## The simple case

The owner asks "Offline mode" to make the app work offline. A minute later, without their doing anything, a line appears under its row in the list: "› ◌ 5 agents · 1 working". The row itself still shows the head's ring and "npm test -- --run src/offline".

They open "Offline mode". Under the folded "Worked for 2 minutes ›" is "Started 5 agents ›", then the agent's answer ("I started an agent for each old browser…"), then "‹Try Safari 15› finished ›", then "Working…", and last "? ◌ 5 agents · 1 working · 1 for you ›" ([picture](../pictures/list/wide-parent-chat-two-folds.png)). One of the five has asked something. The list row's mark has turned from the ring to "?" although the head is still working.

They open the last fold. Five lines: "? Try Samsung Internet — Asks whether to go on without a device — 1h" first, then the working one with its ring and current step, then three with no mark ([picture](../pictures/list/wide-parent-chat-children-listed-twice.png)). They click the first. The chat changes to the child; its title reads "Offline mode" in small grey above "Try Samsung Internet". They answer it there. Clicking "Offline mode" in the title takes them back to the parent.

(Seen in the preview at 1440×900 and 390×844.)

## The interaction, event by event

The owner does not act here; the phases are those of a child's life as the owner meets it.

```mermaid
stateDiagram-v2
    state "no children" as none
    state "start being written (nothing shown)" as writing
    state "line by name only (child not yet in the list)" as named
    state "child known: line with mark, name, status, time; counted in every fold" as known
    state "child working" as working
    state "child at rest, reported to its parent" as reported
    state "child needs you (approval, or written to / marked unread and asks or failed)" as needs
    state "child archived alone (gone from the list fold, still in the chat's last fold)" as archivedAlone
    state "family archived" as archived

    [*] --> none
    none --> writing : the parent calls agent_start
    writing --> none : the call fails (a tool error in the parent's steps; no line)
    writing --> named : the call is written and running
    named --> known : the list's next read (up to 5 s)
    known --> working
    working --> reported : its run ends; the parent gets "… finished" or "… ended without an answer" and wakes
    working --> needs : it asks for an approval
    needs --> working : approved, refused, answered
    reported --> working : the parent, the owner or something else writes to it
    reported --> needs : the owner writes to it and it asks; or the owner marks it unread
    reported --> archivedAlone : archived on its own row or in its own chat
    archivedAlone --> reported : restored, or written to
    reported --> archived : the head (or any agent above) is archived
    archived --> reported : "Restore" on an agent above it
```

### Starting

A child begins when its parent calls `agent_start` with a task, optionally a name (otherwise the first 60 characters of the task), a model, a target and a repository. The owner sees nothing at that instant unless the parent's chat is open, where the call is one of the steps of the turn in progress.

Decided at that moment and not changeable from the page afterwards: who the parent is; that the child is in the parent's project and shared the same way as the parent; that its first run is not *owed* to the owner (the parent gets the answer).

### Ending at once

If the call is refused (no task, an unknown runner, a domain list wider than the parent's), it is a failed step in the parent's turn and no child exists; nothing else in the page changes.

### Becoming a run

Once the call is accepted the child exists and is working. From here it cannot be un-started; it can be stopped or archived.

- **In the parent's conversation**, a line with the child's name appears under the steps of the turn. Until the list has been read again (up to 5 seconds) the page knows the name only from the call: the line is plain text with no mark and is not a link. Then it becomes a link with the child's mark, name, status line and time. With two or more children started in the same turn, the lines are inside a fold titled "Started *N* agents ›", closed until pressed; with exactly one, the line stands by itself with no fold and no heading.
- **At the end of the conversation**, the last fold appears (or its numbers change).
- **In the list**, at the next read, the "*N* agents" line appears under the parent's row, closed unless the owner opened it before on this device.

By default the parent does not wait: its tool call returns at once ("Started child agent … Its result will arrive as a message when it finishes.") and it goes on or ends its turn. With `wait=true` the parent's tool call stays open until the child finishes (up to 24 hours), the parent stays `running` all that time with that step as its status line, and the child's answer is that step's result; no report row is added.

### While the agents work

Everything about children in the page comes from the list, so it is as fresh as the list: up to 5 seconds behind. Nothing about a child is streamed into its parent's chat.

**The line under the parent's row in the list.** A chevron; a blue dot if any agent below is unread; a faded green dot if any agent below is `running`; then words: "1 agent" or "*N* agents", counting every agent below at any depth that is not archived; "· *N* working" counting those `running`; "· *N* for you" counting those that need you in any way (approval, question, failure). The second and third parts are left out at zero. There is no "?" or "!" on this line; "for you" is words only.

**The opened fold in the list.** The direct children as rows, in the order they were started, indented 23 px behind a vertical line. A child's row is an ordinary row (link, mark for *its* family, swipes, "Yes"/"No", its own "*N* agents" line if it started agents), but laid out on one line: name (up to 60 % of the width), then the status line, then signs and time. At 300 px the status line is left three to five letters: "Offl…", "Ask…", "Readi…" ([picture](../pictures/list/wide-children-open-lines-cut-to-four-letters.png)). The fold opens by itself while any agent below is the open one, and closes again when the owner leaves, unless they opened it by hand.

**The line or "Started *N* agents" fold under the turn.** Each line is the child as it is *now*: the mark of its family, its present name, its present status line ("Waits for your approval", "Failed: …", the current step, or the judge's line), and its time unless it is working. A turn from last week shows today's state of the agents it started. The order is the order of the calls. Open or closed is remembered only while the chat stays open.

**The last fold in the parent's conversation.** Sits after the end of the conversation (after "Working…" or a failure line) and before the chips for watches, schedules and portals. Its title has the marks present among the direct children's families, each once, in the order "?", "!", ring, blue dot; then the same words as the list's line. It opens to one line per direct child, sorted by mark: needs you, failed, working, unread, done, none. Lines are as above. It includes archived children; the list's line does not.

**The parent link.** In a child's chat the immediate parent's name is a link above the title, 13 px and grey, cut with "…". On a narrow page the title area is then three lines: parent, name, and the facts line ("84K/1M · $1.27 · Opus 5.5 med"). Only one level shows: a grandchild's title names its parent, not the head. The link is there whenever the parent is anywhere in the reader's list, archived included.

**What the owner can do meanwhile.** Open any child and read it; write to it (it steers or starts a run like any agent, and from then on its runs are owed to the owner: it can become unread, need you, and alert); stop its run with the Stop button in its own chat; answer "Yes"/"No" on its row; swipe it. An approval a child asks for shows as a card above the list naming the child ("Mailer waits for your approval") and on the child's own chat, not in the parent's chat.

### When it ends

When a child's run ends, its last answer is delivered to its parent as a message that wakes the parent. In the parent's conversation this is a *report* row: "‹name› finished ›", or "‹name› ended without an answer ›" if the child failed or was stopped; the name is a link to the child and is the child's name at that time. It opens to the child's whole last answer (or the reason, such as "aborted"). A report starts a new turn of the parent exactly as a message would: the parent's next steps and answer follow it. If the report was the result of a waiting call (`wait=true`), or the child was written to by the owner rather than its parent, there is no report row.

The child's own row then shows no mark (its run was not owed), a time, and its status line, which can read like a question ("Asks whether to go on without a device") in grey without anything needing the owner.

The parent's run that the report started *is* owed to the owner: when it ends the parent is unread, and needs you if its answer asks. Seen in the offline Worker: a parent whose first run had ended became unread with "?" again after each of two children reported.

Source: `src/agent.ts` (the `agent_start`, `agent_stop`, `agent_archive` tools; `#reconcile`'s delivery of `pending_replies`; `deliver`: `owed` is `source !== "agent"`), `src/protocol.ts` (`deriveChildRequestId`, `formatChildResultMessage`), `src/control.ts` (`spawnAgent`: project and sharing from the parent), `clients/pi-roam/chat-model.ts` (`startedAgent`, `reportOf`, `madeBy`, `gathered`, `wakes`), `web/chat-rows.tsx` (`StartedAgents`, `Below`, `AgentLines`, `Fold`, the `report` row), `web/started.ts`, `web/agent-list.tsx` (`Started`, `Rows`), `web/chat.tsx` (`parent`, `nodes`, `<Below>`), `web/agent-link.tsx`, `web/page.css` (`.started`, `.list ul ul`, `.subs`, `.sub`, `.title > .agent-link`). Seen in the preview at both sizes and in the offline Worker at 1440×900.

## How a family's state rolls up

| What the list shows | About | Rule |
| --- | --- | --- |
| Mark | family | First that holds for any member: "?" (question or approval), "!" (failure), ring (`running`), blue dot (unread), tick (no watch or schedule anywhere, and every branch of every member is *over*), none |
| Band in its group | family | from the mark |
| "Needs you", "Unread", "Working" filters and their counts | family, counted once | any member |
| "*N* working", "*N* for you" under the row and in the chat | each agent below the head | counted one by one; the head itself is not counted |
| "All agents, *N* with news" on the chat's back button; "Next ‹name› ›" | each agent | every non-archived agent other than the open one that needs you or is unread, children included |
| Landing label ("PR 12 open") | family | each branch once across members |
| Resting ("done", "quiet") | family | done by the mark; quiet from the latest activity or look across members |
| Group ("Pinned") | family | any member pinned |
| Group (project) | head | the head's project (moving any member moves the whole family) |
| "Archive" offered | family | no member `running`, `waiting_approval` or with an approval pending |
| Archived by time (7 days) | family | all members read, at rest, unpinned, no watch, schedule or unfinished branch |
| Name, bold, time, calendar, eye, status line, "Yes"/"No" | head only | |
| Cost in the chat's figures | the open agent only | a family's cost is not summed there |

Three things follow that the owner can see. A row can show "?" over a status line about tests running, with the reason three levels down. The list can read "Needs you 1" while the line under that one row reads "3 agents · 3 for you" and the back button reads "3 with news" (seen in the offline Worker, [picture](../pictures/list/offline-family-pinned-by-child-three-for-you-needs-you-1.png)). And a family can sit in "Pinned" with a head that offers "Pin" (same picture).

Source: `clients/pi-roam/agent-groups.ts` (`signOf`, `isResting`, `groupsOf`), `clients/pi-roam/agent-tree.ts` (`familyOf`, `canArchive`, `ancestorsOf`), `web/agent-list.tsx` (`passes`), `web/started.ts`, `web/news.ts`, `src/quiet.ts`, `src/control.ts` (`moveAgent`).

## Stopping and archiving a family

**Stopping.** There are three different reaches, and the page offers them unevenly.

| Action | Where | Stops |
| --- | --- | --- |
| Stop button (message box, empty, agent busy) | the open agent's chat | that agent's run only. Its children go on. A child's report that arrives afterwards starts the parent again. |
| "Stop it and its agents" | the open agent's ⋯ menu, **only while that agent itself is busy** | the agent and every agent below it, each as a whole: run ended, schedules, watches and portals removed, sandbox shut down, run state `stopped` |
| `agent_stop` with `tree=true`; `cloud-agents stop --tree`; `!stop --tree` | the parent agent; the CLI; Slack | the same as the menu item, at any time |

When the head is at rest and its children are working, the head's menu shows "Compact the conversation" in that place and the page has no way to stop the family: the owner must open each working child and press Stop there, which only ends that child's run. Seen in the offline Worker with a child waiting for an approval.

Stopping a family as a whole also changes members that were at rest: their status lines and any question are cleared (seen: the head went from "?" with a line to no mark and no line). An approval a member was waiting for is *not* withdrawn: its card stays above the list, the child's row keeps "?" and "Waits for your approval", and the family cannot be archived from the page until someone presses "Approve" or "Refuse" on a call that will never run (seen in the offline Worker; pressing "Approve" cleared the card and did nothing else; [picture](../pictures/list/offline-stopped-family-approval-card-remains.png)).

**Archiving.** "Archive" on any agent takes that agent and everything below it, or nothing: if any of them is busy the Worker answers "still running: ‹names›". The page avoids the refusal by not offering "Archive" at all (not in the chat's bar, the swipe, the menu, or the next steps) while it knows of a busy member or a pending approval, and says nothing about why. So:

- Archiving the head archives the family; the row moves to "Archived", where it is still a row with an "*N* agents" line.
- Archiving a child (swipe on its row, or the archive button in its own chat) archives it and its own children only. It leaves the parent's line in the list ("5 agents" becomes "4 agents") and becomes a top-level row under "Archived". The last fold in the parent's conversation still counts and lists it (seen: "1 agent" in the list beside "2 agents" in the chat).
- "Restore" on an agent restores it and everything below it, not what is above. Writing to an archived agent restores that agent alone: a child written to reappears as a top-level row in its project while its parent stays under "Archived" with one agent fewer (seen in the offline Worker).
- A pinned flag survives archiving. A family restored with a pinned child goes back to "Pinned".
- An agent asking to archive itself (`agent_archive` with no ids) is told "Not archived… Still at work: ‹names›" if anything below it is busy.

What archiving ends for each member (watches, schedules, portals; marked seen) is in [chat/archiving.md](../chat/archiving.md).

Source: `src/index.ts` (the `stop`, `archive`, `restore` routes), `src/control.ts` (`archiveAgentTree`, `archive`, `restoreAgents`, `agentTree`), `src/agent.ts` (`stop`, `agent_stop`, `agent_archive`, `#archiveOnceDone`), `web/chat.tsx` (`ownItems`, `mayArchive`), `clients/pi-roam/agent-tree.ts` (`canArchive`).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: the list and the chat are never on screen together, so the family is seen either as the line under the row or as the folds in the chat. Child rows have the full width, so more of the status line shows. The title is three lines. Wide: both at once; child rows at 300 px lose almost all of the status line. | No effect on what is open. |
| The agent's state | Head working, child asks: the row shows "?" and the head's step. Head at rest, child working: the row shows the ring together with the head's last line, its time and its signs (those are the head's, and the head is not working). Child waits for an approval: card above the list; "?" on child and head rows. Child stopped: no mark, no line. Child archived alone: see above. | Each change shows at the next read in every place at once. |
| Whose agent | Own: all of the above. Shared: the family is one row under "Shared with you" with an "*N* agents" line showing counts of working only (no "for you", no blue dot); the folds in the chat show marks of working and done only. | No effect. |
| Kind of agent | A child can start children to any depth; each level indents 23 px in the list. In the chat only direct children are listed; deeper ones are counted in the words and through their parent's mark. A child on a runner or in another repository is shown the same way. A child is always in its head's project. | Moving any member to another project moves the whole family. |
| Keys held | ⌘ or Ctrl with a click on a child's line, the parent link or a report's name opens it in a new tab. Folds in the chat are `details` elements: Enter or Space on the summary. | No effect. |

## Cancel and interrupt

"Before it becomes a run": the parent's `agent_start` call is being written or has just returned. "While the agent works": children are running.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Stopping the parent while the call is being written: no child is started and no line is shown. Once the call has run, the child exists whatever happens to the parent. | Stop on the parent ends the parent's run only; children go on and their reports, which are kept through a stop, start the parent again. "Stop it and its agents" stops all, if the parent is busy. Stop on a child ends that child's run; the parent gets "‹name› ended without an answer" with the reason. |
| Sending another message meanwhile | To the parent: steers it; no effect on the start. | To the parent: steers or starts a run; children are unaffected. To a child: steers it, and makes its run owed to the owner, so it will be unread when it ends; the parent still gets the report of the run it started. A message that starts a new run of a child at rest is the owner's alone: the parent gets no report of it. |
| Going elsewhere in the page | No effect. | The folds in the chat forget whether they were open as soon as the owner opens another agent, the child included; coming back from a child, every "Started *N* agents" and the last fold are closed again. The list's line keeps its state on the device. |
| The agent finishes, asks or fails | Not applicable. | Child finishes or fails: its lines update everywhere at the next read; a report row is added to the parent and the parent starts working. Child asks in its answer: nothing needs the owner (not owed); the parent gets the question as the report. Parent finishes while children work: the row shows the ring (a member is `running`) with the parent's judged line and a time; nothing says "waiting for 3 agents". |
| An approval or another agent's question arrives | No effect. | A child's approval: card above the list naming the child, "?" on the child and on the family's row, "1 for you". The parent's chat shows no card for it; only its last fold's "?" hints. |
| The agent is woken by something else | No effect. | Each child's report wakes the parent separately: a parent of five can run five more times and be unread five times. A child woken by its own schedule or watch runs owed to the owner. |
| Reload | Lines reappear from the conversation; marks once the list is read. | The list's fold is as kept on the device; the chat's folds are closed. |
| The page is hidden or closed and shown again | No effect. | The list is read at once on return and every line updates. |
| The network is lost | The line may stay as a bare name (no mark, no link) for as long as the list cannot be read, although the chat's own stream is up. | Lines keep showing the last state read; nothing says they are stale. |
| The sign-in runs out | As for the list. | As for the list. |
| Second device or tab | No effect. | Folds in the list are per device and read once per page load; folds in the chat are per chat instance. |
| The target changes underneath | Not applicable. | Child archived alone: gone from the list's line, still in the chat's last fold. Parent archived with the child open: the title's parent link still works and opens the archived parent. Child renamed (by the judge after its first run, or by hand): lines show the new name; the report row keeps the old one. Parent stopped as a whole by *its* parent: every member loses mark and line. |
| The window changes | No effect. | Narrow to wide lays child rows out again; nothing else. |

## Interactions with other systems

**Access and sharing.** A child is shared exactly as its parent was when it started. Changing the sharing of an agent changes it for that agent and everything below it, not above: sharing a child alone gives other members that child as a top-level row under "Shared with you", with no parent link in its title because the parent is not in their list. Moving any member to a project, by contrast, moves and re-shares the whole family from the top. A member with read or prompt access sees the family folds; the lines link to children they can open.

**What is kept, and where.** The parent link, the request that ties a child to the call that started it, and every state: the Worker. Whether the list's "*N* agents" line is open: the device, per parent. Whether a fold in the chat is open: the page's memory, lost on leaving the chat.

**Parents and children.** This document.

**Archived agents.** See "Stopping and archiving a family". An archived family under "Archived" keeps its "*N* agents" line and can be opened and read.

**Offline and reconnection.** Children's lines are list data; they freeze when the list cannot be read even if the chat's stream is live.

**Other devices and members.** Nothing specific.

**Notifications and unread.** A child's own runs never alert and never make it unread, unless a person wrote to it or a schedule or watch of its own woke it. The parent's runs do. A child that asks for an approval alerts like any agent ("Waits for your approval of ‹tool›"), naming the child, which the owner may never have heard of.

**Slack, the command line and Pi.** `cloud-agents ls` and `!ls` print the family as an indented tree with raw run states; `stop --tree` and `!stop --tree` stop a family at any time, which the page cannot. The agent sees the same tree with `agents_list`. Pi: see [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** The same four places. On a phone the back button's "*N* with news" counts children one by one, and "Next ‹name› ›" can lead into a child.

**Keyboard and assistive technology.** The list's line is a button with `aria-expanded`; its blue dot is announced "unread", its working dot is hidden from assistive technology, so "5 agents · 1 working · 1 for you" is read as written. The chat's folds are `details`/`summary`; the marks in the last fold's title are images labelled "needs you", "working" and so on. The parent link has no label saying it is the parent.

## Edge cases

- **Three renderings of one line.** The same family reads "› ● ◌ 5 agents · 1 working · 1 for you" in the list (a blue dot for unread, a faded pulsing dot for working, no sign for "for you") and "? ◌ 5 agents · 1 working · 1 for you ›" in the chat (the row marks: "?", "!", a turning ring, blue dot). The chevron is before the words in one and after in the other.
- **Three orders.** Children are in start order in the list and under "Started *N* agents", and in mark order in the chat's last fold.
- **Listed twice in one conversation.** While the turn that started them is the newest, "Started 5 agents" and the last fold are a few lines apart and open to the same five lines in different orders.
- **One child, no heading.** A turn that started one agent shows a bare line ("Mailer — Waits for your approval — now") with nothing to say it is an agent that was started.
- **A line that is only a name.** If the child cannot be found in the list (the list has not been read yet; the reader cannot see it), the line is the name from the call, unmarked and not a link, with no explanation.
- **"finished" for a child that asked.** The report says "‹name› finished" whenever the child's run ended with an answer, including an answer that is a question to the parent.
- **A child's failure is grey.** A child whose unowed run failed shows "Failed: ‹reason›" in the ordinary grey with no "!" (the red and the "!" need the failure to *need you*).
- **Marking a child unread** makes it need you if its last answer asked or it failed: the row turns "?" or "!", the family gains "1 for you" and enters "Needs you" (seen in the offline Worker).
- **A child restored by a message** is a top-level row in its project; its title still links to the archived parent.
- **Loops and orphans.** A child whose parent is missing from the list is a top-level row. Agents that name each other as parents are each shown once.
- **The count excludes the head and includes every depth**, so "3 agents" under a row means a family of four.
- **Opening a child does not hold the family's row** in place, and a child can never be found by "Next agent in the list" (which is dead anyway; see [list.md](list.md)).

## Open questions and verification

Seen in the preview at 1440×900: the list's line and opened fold; the one-line child rows and how little of the status line survives; the title's parent link; "Started 5 agents" and the last fold, closed and open; the report row "Try Safari 15 finished"; the fold that cannot be closed while a child is open. At 390×844: the three-line title, "All agents, 6 with news".

Seen in the offline Worker at 1440×900, with a head that started real children through `/agent_start {…}` lines: children landing with no mark; the head becoming unread and "?" after each child's report; a child archived alone leaving the list's line but not the chat's last fold; a child pinned moving the family to "Pinned" while the head offered "Pin"; a child marked unread becoming "1 for you"; a message to an archived child restoring it alone to the top level; a child waiting for an approval removing "Archive" from the head and "Stop it and its agents" not being offered on the head at rest; `stop` with `tree` leaving the approval card; swipe "Archive" and "Restore" on the head taking all four.

Also seen there: "‹Mailer› ended without an answer" in the head's conversation after the family was stopped ([picture](../pictures/list/offline-stopped-family-approval-card-remains.png)).

Read only: `wait=true`; a line that is only a name; depth beyond one level; shared families; the report for a child that failed by itself; a child renamed after its report.

Not seen: a child `running` for long (the stand-in model finishes at once), so "head at rest, child working" was seen only as "child waiting for an approval".

Looks wrong (entries in [raw/list.md](../raw/list.md)):

- A family whose head is at rest cannot be stopped from the page.
- Stopping a family leaves its pending approvals standing, which blocks archiving and offers an "Approve" that does nothing.
- "Archive" disappears without a reason when anything below is busy.
- The filters count families and everything else counts agents.
- The chat's last fold counts archived children; the list's line does not.
- The same children are shown in three places with three sets of signs and two orders, twice within one conversation, and the chat's folds forget they were open.
- A family is pinned by any member but unpinned only on that member.
- Each child's report makes the parent unread again.
- A child's question to its parent is reported as "finished" and shown nowhere as a question.
- Child rows on a wide page show three letters of their status.
- Nothing says "this agent is waiting for 3 agents": a head at rest with children working looks like a working family with a finished line.
- A stopped family shows nothing that says it was stopped.

Verified against tmustier/cloud-agents commit `503c472`
