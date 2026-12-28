# Sharing: who can open an agent

## Summary

An agent belongs to one person, its *owner*. In a workspace of more than one member the owner can let every other member open it: *to read* (the conversation, its files, its changes and its cost) or *to prompt* (also send it messages and stop its run). There is no sharing with one person, no link for outsiders, and no time limit. The owner chooses in a dialog titled "Who can open this agent", reached from the ⋯ menu; a project and the workspace can each set what new agents start as. Shared agents of other members appear in a group "Shared with you" near the bottom of the list, each with its owner's name. Opened, such an agent looks like one's own with most controls removed: a read-only one has a sentence where the message box would be; a promptable one has a message box whose placeholder is "Message *Grace Hopper*’s agent".

Everything about attention stays with the owner. A member who prompts someone's agent gets no unread mark, no question mark, no suggested replies and no notification when it answers; the owner gets all of them, for a question they did not ask.

## The simple case

Ada has "Trains to Lisbon" open on a desktop. She presses ⋯ and, between "Rename" and "Put in a project", "Share with the workspace". A dialog opens:

> **Who can open this agent**
> ○ **Private** — Only you.
> ○ **Workspace can read** — Everyone in the workspace can read it, its files and its changes.
> ○ **Workspace can prompt** — Everyone in the workspace can also send it messages and stop a run.
> The agents it started are shared the same way.
> [Save] Cancel

"Private" is selected and "Save" is disabled. She selects "Workspace can prompt". A grey box appears under the list: "Everyone in the workspace will be able to read this thread and ask the agent to run commands and tools as you, at your cost. As you means with your sign-ins, connections and secrets, and it can read your other agents." The button now reads "Let the workspace prompt". She presses it. The dialog closes. Nothing on the chat or on the agent's row has changed; the only trace is that the ⋯ menu's item now reads "Shared: workspace can prompt" ([picture](../pictures/sharing/owner-shared-to-prompt-only-the-menu-says-so-1440.png)).

Within five seconds the agent appears in Grace's list under "Shared with you" as "Trains to Lisbon — Ada Lovelace · Found 2 routes under 24 hours". She opens it, types into "Message Ada Lovelace’s agent" and presses Enter. Her message shows as a bubble; the agent works and answers. In Ada's list the row becomes working, and when the run ends it is bold with a blue dot (or "?"); in Ada's conversation Grace's message is a bubble with "Grace Hopper" above the text.

Seen in the preview at 1440×900 and 390×844 (the preview signs in as Ada and has three agents of Grace's; the owner's and the member's sides were each seen from Ada's seat).

## The interaction, event by event

```mermaid
stateDiagram-v2
    state "private" as P
    state "workspace can read" as V
    state "workspace can prompt" as W
    [*] --> P : started (workspace default private, project says nothing)
    [*] --> V : started in a project or workspace that shares to read
    [*] --> W : started in a project or workspace that shares to prompt
    [*] --> V : started by an agent shared to read
    [*] --> W : started by an agent shared to prompt
    P --> V : dialog "Save" / cloud-agents share / the project is set to read
    P --> W : dialog "Let the workspace prompt" (after the warning)
    V --> W : dialog "Let the workspace prompt" (after the warning)
    W --> V : dialog "Save" (no warning)
    V --> P : dialog "Save"
    W --> P : dialog "Save"
    P --> V : moved into a project that shares to read
    V --> P : moved to a private place (the move dialog says "It will be private there.")
    W --> P : moved to a private place
```

A member's view of one shared agent:

```mermaid
stateDiagram-v2
    [*] --> not_listed
    not_listed --> listed_read : its owner shares it to read (next list read, up to 5 s)
    not_listed --> listed_prompt : its owner shares it to prompt
    listed_read --> open_read : open (sentence in place of the message box)
    listed_prompt --> open_prompt : open (message box, Stop while it runs)
    open_prompt --> sending : Enter
    sending --> open_prompt : accepted (the agent works, at its owner's cost)
    sending --> open_prompt : refused (text back in the box, notice)
    listed_read --> not_listed : made private, archived, or its owner disabled
    listed_prompt --> not_listed : made private, archived, or its owner disabled
    open_read --> treated_as_own : it leaves the list while open
    open_prompt --> treated_as_own : it leaves the list while open
    treated_as_own --> [*] : every owner control shows, and each fails
```

### Starting

**When "Share" is offered at all.** The item is in the ⋯ menu (wide) and the bottom sheet (narrow) of the owner's own agent when the workspace has more than one member who is not disabled, or when this agent is already shared. Alone in a workspace, the owner never sees the word "share" in a chat (seen in the offline Worker, which has one member: the sheet has no such item). The list of members is read once per page load, so after adding a first member in Settings the item appears at once in that tab but only after a reload in another.

**The label is the state.** The item reads "Share with the workspace", "Shared: workspace can read" or "Shared: workspace can prompt". This is the only place in the page where the owner can see how one of their own agents is shared. The row, the title bar and the sheet's heading show nothing.

**The dialog.** A modal with the three choices as radio buttons, the current one selected; the fixed sentence "The agents it started are shared the same way."; "Save" (disabled until the selection differs) and "Cancel". Selecting "Workspace can prompt" when the agent is not already shared so shows the warning quoted above (announced to a screen reader as an alert) and renames the button "Let the workspace prompt". Going from prompt down to read or private shows no warning and no word about what members lose.

**What a new agent starts as.** In this order: what the starter asked for (only the API and CLI can), else the project's setting if the agent starts in a project that has one, else the workspace's default. An agent started by another agent takes its parent's sharing and nothing else. The workspace default is "private" until an admin changes it under Settings → Workspace → "New agents" ("How new agents are shared"; there "Private" is explained as "Only the member who started it."), which takes effect at the press of the radio button and says "Agents that already exist stay as they are." A project's setting is under Settings → Projects ("Who sees the agents of *name*": "As the workspace says", or the three choices) and *does* change existing agents: "This changes the 3 agents in it now, and the agents they started." Nothing in the new-agent screen says how the agent about to be started will be shared.

### Ending at once

- "Cancel", Escape, or "Save" while disabled: nothing is sent.
- A member opening a read-only agent has nothing to send; see the member's side below.

### Becoming a run

Pressing "Save" or "Let the workspace prompt" closes the dialog at once and sends the choice. The Worker applies it to this agent and every agent below it, archived ones included, in one step, and remembers that this member shares something so that others' lists ask for it. From that instant every member can open the family by its address; their lists show it at their next read (every 5 seconds while visible).

What cannot be taken back: nothing is undone by making it private again later. Whatever members read, they read; whatever a member prompted the agent to do with the owner's sign-ins, it did.

If the request fails, the dialog is already closed; a red notice appears at the end of the conversation ("Can't reach the server.") and the menu item keeps its old label.

### While the agent works

Sharing can be changed while the agent works; it changes who may connect and send from then on. Nothing tells the owner who has the agent open.

**A member reading.** The conversation is live, exactly as for the owner: answers stream, steps show, "Working…" pulses. The member's list shows the row with the pulsing dot and its current step.

**A member prompting.** The message box behaves as on one's own agent ([chat/sending.md](sending.md)): Enter sends, a message to a working agent steers, the Send button becomes Stop while the box is empty and the agent is busy. Differences:

- Files are attached the same way but "kept with the agent's owner": they are uploaded into the owner's store and tied to this agent, so the agent finds them and other readers of this agent can open them.
- Typing `@` lists the files of the agent's machine, which starts that machine "at its owner's cost, as a message does" (a comment in `src/sharing.ts`). Typing `/` offers one command: "Tokens and cost".
- The message carries the member as its author. The model sees a line above it, "[source=user author=grace requester=grace]", and the agent's reply is to that. The agent "works with their sign-ins and at their cost": the owner's model sign-in, GitHub login, connectors, secrets, and its tools that read the owner's other agents.
- Stop ends the run, whoever started it. Messages that were waiting are withdrawn; the page that pressed Stop puts back into its box only those its own person wrote. A waiting message of the other person's is removed from the conversation and returned to nobody (read from `web/chat.tsx` `stop`).
- There are no next steps: no suggested replies, no "Ship", "Review", "Archive", no "Next ›".

**The owner, while a member prompts.** The run is *owed* to the owner, as if they had asked. Their row turns to working; "when the owner last wrote" is set to now, which moves the row to the top of its place in the group although the owner wrote nothing. In the open conversation the member's message arrives as a bubble on the same side as the owner's own, told apart by the small name above the text ("Grace Hopper"). The owner's own bubbles have no name. No notification says a member wrote.

### When it ends

**For the owner.** The usual end of an owed run ([foundations/agent-states.md](../foundations/agent-states.md#what-the-last-run-came-to)): unread, perhaps "?" with suggested replies, and a Slack message and push 15 seconds after judging if it asks or failed and they have not seen it. So the owner can be alerted that their agent "Asks whether to go on" about something a colleague asked it. The status line is written by the judge about the member's message. If the member's prompt reached a tool that needs approval, the approval card, the push and the Slack buttons go to the owner alone.

**For the member.** The answer is in the conversation if they are still looking at it. Otherwise: the row in "Shared with you" loses its pulsing dot, shows a new time and a new grey line, for example "Grace Hopper · Asks whether to go on", with no mark of any kind and the name not bold ([picture](../pictures/sharing/member-was-answered-row-has-no-mark-390.png)). The row does not move: the member's list knows neither when anyone last wrote to it nor that this member did, so shared families are ordered working first and then by when they were *created*. No "Unread", no "Needs you", nothing in the back button's "*n* with news", no push, no Slack. A member who asked something and left has to come back and look.

Source: `web/sharing.tsx`, `web/workspace.ts`, `web/chat.tsx` (`access`, `isMine`, `ownItems`, `stop`, the dock and the sheet), `web/agent-list.tsx` (`Row`, `actsOf`, `markOf`), `clients/pi-roam/agent-groups.ts`, `clients/pi-roam/chat-model.ts` (`rowsOf`, `writtenBy`), `src/sharing.ts`, `src/index.ts` (`reachAgent`, `GET /agents`, `sharing`, `messages`, `files`), `src/control.ts` (`spawnAgent`, `shareAgentTree`, `sharedAgents`, `changeProject`, `moveAgent`, `noteAsked`), `src/members.ts`, `src/access.ts`, `web/settings-workspace.tsx`, `web/settings-projects.tsx`, `web/project-move.tsx`, `docs/workspace/README.md`, `test/sharing.test.ts`, `test/members.test.ts`, `test/offline.e2e.test.ts` ("shares an agent with another member, to read and then to prompt").

## What a member sees of someone else's agent

Seen in the preview at both sizes, except: the missing landing label and eye sign, the "quiet" fold, the approval row and line comments, which are read from code (`src/control.ts` `sharedAgents` gives members rows without watches or landings).

| Part | Shared to read | Shared to prompt |
| --- | --- | --- |
| List row | In "Shared with you": name, time, "*owner* · *line*". Pulsing dot while it runs. No "?", "!", blue dot, bold, tick, landing label ("PR 12 open") or eye sign; a calendar sign if it has a schedule. Children under "1 agent". Swiping does nothing. Folded under "*n* quiet" after 3 days | The same |
| Title bar | Name; parent's name as a link if it has one; the changes pill ("+25 −15"). No Archive button, no Desktop | The same |
| ⋯ menu (wide) | One item: "Tokens and cost" | The same |
| Bottom sheet (narrow) | Name; "project · repository"; "*Grace Hopper*’s agent, shared with the workspace to read."; the figures card; "Changes". No actions | The same with "…shared with the workspace to prompt. It works with their sign-ins and at their cost." ([picture](../pictures/sharing/member-prompt-sheet-390.png)) |
| Conversation | Everything: messages, answers, steps, made things, files and pictures, links to its child agents. "Copy", "Copy a link to this message", and "Quote answer", which does nothing because there is no box to quote into | The same; "Quote answer" works |
| Under the conversation | No chips for its watches, schedules or portals. No approval card, even while it waits for one | The same |
| The dock | "Read-only. This is *Grace Hopper*’s agent, shared with the workspace to read." | Message box "Message *Grace Hopper*’s agent", attach, Send or Stop. Wide: the figures under it, with no model or thinking shown ([picture](../pictures/sharing/member-prompt-wide-no-cost-words-no-model-1440.png)) |
| Changes | The whole Changes screen. Commenting on a line does nothing | The same; a line comment becomes a chip in the box |
| Model, context, cost | Narrow: the line under the title ("84K/1M · $1.27 · Opus 5.5 med"). Wide: nothing on screen; only "Tokens and cost" | Narrow: the same line. Wide: context, cache and cost, no model |
| Never | Approve or refuse, Desktop, terminal, portals, rename, model, thinking, compact, archive, restore, "Stop it and its agents", ending a watch or schedule, pin, move, share, mark read or unread | The same |

What the Worker allows a member, in one place (`src/sharing.ts`): to read needs the agent to be shared either way and covers the conversation, the live link, usage, changes and entries; to prompt covers sending a message, stopping the run and listing the machine's files; "Whatever is not named here stays with the owner", including anything added later. A refused call answers "its owner shared this agent to read only" when prompting would have allowed it and "only its owner can do this" otherwise. An agent that is not shared answers "no such agent", the same as one that does not exist.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | The dialog is the same on both. The owner reaches it from the ⋯ popover (wide) or the bottom sheet (narrow). For a member, the words "It works with their sign-ins and at their cost." exist only in the bottom sheet, so only on a narrow page; on a wide page a member who may prompt is told whose agent it is by the placeholder alone and is told nothing about cost or sign-ins. The read-only sentence is in the dock on both. | Crossing 860 px with the dialog open keeps it open. |
| The agent's state | Sharing can be changed in any state: working, at rest, needing the owner, stopped, archived. A member can prompt in any state the owner could: a message to a stopped or failed agent starts a run. | A run ending changes nothing about access. |
| Whose agent | Own: the menu item and the dialog. Shared to read or to prompt: no item; the table above. | The owner changing prompt to read while a member is typing: the member's page learns at its next list read and swaps the box for the read-only sentence; a message sent in the gap is refused with "its owner shared this agent to read only" and written back into the box. |
| Kind of agent | Sharing a parent shares everything below it. Sharing a child shares it and what is below it, not its parent: members then see the child as a row of its own with no parent. A later change on the parent overwrites the children's. A runner agent is shared the same way; a prompt reaches the owner's own machine. A project decides the start; moving an agent re-shares its whole family as a new agent in the destination would be, overwriting a choice made in this dialog. | A child started while the parent is shared is shared the same way from its first moment. |
| Keys held | The dialog is a form: arrow keys move between the radios, Enter presses the button, Escape cancels. No shortcut opens it; the palette lists it under its current label. | No effect. |

## Cancel and interrupt

"Before it becomes a run" covers both the owner with the dialog open and a member with text in the box. "While the agent works" is a member's prompt being worked on.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | The dialog: "Cancel". A member's message cannot be recalled once Enter is pressed. | The member's Stop ends the run for everyone. The owner's Stop does too, and the member's waiting messages are withdrawn and not returned to the member. Only the owner has "Stop it and its agents". |
| Sending another message meanwhile | The dialog is modal; nothing can be sent from this chat while it is open. | A second message from the member, or one from the owner, steers the same run. Each shows with its author's name on the other's screen. The model reads them in arrival order. |
| Going elsewhere in the page | The dialog belongs to the chat: leaving closes it without saving. A member's unsent text is kept as their own draft for this agent. | The member can leave; they will not be told when it ends. |
| The agent finishes, asks or fails meanwhile | No effect on the dialog. | Owner: unread, needs you, alert. Member: the row's line changes. |
| An approval or another agent's question arrives | No effect. | The approval goes to the owner only. The member sees the run stand still on a step, with Stop, and no reason. In the member's list the row is no longer "working" (an agent parked on an approval never is) and shows no mark. |
| The agent is woken by something else | No effect. | A schedule, a watch or the owner can start a run on a shared agent at any time; the member's text, if sent then, steers that run instead of starting its own. |
| Reload | The dialog and its unsaved choice are gone. A member's draft comes back. | No effect on the run. |
| The page is hidden or closed and shown again | The dialog stays as it was. | The member's list and chat catch up; nothing marks what is new. |
| The network is lost | "Save" fails after the request times out, with the dialog already closed and a notice in the conversation. A member's send fails and returns to the box ([chat/sending.md](sending.md)). | The member's chat shows its last state. |
| The sign-in runs out | The request fails with "You're signed out." and the page reloads to sign in; the choice is lost. | The same as for any chat. |
| Second device or tab, or another member | Another tab of the owner's shows the new label at its next list read. Two tabs choosing differently: the last request wins. An open dialog does not notice that the sharing changed underneath; its "current" choice and its warning are then about a state that is gone. | Several members can prompt one agent at once; there is no sign of who else is there or typing. |
| The target changes underneath | Made private while a member has it open: it leaves their list at the next read, and the open chat then treats it as the member's own (see edge cases); the live link stays up until it next reconnects and is then refused (inferred: access is checked when the link opens). Archived by its owner: the same, except that its address still opens. Renamed: follows. Moved to another project: re-shared as that project says, possibly to private. Owner disabled by an admin: all their shared agents leave everyone's lists. | The same. |
| The window changes | No effect. | No effect. |

## Interactions with other systems

**Access and sharing.** This document. The page signs a person in by email through Cloudflare Access; who that is, and whether they are an admin, is in [global/settings.md](../global/settings.md). Admins do not see members' private agents.

**What is kept, and where.** An agent's sharing: on its row, on the Worker, with its owner. A project's and the workspace's defaults: the Worker. A member's draft for someone else's agent: the member's own drafts. A member's uploads for it: the owner's files. Nothing about sharing is kept on a device.

**Parents and children.** Above. In the member's list a shared family folds as it does for its owner ("1 agent"), without the "for you" count.

**Archived agents.** An archived agent stays shared but leaves members' lists; members have no "Archived" group for others' agents. Its address still opens for them. A message from a member who may prompt restores it into its owner's list, as any message does ([chat/archiving.md](archiving.md)).

**Offline and reconnection.** Nothing special. A member's list keeps showing a shared agent it can no longer reach until a list read succeeds.

**Other devices and members.** Above.

**Notifications and unread.** All of it is the owner's. A member's list row for a shared agent is stripped of unread, needs you, replies, pin, when it was last seen or asked, and portals, and reports zero waiting approvals. The page never marks someone else's agent as seen. Members cannot subscribe to an agent.

**Slack, the command line and Pi.** Slack reaches a person's own agents only. The CLI has `cloud-agents share <id> private|view|prompt` (answers "view: 2 agents"), `ls --shared` (others' rows, and " shared to view" on one's own), `workspace` and `workspace sharing <how>`. The Pi plugin does not ask for shared agents. An agent's own tools (`agents_list`, `agent_send`, transcripts) see its owner's agents only, whoever prompted it.

**Phone and desktop.** The dialog is the same. The member's explanation of cost exists on the phone only; the member's view of the model exists on the phone only.

**Keyboard and assistive technology.** The dialog is named "Who can open this agent" and its radio group the same. The warning is an alert. The read-only sentence is a note. A member's bubble and the owner's differ for a screen reader only by the name read before the text.

## Edge cases

- **An agent that is not in the reader's list is treated as their own.** The chat decides what to show from the agent's row in the list, and assumes "owner" when there is no row. So a member who opens someone's agent by its address before the list has loaded, or after it left the list (archived, made private), sees the full owner's chat: title "Agent", "Message this agent", Archive, and a ⋯ menu with Rename, Pin, Compact and the rest. Each of those then fails with "only its owner can do this" or "no such agent"; a message is accepted if the agent is shared to prompt. Seen in the preview with every answer slowed to 3 seconds, on a fresh tab, for the three seconds until the list arrived ([picture](../pictures/sharing/shared-agent-shows-owner-controls-until-list-loads-slow-1440.png)).
- **The owner's name before the members are known.** Until the member list has loaded, the sentence and placeholder use the owner's id: "This is grace’s agent" ([picture](../pictures/sharing/read-only-note-says-owner-id-until-workspace-loads-slow-1440.png)); with neither, "Someone".
- **One writer, no names.** Names on bubbles appear only once two different people have written in the conversation. A member reading an agent only its owner wrote to sees the owner's messages as unnamed bubbles on the right, exactly as their own would look.
- **"this thread".** The warning says "read this thread"; every other text in the page says "agent". It is the one place the word appears.
- **A member's "Working" filter** counts other people's running agents; "Needs you" and "Unread" never do (read from `web/agent-list.tsx`).
- **What costs the owner.** Reading starts no machine and no model. A member who may prompt starts the owner's machine by typing `@` in the box, before sending anything.
- **Shared to prompt means "can read your other agents".** The agent's tools reach all of its owner's agents and their transcripts, so a member who may prompt one agent can ask it for what is in the owner's private ones. The warning says so in its last clause.
- **A disabled member's agents** are shown to nobody and cannot be prompted, and are not unshared: letting the member in again shows them again.
- **A file uploaded for an agent before a message brings it** is tied to that agent at upload, so another reader of the same agent could fetch it by id; a member cannot fetch a file of an agent they cannot read.

## Open questions and verification

Seen in the preview (1440×900 and 390×844): the menu item's three labels, the dialog, the warning and the renamed button, "Shared with you", a read-only and a promptable agent of Grace's with their sheets, sending as a member and the unmarked row afterwards, the owner-controls flash on a slow list, the owner's id in the sentence. Seen in the offline Worker: no "Share" item with one member. Not seen, read from code and tests: two real members at once (the offline end-to-end test does this over the API, not in the page), the owner's side of a member's prompt, Stop withdrawing the other person's message, the Slack alert for a member's question, a change of sharing under an open chat.

Looks wrong:

- A member who prompts has no signal that the agent answered, and their row does not even move.
- The owner is alerted, and their agent marked unread and "?", for a question a colleague asked; nothing says who asked until the conversation is opened.
- The owner cannot see in the list or the chat which of their agents are shared; the menu item's label is the only indicator.
- On a wide page a member is never told that prompting spends the owner's money and uses the owner's sign-ins.
- An agent missing from the list is shown as the reader's own, with every owner control.
- Stop by one person discards the other's waiting message.
- An approval that a member's prompt runs into is invisible to the member: the run just stops moving.
- "Quote answer" is offered on a read-only agent and does nothing.
- Moving an agent to a project silently replaces the sharing chosen in this dialog (the move dialog says what it will be, not that it was different).
- Lowering access shows no warning; raising it does.
- A member cannot find an agent they once read after its owner archives it, though its address still works.
- "this thread" in the warning.

Verified against tmustier/cloud-agents commit `503c472`
