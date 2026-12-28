# The Pi plugin

How agents, runs, approvals, schedules, watches and archiving appear inside Pi (Pi Roam, the coding agent) through the plugin in `clients/pi-roam/`, version 0.21.0. Words in *italics* are defined in the [glossary](../glossary.md); new ones for this document are in [raw/pi-glossary.md](../raw/pi-glossary.md). States are in [agent-states](../foundations/agent-states.md), runs in [the turn model](../foundations/turn-model.md).

Almost everything below was seen in a running Pi (`npm run dev:pi`: Pi Roam 1.11.0 with the plugin, against the offline Worker with its stand-in model) at 1440×900, and the chat once at 390×844. The offline Worker has no containers, so files, terminals and the desktop were only seen failing; those parts are read from code. Each section says which.

## Summary

The plugin does not add a cloud-agents screen to Pi. It makes each agent a **Pi session**, shown in Pi's own session list with a small cloud before its name, opened in Pi's own chat with Pi's own message box. The plugin's visible additions are few: a choice called "Where it runs" under the message box of Pi's start screen (with a machine called "Cloud"); a block under a cloud session's message box with approval cards and chips for watches and schedules; a "Desktop" button and pane; a replacement for Pi's "Archive" fold that also lists archived agents; a settings form ("Cloud agents") for the Worker's address and token; and a renderer for messages that reached the agent from somewhere other than Pi.

Consequently Pi shows a different and much smaller state model than the page. Pi's list has **no** *mark*, no *needs you*, no question, no *status line*, no family tree, no projects, no filters, no landings, no suggested replies, and its unread dot is Pi's own and independent of the Worker's *unread*. An agent waiting for an approval looks "Working". A child agent is a session beside its parent. Reading an answer in Pi does not mark it seen on the Worker, so the page still shows it unread and needing you.

Three behaviours differ from the page in ways that matter: archiving a session in Pi **stops** a working agent and everything below it and then archives it, with no confirmation (the page refuses instead); "Delete…" on a session archives the agent's whole family; and Pi's folder picker offers other agents' folders, which makes a second session on the same agent.

`agent-groups.ts`, `agent-tree.ts`, `agent-landing.ts` and most of `chat-model.ts` live in the plugin's folder but, at this commit, only the page imports them. The plugin had a list and chat of its own until 0.18.0 (see `CHANGELOG.md`); it has none now.

Source: `clients/pi-roam/web.tsx` (everything the plugin contributes to Pi's page), `clients/pi-roam/CHANGELOG.md`, `clients/pi-roam/README.md`; seen in `npm run dev:pi`.

## The simple case

The owner opens Pi. The left column ("Projects and sessions") has "New", "Search", the sessions, and "Archive". The start screen asks "What should the agent do?" (the plugin replaces Pi's own wording), with "Work without a project", a message box "Message Pi…", and under it three controls: "This device" with a laptop icon, the model ("Claude Fable 5 (Anthropic)") and the thinking level ("medium"). ![start screen](../pictures/pi/start-screen-where-it-runs-cloud.png)

The owner presses "This device". A menu lists the machines: "Cloud" (cloud icon), "This device", and last "Choose a folder…". They pick "Cloud"; the control now reads "Cloud", and the menu's last item becomes "Choose a repository…". They type "Hello from Pi" and press Enter.

Pi opens a session. In the list a row appears with a cloud icon and the name "Session", then "Hello from Pi" once the first message has named it. The chat shows "Start of conversation", the message as a bubble on the right with its time ("20:43"), and the answer on the left with copy and quote buttons and a time. While the agent works the row shows an animated mark in place of the time and the Send arrow is a Stop square. Under the message box: the model, the thinking level, a "Where it works" button, context ("20/1M"), cache hit rate ("CH 0%") and cost ("<$0.01"). In the title bar: "Desktop". ![a cloud session](../pictures/pi/simple-case-cloud-session.png)

On the Worker this is an ordinary agent with the session's id, model `anthropic/claude-fable-5`, named "Hello from Pi"; `cloud-agents ls` and the page list it at once. It keeps working if Pi is closed.

Seen in `npm run dev:pi` at 1440×900.

## The interaction, event by event

### Connecting Pi to a Worker

Pi has one thing of the plugin's kind, "Cloud agents", at Global; it cannot be removed or moved ("Part of this workspace: it can't be removed or moved."). Settings (the cog) › "Cloud agents" shows "Not connected to a cloud-agents Worker yet.", two fields with placeholder labels "Worker address" and "API token" (a password field), "Save" (disabled until both are filled) and "Use the cloud-agents CLI's sign-in". ![settings](../pictures/pi/settings-not-connected.png)

"Use the cloud-agents CLI's sign-in" reads `~/.config/cloud-agents/config.json` on the machine Pi runs on. Either way the address is normalised (must be `http` or `https`, trailing slashes removed), the token goes into Pi's vault, and the lists are read once. The line then says "Connected to http://localhost:8788". If the Worker refuses, a red line under the form says "The Worker answered 401 Unauthorized: …" and the line above still says "Connected to …": "connected" means "an address and a token are stored", not "it works".

```mermaid
stateDiagram-v2
    [*] --> not_connected : "Not connected to a cloud-agents Worker yet."
    not_connected --> connected_ok : Save, or "Use the cloud-agents CLI's sign-in", and the first read succeeds
    not_connected --> connected_failing : the same, and the Worker refuses or can't be reached
    connected_ok --> connected_failing : a later read fails (the last list is kept, the error is stored)
    connected_failing --> connected_ok : a later read succeeds
    connected_ok --> connected_ok : Save again (token replaced in the vault, address changed)
```

Who may do what is Pi's role on the connection: a Viewer gets "Read", a Participant "Run agents", an Admin (people only) "Configure".

There is no way to disconnect, and nothing on Pi's start screen says whether the connection works. "Cloud" is offered under "Where it runs" before any Worker is connected. A session started then shows the message with "Sending…" for good, with no message box and no error; after connecting it stays so; after a reload the session is empty and the message is gone (seen; [picture before](../pictures/pi/cloud-session-before-connecting-sends-forever.png), [after](../pictures/pi/after-connecting-and-reload-first-message-is-gone.png)). The Worker then holds an idle agent named "Pi session".

Source: `connection-settings.tsx`, `server.ts` (`configure`, `importFromCli`, `refresh`), `connection.ts`, `worker-api.ts` (`normalUrl`, `refusal`), `contract.ts` (ticks), `test/server.test.ts`; seen.

### How agents become Pi sessions

Every agent of the owner that is **not archived** and **not on a runner** gets one Pi session, wherever it was started. There are three ways one comes to be.

1. **Started in Pi on the Cloud machine.** The session exists first; the agent is made when the session first starts, with the session's own id, in the folder `/cloud/scratch/<session id>`. It starts idle with the name and task "Pi session"; the first message becomes its task and its name (the first 60 characters).
2. **Started in Pi in a repository** ("Choose a repository…", then a folder `/cloud/<owner>/<name>`). When the session first starts, the plugin asks the Worker for a new agent in that repository (no task), gets back an id different from the session's, and moves the session's folder to `/cloud/agents/<agent id>`.
3. **Started anywhere else** (the page, Slack, the CLI, another agent, a schedule's parent). The plugin's server looks at the Worker's list of agents every 60 seconds and makes a session for each agent it has none for: named with the agent's name at that moment (cut at 200 characters), on the Cloud machine, in `/cloud/agents/<agent id>`, with Pi's name for the agent's model if Pi offers that model and otherwise the first model Pi offers, thinking "medium". It then starts the session so that the agent tells Pi its model and when it last worked.

Agents that do not become sessions:

| Agent | In Pi |
| --- | --- |
| Archived | No session. Listed under "Archive" with a cloud; pressing it restores and opens it. An archived agent cannot be read in Pi without restoring it. |
| On a runner (`runner:<id>`) | Nowhere: no session, not under "Archive". |
| Under 2 minutes old and unknown to Pi | Not yet. The look skips it; it appears at the first look after it is 2 minutes old, so between 2 and 3 minutes after it started. Seen: four agents started from the CLI at 20:44:05 were absent at 20:45:32 and present at 20:47:26. |
| Another member's, shared with the owner | Not shown. The plugin asks the Worker for the owner's own agents only. |

> Technical note: the 2-minute rule exists for way 2. The new agent is on the Worker before Pi has recorded which session it belongs to; a look in that gap would make a second session for it. The rule applies to every unknown agent, which is why an agent started on the page takes minutes to show in Pi. An agent started through the plugin's own `start` (by one of Pi's agents or another plugin) gets its session at once.

Each child agent becomes a session of its own, at the top level of Pi's list, beside its parent. Nothing in Pi says which session started which, except the parent's conversation ("Kid finished"). ![flat list](../pictures/pi/pi-list-is-flat-child-beside-parent-approval-shows-as-working.png)

```mermaid
stateDiagram-v2
    [*] --> unknown : a session exists in Pi, never started
    unknown --> here : first start, on This device or another machine of Pi's
    unknown --> cloud_own : first start on Cloud in "Scratch folder" or "Home" (the agent has the session's id)
    unknown --> cloud_repo : first start on Cloud in a repository's folder (the Worker makes an agent with its own id)
    unknown --> cloud_adopted : first start on Cloud in /cloud/agents/<id> (shows that agent)
    [*] --> cloud_adopted : the 60 s look, restore from "Archive", or the plugin's start made the session for an agent
    cloud_own --> gone : the session is deleted (its agent's family is archived)
    cloud_repo --> gone : the same
    cloud_adopted --> gone : the same
    here --> gone : the session is deleted
```

Where a session runs is settled once. "Choosing another machine later does not move it" (`README.md`).

Source: `session-list.ts` (`look`, `open`, `choiceFor`, `LOOK_MS`, `NEW_MS`), `agent-tree.ts` (`isSession`), `cloud-sessions.ts` (`settled`, `placementAt`), `placements.ts`, `cloud-paths.ts`, `worker-api.ts` (`agents` asks `/agents?all=1`), `src/index.ts` (`POST /agents` without a task, `GET /sessions/:id/connect`), `src/agent.ts` (`open`, `adopt`, `#nameFromMessage`), `test/cloud-sessions.test.ts`; seen.

### The 60-second look

One loop on Pi's server, for as long as Pi runs, whether or not any page is open: wait 60 s; read every agent from the Worker (archived ones too); for each agent with no session, make one if it qualifies; for each agent whose session's archived flag differs from the agent's, make the session follow the agent. Looks, restores and starts run one at a time.

If the read fails (not connected, Worker down, token refused) nothing changes and nothing is shown; Pi's server log gets "cloud-agents: could not match Pi's sessions to the agents". If making or archiving one session fails, the rest of that look is abandoned and tried again a minute later (inference from the loop having one `try` around all agents: one agent that always fails would keep every agent after it from being matched).

The look never renames a session, never removes one whose agent has gone, and never moves one.

> Technical note: reading the Worker's list (`GET /agents`) is also what runs the Worker's seven-day archive sweep. With a Pi running, that sweep runs every minute.

Source: `session-list.ts` (`look`, `inTurn`, the `session-list-looks` contribution), `pause.ts`, `src/index.ts` (`control.archiveQuiet` inside `GET /agents`); Pi's `server.log` in the running Pi.

### Archive and restore, both ways

Pi's own "Archive" on a session's row menu (the menu has "Pin", "Rename", "Move…", "Share…", "Settings", "Archive", "Delete…"; [picture](../pictures/pi/row-menu-of-a-cloud-session.png)) acts at once, with no confirmation.

| Done where | What happens to the agent | What happens in Pi |
| --- | --- | --- |
| "Archive" on a cloud session in Pi, agent at rest | Archived with its whole family (the Worker's rule). | The session leaves the list at once; the open chat is replaced by the start screen. Sessions of its children leave at the next look (up to 60 s). |
| "Archive" on a cloud session in Pi, agent or a child busy | The Worker refuses (409); the plugin then **stops the agent and every agent below it** (run aborted, schedules, watches and portals removed, sandboxes shut down) and archives again. Seen: a `running` agent became `[stopped archived]`. | The same as above. Nothing says a run was stopped. |
| "Delete…" on a cloud session in Pi | The same as "Archive" (stopping first if busy). Nothing on Cloudflare is deleted. Seen: deleting one session archived its agent and that agent's child. | Pi's own dialog: "Delete “*name*”?" "It goes with everything in it: the places and sessions below, and every thing living there, including ones you can't see. This can't be undone." The session is gone from Pi; the agent appears under "Archive" as a cloud row, restorable. |
| Archived on the page, CLI, Slack, by itself, by a parent, or after seven days | — | Within 60 s the session is archived in Pi. If it was open, the chat is replaced by the start screen with no notice (seen). |
| Restored elsewhere ("Restore", or a message that the agent accepted, or it became busy) | — | Within 60 s the session is back in the list. |
| Pressing a cloud row under "Archive" in Pi | Restored with its family. | The session is un-archived, or made if Pi had none, and opened. Children's sessions return at the next look. |
| Un-archiving a session by Pi's own means | Restored (a 404 from the Worker is ignored). | — |

The "Archive" fold in Pi's list is the plugin's: it hides Pi's own (Pi has no way to add rows to it) and shows one list, newest first, of Pi's archived sessions and the Worker's archived agents, the latter marked with a cloud. An agent shows once even where Pi also has an archived session for it. Left out: agents on runners, and an agent whose parent is also archived ("one archived with its parent comes back with it"). 30 rows, then "More". Empty: "Nothing archived." If the last read of the Worker failed: "Can't reach the cloud, so its list may be out of date." Local rows have a bin ("Delete *name*") and, when archived inside a project, "in *place*"; cloud rows have neither. Every row's button is described "Restores and opens it". While the fold is open and the page visible the list is read every 5 s.

**When they race.** Each session keeps one remembered flag: "its agent was last archived (or restored) to match it". Pi tells the Worker only when the session's archived state differs from that flag; the look changes the session only when the Worker's state differs from the flag. So:

- A change made in Pi is sent to the Worker and the flag is set afterwards. If the Worker can't be reached the attempt is repeated after a backoff; meanwhile the look sees flag and Worker agree and leaves the session as the owner put it.
- A change made elsewhere is followed by setting the flag first and then archiving or restoring the session, so that Pi does not send it back to the Worker.
- A look takes the flags before and after reading the Worker and skips any session whose flag changed during the read: a change made in Pi while the look was reading wins over the (older) list.
- If both sides changed in opposite directions between two looks (archived in Pi and sent; then restored on the page by a message), the Worker's later state wins at the next look: the session comes back.
- If the owner archives in Pi a session whose agent was restored elsewhere seconds earlier, the agent is archived again (stopped first if that restore was a message it is now working on).

```mermaid
stateDiagram-v2
    state "listed in both, flag = not archived" as A
    state "archived in Pi, flag = not archived (Pi must tell)" as B
    state "archived in both, flag = archived" as C
    state "archived on the Worker, flag = not archived (Pi must follow)" as D
    state "restored in Pi, flag = archived (Pi must tell)" as E
    state "restored on the Worker, flag = archived (Pi must follow)" as F
    [*] --> A
    A --> B : "Archive" or "Delete…" in Pi
    B --> C : the Worker archives (after stopping the family if it was busy)
    B --> B : the Worker can't be reached (retried after a backoff)
    A --> D : archived elsewhere
    D --> C : the next look (up to 60 s) archives the session
    C --> E : un-archived in Pi, or a cloud row pressed under "Archive"
    E --> A : the Worker restores
    C --> F : restored elsewhere, or the agent became busy
    F --> A : the next look restores the session
```

Source: `cloud-archive.ts` (`ArchiveSync`, `archiveAgent`, `restoreAgent`), `session-list.ts` (`follow`, `placed`, `restore`, the `before`/`now` guard in `look`), `cloud-sessions.ts` (`remove`), `archive-section.tsx`, `archive-rows.ts`, `test/server.test.ts` ("archives and restores a cloud session's agent with the session, stopping one at work", "…archived or restored elsewhere, telling the agent nothing"), `test/archive-rows.test.ts`; archive while working, archive elsewhere while open, delete, and restore from the fold were seen; the races are read.

### Starting an agent from Pi

On Pi's start screen, under the message box:

- **Where it runs.** A dropdown with accessible name "Where it runs", showing the chosen machine's name and icon. Items: every machine the person may use ("Cloud", "This device", others; an unavailable one is disabled), then "Choose a folder…", or "Choose a repository…" when Cloud is chosen. Picking a machine starts the session in that machine's scratch folder.
- **Repository.** "Choose a repository…" opens Pi's own command menu at "Where it runs › Cloud › Folder on Cloud" with: "Scratch folder" (Current), "Home /cloud", then recent folders, then "Browse…", then "Other machines". Repositories are reached through "Home" or "Browse…": `/cloud` lists one folder per GitHub owner, each holding that owner's repositories (the Worker's list, last worked in first, kept for 60 s). There is no list of repositories by name and no search by repository in this menu itself. The sentence above the box then reads "Work in ~ at Cloud" or the folder. Seen without repositories (the offline Worker has none).
- **Recent folders are other agents.** The recent folders shown are `~/agents/<agent id>`: the folders of sessions made for agents started elsewhere, as bare ids. Picking one and sending a message makes a **second session on that agent**: it shows that agent's whole conversation, the message goes to that agent, and the agent's model is changed to the new session's (seen: `anthropic/claude-opus-5-5` became `anthropic/claude-fable-5`). [menu](../pictures/pi/choose-a-repository-offers-other-agents-folders.png), [result](../pictures/pi/second-session-on-the-same-agent.png)
- **Model and thinking.** Pi's own pickers, listing only models of providers Pi itself is signed in to. The Worker must have a provider of the same name: otherwise the session fails with "Cloud sessions can't use *model*: they have no such model provider."
- **Name.** There is no name field. The session is "Session" until the first message; then Pi names it and the Worker names the agent from the same message. Attachments use Pi's "Attach files".
- **Project.** Pi's "Work without a project" is Pi's own project, unrelated to a cloud-agents *project*. An agent started from Pi is in no cloud-agents project and cannot be put in one from Pi.

Pi's agents and other plugins start agents through the plugin instead (`start({ task, repo?, model?, name? })`): there a repository is `owner/name`, a model is the Worker's `provider/model`, and a name can be given. The session for it is made at once.

> Technical note: the "Where it runs" control has no API of Pi's to stand on. It finds Pi's own "Change location…" command in the page, runs it to get Pi's location page, and re-reads it whenever the sentence above the message box changes. If Pi changes that command the control renders nothing.

Source: `start-where.tsx`, `cloud-machine.ts` (`offered`, `cloudFiles`), `cloud-sessions.ts` (`repositories`, `settled`), `cloud-paths.ts` (`repoIn`, `agentIn`), `server.ts` and `session-list.ts` (`start`), `worker.ts` (`start` tool), `src/pi-session/session-host.ts` (`agentChange`); seen, except a real repository.

### What a cloud session shows

**The conversation** is Pi's own transcript, drawn by Pi, fed by the agent over a socket from Pi's server to the Worker. Pi draws the owner's messages sent from Pi, answers, thinking, and steps ("Ran a command · 1 step · 1 failed", "Used tool_search · 1 step", with a duration and a chevron; a running step shows its tool name, a gist of its arguments and a running timer such as "3m 35s"). The plugin draws only one thing: a message that reached the agent other than through Pi (the Worker's entry kind `cloud.message`), using the shared `chat-model.ts` (`sentRow`) and its own `chat-rows.tsx`:

| What arrived | In Pi | On the page |
| --- | --- | --- |
| The owner's message from the page, CLI or Slack | A bubble on the right like Pi's own, but with no time (Pi's own show "20:43") and no copy or link buttons. [picture](../pictures/pi/cli-message-in-pi-has-no-time-or-sender.png) | A bubble with time and "Copy a link to this message". |
| The same while it waits behind a run | A grey bubble on the **left**, headed "Someone", with "Queued (follow-up)" and no way to cancel or edit. [picture](../pictures/pi/queued-cli-message-is-from-someone.png) | "Queued". |
| Another agent's message (a child's task) | A bubble headed with the sender's **id** ("39613e64-52dc-47cc-9521-c7a1dcd4bb5d"). [picture](../pictures/pi/message-from-another-agent-shows-its-id.png) | The sender's name, linked. |
| A child's report | A folded line with a robot icon: "*Name* finished" or "*Name* ended without an answer", opening to the report. | A report row with the child's name. |
| News from a watch, a schedule's wake, a watchdog note | One muted line: the watched thing as a link (`repo#6`, `repo@abc1234`, a Worker's name) or the source's name, then ": *title*", then any further text. (Read, not seen.) | An event row. |
| Another member's message | A bubble with their name (named only when more than one person wrote; read). | The same. |
| Files attached to such a message | Pictures inline (loaded through Pi), other files as their names, not links. (Read.) | Pictures and file chips. |

What the page shows and Pi does not: a finished turn folded to "Worked for …" (Pi keeps every turn open, with steps folded per group); *made things* under a turn (files sent with `send_file`, before-and-after pairs, started agents with their marks: in Pi a started agent is one `agent_start` step); links to a message; "Earlier conversation, summarized" markers drawn by the page's code (Pi has its own); the red "The run ended: …" line; suggested replies; "Ship", "Review", "Archive", "Next".

What Pi shows and the page does not: "Stopped" with a stop icon under a stopped run ([picture](../pictures/pi/stopped-run-keeps-partial-answer-and-says-stopped.png)); "Start of conversation"; a quote button on each answer; "Queued (steer)" on its own waiting message with **Edit** and **Cancel**.

**Sending.** Enter sends. At rest it starts a run. The bubble shows greyed with "Sending…" until the agent has it.

**Steering.** While the agent works, a message from Pi is a steer: it shows under the conversation, on the right, with "Queued (steer)" and, below it, a pencil ("Edit") and a cross ("Cancel"). Seen. (Pi also has follow-ups; how the owner chooses one was not explored.)

**Stopping.** While the agent works and the box is empty, the send arrow is a square, "Stop". Pressing it ends the run: the partial answer stays, "Stopped" appears under it, the owner's own waiting steer is put back in the message box, and a message another client had queued disappears (seen with one from the CLI; the CLI is told nothing). The agent is `idle`. There is no "Stop it and its agents" in Pi; archiving a busy session does that and more.

**Approvals.** Under the message box of the session whose agent asks, never elsewhere: a heading "Waiting for your approval", then one bordered card per call with the tool's name in bold, its arguments (a lone argument as code, a `bash` command highlighted; several as "name: value" lines), and "Approve" and "Refuse". [picture](../pictures/pi/approval-under-the-message-box.png) Pressing either decides that very call and re-reads the lists; the card goes. Refusing asks for no reason. The card does not say when the approval runs out. Both buttons of every card share one in-flight state. Meanwhile the session's row shows Pi's "Working" mark, the step shows a running timer, the message box offers Stop, and Pi's own "Inbox" still says "0 requests waiting". Approvals of other agents are not shown anywhere in Pi until their session is opened. Seen: approval shown, "Refuse" pressed, the agent answered "Your owner refused this, so it was not run."

**Watches and schedules.** Chips under the message box (below the approvals): an eye and "Watching *repo#6*" (a link that opens GitHub or Cloudflare in a new tab) with a cross "Stop watching *repo#6*"; a calendar and the schedule's words ("Every 1 h", "Weekdays at 09:00", a date and time for a single one) with a cross "Stop the schedule: Every 1 h". Pressing a schedule opens a popover: its words as title, its message, "Wakes the agent only if this script prints something or fails:" and the script if it has one, "Next: Sat 26 Dec, 21:44", and "Last: *when*, woke the agent / nothing to report / the script failed / skipped, the agent was still busy". [picture](../pictures/pi/schedule-chip-and-popover.png) The crosses act at once with no confirmation. *Portals* have no chip in Pi. Chips and cards are read from the list the plugin keeps, refreshed every 5 s while the session's page is visible.

**Files.** Sent from Pi: Pi's "Attach files" and `@` mentions; the agent receives them as mentions, with pictures fitted to its model. Sent by the agent (`send_file`): only the tool step shows; there is no file row, picture or before-and-after in Pi (read). The session's files are under "Add a view" › "Files".

**The model shown.** Pi's pickers show Pi's setting for the session. For a session made for an agent started elsewhere, the plugin picks Pi's name for the agent's model if Pi offers it (seen: "Claude Opus 5.5 (Anthropic)") and otherwise the first model Pi offers; the agent keeps its own model either way. Changing the model or thinking in Pi changes the agent's. A change made elsewhere is shown in Pi if Pi offers that model through the same provider; "whoever chose last wins". If Pi does not offer the agent's model, Pi shows another model's name while the agent runs on its own (inference from `chosenElsewhere` and `showInPi`; not seen). Context, cache and cost under the box are Pi's own, for this conversation.

Source: `cloud-message.tsx`, `chat-rows.tsx`, `chat-model.ts` (`sentRow`, `rowsOf`, `didOf`, `gist`, `isGoing`), `pictures.tsx`, `approvals.tsx`, `watch-chips.tsx`, `watch-label.ts`, `schedule-label.ts`, `fresh-list.ts`, `in-cloud.tsx`, `src/pi-session/session-host.ts` (`submit`, `chosenElsewhere`, `showInPi`), `src/pi-session/input.ts`, `src/agent.ts` (`#connectPi`, `deliver`), `test/chat-model.test.ts`; seen as marked.

### The agents list inside Pi

There is none of the plugin's. Pi's own session list shows cloud sessions among local ones:

- **Mark of a cloud session:** a 16 px cloud before the name, read out as "Cloud". It is a style rule the plugin adds per session id; Pi lets a plugin style only rows of its own kind, and these are Pi's.
- **Order and groups:** Pi's own: "Pinned" (Pi's pin) first, then sessions by when they last did something; Pi's projects if the owner uses them. None of the page's groups ("Pinned" on the page, projects, "No project", "Shared with you"), order (needs you, unread, working), or resting fold.
- **Signs on a row:** the time since it last worked ("now", "3m"), replaced by Pi's animated "Working" mark while a run is in progress, including while it waits for an approval; a blue dot when the session got something new while not open (Pi's own unread, seen after the CLI wrote to an agent). No "?", "!", tick, calendar or eye.
- **Tree:** none. Children are rows like any other.
- **Search:** Pi's "Search" over Pi's sessions.

The shared list model (`agent-groups.ts`: `groupsOf`, `signOf`, `isResting`, `matching`; `agent-tree.ts`: `treeOf`, `familyOf`, `canArchive`, `withLive`; `agent-landing.ts`) is used by the page only. The plugin's `messages.ts` still carries the words of its former list, used nowhere: "Needs you", "Working", "Today", "Yesterday", "Last 7 days", "Older", "1 approval waiting", "Watching for news", "Has a schedule", "Refresh", "Connection".

What Pi can be given instead: the plugin's contract (`tmustier-cloud/contract`) exposes every agent's row (`status`, `activity`, `needsYou`, `replies`, `unread`, `saidThrough`, `pendingApprovals`, `repo`, `parentId`, `watches`, `schedules`, `usageCost`, `pinned`, `target`, times, sharing) and `send`, `seen`, `stop` and the rest, and `docs/extending.md` gives a whole example plugin that puts a "Needs you" group with reply buttons atop the list. That plugin is not installed by anything here. The contract's row has no project, portals, landings, `askedAt` or `seenAt`.

Source: `web.tsx` (`CloudMarks`), `cloud-mark.ts`, `contract.ts` (`AgentRow`), `agent-row.ts` (the page's wider row), `messages.ts`, `docs/extending.md`; seen.

### Sandboxes, machines, the desktop, terminals

- **The Cloud machine.** One thing, "Cloud", beside "This device" under Machines. Its files are a made-up tree: `/cloud` (home) holds the repository owners; `/cloud/scratch/<session>`, `/cloud/agents/<agent>` and `/cloud/uploads/<session>` are inside one agent's sandbox each. A path says whose sandbox it is in; anything else is refused with "Each cloud session has a folder of its own: choose Scratch folder or a repository." Files cannot move between sessions ("Files can't move between cloud sessions."). File changes are not reported ("Cloud sessions don't report file changes."), so Pi's views do not refresh by themselves. Pi cannot open web addresses from the sandbox ("Pi can't open web addresses from a cloud session's sandbox yet.").
- **Files, Changes, Terminals** are Pi's own views under "+" ("Add a view") beside "Chat". Each talks to the session's sandbox and wakes it if it sleeps. A connection nobody uses closes after 2 minutes; one with a terminal after 30 minutes at its prompt, never while the terminal runs a program; checked every 30 s. A terminal whose sandbox stopped is gone: "The sandbox stopped, and its terminals with it." Asking for the terminals of a sleeping sandbox does not wake it. "Changes" shows the repository last worked in below the session's folder (up to 4 levels deep). Seen only failing ("The machine said: This Worker runs without containers…· Retry").
- **Desktop.** "Desktop" in the window's bar while a cloud session shows opens a pane beside the chat: a canvas, a status line ("Starting the desktop…", "Connecting again…", "Trying again: *why*", "This browser can't show it. Use a current Chrome, Edge or Safari."), and a "Keyboard" button, disabled until live. Opening it starts the sandbox's desktop (up to 90 s). The picture goes from the Worker through Pi's server to the page so the token stays on Pi's machine; a viewer more than 4 MiB behind is dropped and reconnects. "On a phone, a tap clicks, one finger scrolls and two zoom" (`CHANGELOG.md` 0.12.0). On a session that is not in the cloud the pane says "This session has no cloud desktop." Seen only failing. [picture](../pictures/pi/desktop-pane-offline-trying-again.png)
- **The agent's own tools.** "A cloud session's own agent gets none of Pi's tools for things: no widgets, documents, canvas" (`docs/extending.md`). It has the cloud agent's tools (bash, `agent_start`, `schedule`, …), not Pi's.

Source: `cloud-machine.ts`, `sandboxes.ts`, `cloud-repositories.ts`, `desktop-pane.tsx`, `desktop-session.ts`, `socket-relay.ts`, `test/sandboxes.test.ts`, `test/cloud-sessions.test.ts`.

### What Pi can do that the page cannot, and the reverse

| Only in Pi | Only on the page |
| --- | --- |
| Edit or cancel a steer that the agent has not taken yet | Marks, "Needs you", "Unread", "Working" filters and counts |
| "Stopped" shown under a stopped run | The status line (what it does now, how the last run ended) |
| Browse and edit the sandbox's files; terminals; Pi's Changes view | Families: children under their parent, "*N* agents", one mark for all |
| `@` mentions of Pi's files, people, sessions | Projects, moving an agent, sharing with the workspace |
| Archive a working agent in one press (by stopping it and its children) | Suggested replies, "Yes"/"No" from the list, "Ship", "Review", "Next" |
| "Delete…" (which archives) | Approvals of every agent in one place; the approval's deadline |
| Local sessions and cloud sessions in one list; Pi's projects and sharing of a session | Portals; landings ("PR 12 open"); files and pictures the agent sent; before and after |
| Pi's agents driving cloud agents (`agents`, `start`, `send`, `wait`, `abort`, `stop`) | "Mark as unread", seen across devices; notifications |
| Another plugin drawing agents anywhere in Pi (`tmustier-cloud/contract`) | Reading an archived agent without restoring it; agents on runners; other members' shared agents |
| Rename and pin that stay private to Pi (the agent is untouched) | Rename and pin of the agent; "Compact the conversation"; "Stop it and its agents"; Usage; search across messages |

### The agent's states, as Pi shows them

The situations are those of [agent-states](../foundations/agent-states.md#the-same-states-place-by-place). "Row" is Pi's session row. "Tool" is what Pi's agents and other plugins read (`agents`, the contract's rows), which nothing draws by default.

| Situation | Pi's row | In the open session | Pi's word | Tool / contract row |
| --- | --- | --- | --- | --- |
| Working | cloud, name, animated mark in place of the time | live steps with timers; Stop | "Working" (the mark's name) | `status: running`, `activity` |
| Waits for an approval | **the same as working** | "Waiting for your approval" card under the box; the step's timer runs; Stop offered | "Waiting for your approval" | `waiting_approval`, `needsYou: approval`, `approvals: n` |
| Asked a question (owed) | time; Pi's blue dot if it ended while the session was closed | the answer; nothing more | — | `idle`, `needsYou: question`, `replies` |
| Finished, not yet seen | the same | the answer | — (Pi's dot is Pi's) | `idle`, `unread: true` |
| Finished, seen | time | — | — | `idle` |
| Finished, all branches landed | time | — | — | `idle` (no landings in the row) |
| Finished, waiting on the world | time; no sign | chips "Watching …", "Every 1 h" under the box | "Watching", the schedule's words | `watches`, `schedules` |
| Failed (owed) | time (not seen) | Pi's own error row (not seen) | — | `failed`, `needsYou: failure` |
| Run stopped with Stop | time | "Stopped" under the partial answer | "Stopped" | `idle` |
| Agent stopped as a whole | time | "Stopped" (seen after an archive that stopped it, then restore) | "Stopped" | `stopped` |
| Child asked something (not owed) | a row of its own; Pi's dot | its answer | — | `idle`, `parent` |
| Quiet for 3 days | time ("3d") | — | — | `idle` |
| Archived | not in the list; under "Archive" with a cloud and the time since | cannot be opened without restoring | "Archive", "Restores and opens it" | left out unless `archived: true` is asked; then `archived: true` |
| On a runner | nowhere | — | — | listed, `session` absent |

Words that differ:

| Thing | The page | Pi |
| --- | --- | --- |
| An agent | "agent" | "session" (the plugin's own text says "agent" in "What should the agent do?", "Stops … the agent", "Wakes the agent only if…") |
| The sandbox as a place | "sandbox" (Settings, Desktop) | the machine "Cloud"; "Where it runs" on the start screen and "Where it works" in a session |
| An agent with no repository | "No project" / no repository | "Scratch folder" |
| The connection | sign-in | "Cloud agents" (the thing), "Connected to *url*" |
| Heading of an approval | "Waits for your approval" (row), card | "Waiting for your approval" |
| A waiting message | "Queued", "Sending to the running agent" | "Queued (follow-up)", "Queued (steer)" |
| A child's report | report row | "*Name* finished" / "*Name* ended without an answer" |
| Putting away | "Archive" (refused while busy) | "Archive" (stops, then archives); "Delete…" (the same) |
| Permission levels | own, shared to read, shared to prompt | "Read", "Run agents", "Configure" |

### Starting

A message in a cloud session, in the five phases. Nothing is captured before the press but Pi's own draft. The plugin adds nothing to the box of a running session except the block below it.

### Ending at once

Nothing in a cloud session ends locally: every message goes to the agent. "Where it runs" on the start screen, folding "Archive", opening a schedule's popover and opening the Desktop pane are local and start nothing (the Desktop pane wakes the sandbox).

### Becoming a run

At Enter the message leaves Pi's page for Pi's server and from there over the session's socket to the agent. It shows greyed with "Sending…" until the agent has stored it. From Pi it does not go through the Worker's message route: the agent takes it straight from the session link, marks the run as *owed* to the owner, clears `stopped` and any pending self-archive, notes that the owner wrote (which moves the row up on the page), and on a first message names the agent. If the session has no working link to the Worker the message stays at "Sending…" (seen when not connected).

```mermaid
stateDiagram-v2
    [*] --> typing
    typing --> sending : Enter ("Sending…")
    sending --> working : the agent has it (at rest: a run starts)
    sending --> queued_steer : the agent is working ("Queued (steer)", Edit, Cancel)
    queued_steer --> typing : Edit, or Stop (the text returns to the box)
    queued_steer --> [*] : Cancel
    queued_steer --> working : the agent takes it at its next step
    working --> waits_for_approval : a gated call (card under the box)
    waits_for_approval --> working : Approve, Refuse, or 24 hours
    working --> answered : nothing left to do
    working --> stopped : Stop ("Stopped", partial answer kept)
    waits_for_approval --> stopped : Stop
    sending --> sending : no link to the Worker (stays for good; lost at reload)
    answered --> [*]
    stopped --> [*]
```

### While the agent works

Steps and the answer stream into Pi's transcript. The row shows the working mark. The owner can steer, stop, change model or thinking, open Files, Terminals, Changes or Desktop, decide an approval, end a watch or schedule, go to another session, or close Pi. Messages from the page, CLI, Slack and other agents appear in the same conversation as the plugin's rows.

### When it ends

The answer is there; the row shows the time again, and a blue dot if the session was not open. Nothing in Pi says whether the answer asks something. On the Worker the run is judged and may alert Slack and push as for any owed run; Pi takes no part. The Worker's *seen through* is not moved by reading in Pi (seen: three agents opened and read in Pi stayed `unread: true`, `needsYou: question`; [the page at that moment](../pictures/pi/the-page-for-the-same-agents-needs-you-3-unread-3.png)).

Source: `src/agent.ts` (`#connectPi` `onMessage`, `#runAsked`, `#nameFromMessage`, `#piSessionWorks`), `src/pi-session/session-host.ts` (`submit`), `cloud-sessions.ts` (the `session-runner` contribution); seen.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Pi's page has its own narrow layout: at 390×844 the list is behind a "Projects and sessions" button, and "Desktop" sits in the title bar before the session's name, which is cut ("second session on t…"). The plugin's block (approvals, chips) is under the message box at every width. [picture](../pictures/pi/narrow-390-cloud-session.png) Pi can also be opened from a phone through Pi's remote access; not tried. | No effect seen on a run. |
| The agent's state | Working and waiting for an approval look alike in the list. At rest, needs you (question, failure) and unread are not shown. Stopped shows "Stopped" in the chat. Archived: no session; under "Archive". | A run ending or an approval arriving changes the open session within seconds (the transcript is live; the card within 5 s). Other sessions' rows show only working or not. |
| Whose agent | Own agents only. Another member's shared agent has no session. Within Pi, a person's role on the "Cloud agents" thing decides: without "Run agents" the plugin's block under the box does not render at all (inference: `InCloud` waits for the `use` tick), and the Desktop is refused. Pi's own "Share…" of a session lets other people of that Pi write to the agent as the owner. | A role removed while a desktop is open closes it ("forbidden"). |
| Kind of agent | Started by the owner or by another agent: no difference in the row; a child's first message is headed with its parent's id. In a sandbox: a session. On a runner: nothing. In a repository: the session's folder is `/cloud/agents/<id>` and "Changes" finds the repository below it; in none: "Scratch folder". A cloud-agents project is invisible. | A session's place never changes after its first start. |
| Keys held | Pi's own: Enter sends; the rest of Pi's shortcuts were not explored. The plugin defines none. | — |

## Cancel and interrupt

| Event | Before it becomes a run (typed, or "Sending…") | While the agent works |
| --- | --- | --- |
| Stop | Nothing of the plugin's to stop. A message stuck at "Sending…" (no link to the Worker) has no cancel, and the message box is absent from that screen (seen). | The square in the message box, "Stop": the run ends, the partial answer stays, "Stopped" shows, the owner's untaken steer returns to the box, a message queued from elsewhere is withdrawn and vanishes. The agent is `idle`. "Stop it and its agents" does not exist in Pi; `cloud-agents stop`, `!stop` or the page's menu stop it from outside and Pi shows the run ended ("Stopped" seen after an archive stopped it). Pi's agents can call `abort` and `stop`. |
| Sending another message meanwhile | Pi's own ordering of its messages; not explored. | From Pi: a steer, shown "Queued (steer)" with Edit and Cancel until taken. From the page, CLI, Slack or an agent: a bubble on the left headed "Someone" with "Queued (follow-up)", with no controls (seen); once taken it is drawn on the right as the owner's, without a time (read; the at-rest form was seen). [picture](../pictures/pi/queued-cli-message-is-from-someone.png) |
| Going elsewhere in Pi (another session, Settings, the start screen) | A draft is Pi's to keep; not explored. | The run goes on. The row shows the working mark, then the time and Pi's dot. The plugin's 5 s list refresh stops when no cloud session's box and no open "Archive" fold is on screen. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not applicable at rest. | The answer appears. A question shows as an ordinary answer: no replies, no mark. A failure was not seen. Text being typed stays in the box (Pi's own). |
| An approval or another agent's question arrives | For this session: the card appears under the box within 5 s and pushes the page's lower part up; the box keeps its text. For another session: nothing in Pi shows it; Pi's "Inbox" stays at "0 requests waiting". | The same. The owner learns of another agent's approval in Pi only by opening that session (or through Slack or web push, which the Worker sends regardless). |
| The agent is woken by something else (a schedule, a watch, a child's report, another person) | The session's row turns to the working mark; in the open session a muted event line or a "*Name* finished" fold appears and a run starts. A message typed meanwhile becomes a steer. | The event or report is queued behind the run and shows when taken (read). |
| Reload (of Pi's page) | A message at "Sending…" with no link to the Worker is lost: the session reloads empty (seen). Otherwise Pi's own draft handling. | The run goes on; the page reloads the transcript from Pi's server. The plugin's list is read again at once. |
| The page is hidden or closed and shown again; Pi itself is closed | Hidden page: the plugin's 5 s refresh stops and runs at once on return. | Hidden page: the same. **Pi closed** (its server stopped, the Mac asleep): the agent works on and finishes; the Worker checks every 15 s that the run is still going so the platform does not evict it. Seen: a run started in Pi, Pi stopped 5 s later, the agent went on `running` for a minute and ended `idle`; after Pi was started again the session showed the whole answer. While Pi is closed nothing is matched: agents started, archived or restored meanwhile show up to 60 s after Pi runs again (new ones if at least 2 minutes old). |
| The network is lost, the Worker can't be reached, or the stream goes silent | The message stays "Sending…". Requests to the Worker give up after 20 s. | The session's link closes after 60 s of silence and Pi's own reconnection applies (not seen). The look fails silently (server log only). "Archive" says "Can't reach the cloud, so its list may be out of date." Chips and cards keep their last state with no sign of age. The Desktop says "Trying again: *why*"; terminals "Connecting again…". An archive or restore made in Pi is retried after a backoff. |
| The sign-in runs out (the Worker's token is revoked or replaced) | As when not connected: "Sending…" for good. | The only place that says so is Settings › "Cloud agents": "The Worker answered 401 Unauthorized" in red under "Connected to *url*". Sessions, chips and the look fail without a notice. The fix is to enter a token again. Pi's own sign-in is Pi's matter. |
| The same agent is open on a second device or tab, or another member prompts it | Two pages of one Pi: Pi's own sharing of a session; both see the same transcript. | **The page and Pi:** both show the run live; a message from the page appears in Pi as described above; Stop on either ends it. **Two Pis on one Worker** (read): each makes its own session for every agent; an agent holds one Pi link at a time, and a new connection closes the last one, so the two take the link from each other whenever either reconnects. Each Pi's archive of a session archives the agent, and the other Pi follows within 60 s. Model: "whoever chose last wins". **Two sessions of one Pi on one agent** (seen, through the folder picker): both show the conversation; the second took over the model. |
| The target changes underneath: archived, restored, renamed, moved, stopped by its parent, its sandbox replaced | Archived elsewhere while open in Pi: within 60 s the session is archived and the screen changes to the start screen with no notice (seen); text in the box at that moment was not tested. A message sent in the window before the look reaches the agent, which makes it busy and so restores it; the look then finds nothing to do (read). | Archiving elsewhere is refused while it works, so this arises only with Pi's own "Archive", which stops it. Renamed on the page: Pi's session keeps its old name for good; renamed in Pi: the agent keeps its name (seen: "Kid" stayed "Kid" on the Worker). Pinned in Pi: not pinned on the Worker (seen), so Pi's pin does not protect it from the seven-day archive. Moved to a project: invisible. Stopped by its parent: the run ends. Sandbox replaced: terminals are gone ("The sandbox stopped, and its terminals with it."); files are the last backup. |
| The window changes | Pi's layout is Pi's. The plugin's block is in the flow under the box and scrolls with it. | An approval's card under the box takes room from the conversation above it; its arguments scroll inside 16rem of height (`approvals.module.css`; seen with two short lines). |

After Stop the owner is left in the session with their steer back in the box. After an archive (from either side) they are on Pi's start screen. After a failed connection they are left with a session that says "Sending…" and nothing else.

## Interactions with other systems

**Access and sharing.** The Worker sees one caller: the owner whose token Pi holds. Everything anyone does in that Pi is done as that owner, at their cost. Inside Pi, the role on "Cloud agents" gates the plugin's own controls (Viewer: read the lists; Participant: start, message, stop, decide approvals, end watches and schedules, desktop; Admin: address and token), and Pi's sharing of a session gates the chat. A session's own agents get at most a Participant's reach, and none of their tools decides an approval. The cloud-agents *shared* state of an agent is in the contract's row but shown nowhere; other members' shared agents are not fetched.

**What is kept, and where.** On the Worker: the agent, its conversation, approvals, schedules, watches. In Pi's store on Pi's machine: the Worker's address; the token (in Pi's vault, never sent to a page); the last lists of agents and approvals with when they were read and the last error; per session, its *placement* (unknown, here, or cloud; the connection; the agent's id when it differs from the session's; the archived flag); the session's own name, pin, project and unread state; whether the "Archive" fold is open (per page). In the page: nothing of the plugin's but a timestamp of the last list request.

**Parents and children.** Each is a session; no link between them in the list. Archiving a parent's session archives the children's agents at once and their sessions within 60 s. Restoring from "Archive" restores the family; the children are not listed under "Archive" while their parent is archived too. A child's first message shows its parent's id as the sender.

**Archived agents.** See the table above. Not readable without restoring. Pi's "Archive" fold replaces Pi's own.

**Offline and reconnection.** Nothing is queued by the plugin. The look and the list refresh simply fail and try again at their next tick; archive changes made in Pi are retried. No part of the plugin's UI says the lists are old except the "Archive" fold's note.

**Other devices and members.** See the interrupt table. The Worker's *seen through* is never written from Pi's own parts (the contract has `seen`, used by nothing shipped), so reading in Pi clears nothing on the page or phone.

**Notifications and unread.** Pi has its own dot per session for "something new since you last had it open". It is not the Worker's *unread*: it lights for runs that are not *owed* (a child's) and does not light the page. The Worker's alerts (Slack, web push) go out for runs started from Pi as for any owed run, because nothing tells the Worker the owner is looking at the session in Pi.

**Slack, the command line and Pi.** A message from Slack or the CLI to an agent shows in its Pi session as the owner's. An agent started from Pi can be driven from the CLI and the page like any other. Pi's "Use the cloud-agents CLI's sign-in" reuses the CLI's stored address and token.

**Phone and desktop.** Pi's own layouts. The plugin has no width-dependent behaviour except the Desktop pane's touch handling.

**Keyboard and assistive technology.** The cloud mark is announced "Cloud" before the name. The approvals block is a section with a level-2 heading "Waiting for your approval". Chips' crosses are named "Stop watching *x*" and "Stop the schedule: *when*". Archive rows are buttons described "Restores and opens it"; the cloud in them is an image named "Cloud". The Desktop canvas is focusable and named "Desktop"; its status line has role `status`. "Approve" and "Refuse" do not name the tool they decide.

## Edge cases

- **"Cloud" before connecting.** Described above: a dead session and a lost message, and an agent called "Pi session" left on the Worker.
- **A session started on Cloud and never sent to.** The agent is made when the session first starts, not at the first message: opening the start screen's session creates an idle "Pi session" agent, which the page lists under that name.
- **Two sessions, one agent.** Through the folder picker (seen). Deleting or archiving either archives the agent; the other session follows at the next look only if it is the one the plugin happens to find first for that agent, otherwise it stays listed on an archived agent (inference from `placed` keeping one session per agent).
- **A long family.** An agent that starts twenty children gives twenty sessions in Pi's list, each named by its task, with no grouping.
- **Names drift.** The session's name is the agent's name at the moment the session was made, usually 2 to 3 minutes after the agent started. If the first run is longer than that, the *judge*'s title comes later and Pi keeps the first 60 characters of the task for good (read; the offline Worker has no judge, and its sessions kept names such as "Email someone /tool_search {"query":…").
- **Approve with stale lists.** The card is drawn from a list up to 5 s old. Deciding a call that was already decided elsewhere gives the Worker's refusal as a red line under the cards.
- **A viewer of the Pi.** Sees cloud sessions in the list and, where Pi shares the session, the chat, but none of the plugin's block.
- **The model Pi lacks.** An agent on a provider Pi is not signed in to is opened with Pi's first model shown.
- **A second look while one runs** cannot happen; looks, restores and starts queue behind each other, so a slow Worker (20 s timeout per request) delays a restore the owner pressed.
- **Agents left out of "Archive".** A child archived together with its parent is hidden there; if the parent is later restored by a message (which restores one agent only, per [agent-states](../foundations/agent-states.md#archived-and-how-an-agent-gets-there-and-back)) the child is archived, has no session, and now shows under "Archive".
- **`docs/extending.md` says** the contract's list "holds the agents other members of the workspace shared too". The plugin does not ask the Worker for them.

## Open questions and verification

Seen in `npm run dev:pi` (Pi Roam 1.11.0, plugin 0.21.0, offline Worker), 1440×900: not connected and connected settings; "Where it runs" with "Cloud", "This device", "Choose a folder…" / "Choose a repository…"; a cloud session from the start screen; "Sending…" for good before connecting and the message lost at reload; naming from the first message; a CLI message in an open session; a long run with Stop, a steer with "Queued (steer)", Edit and Cancel, a CLI message as "Someone · Queued (follow-up)", "Stopped" with the partial answer and the steer back in the box; four agents started from the CLI appearing between 2 and 3 minutes later, the child as a sibling; an approval's card, "Refuse", and the "Working" mark and "Inbox, 0 requests waiting" meanwhile; a schedule's chip and popover; a child's report as "Kid finished" and its first message headed by its parent's id; archiving from the CLI while the session was open in Pi; the "Archive" fold with a cloud row; "Archive" in Pi on a working agent (`[stopped archived]`); restore from the fold; rename and pin in Pi not reaching the Worker; the folder picker's `~/agents/<id>` entries and the second session on one agent with its model change; "Delete…" archiving the agent and its child; Pi stopped mid-run and started again; the Desktop pane and Files view failing for want of containers; the page (`http://localhost:8788`) beside it showing "Needs you 3 · Unread 3" for agents read in Pi. At 390×844: one cloud session's chat.

Read, not seen: a real repository start; Files, Changes, Terminals and the Desktop working; a watch chip and an event line; a failed run; another member; a Viewer or Participant who is not the owner; two Pis; every archive race; the Worker unreachable mid-session; a token revoked; German wording (the plugin has `en` and `de`); Pi's remote access from a phone; how Pi's own draft, follow-up choice and shortcuts behave.

`main` has moved since `503c472` in this folder: `agent-groups.ts` and a new `awaited.ts` (a "waiting" ring in the page's list), `watch-label.ts` (`isWorkerWatch`), `timeline.ts` (a `speed` field) and `src/pi-session/session-host.ts` (model selection when Pi changes the thinking level). None of it changes what is described here; the list changes are the page's.

What looks wrong (each is an entry in [raw/pi.md](../raw/pi.md)):

- "Archive" in Pi stops a working agent and its children, removes their schedules and watches, and archives, in one press with no confirmation; the page refuses the same act.
- "Delete…" on a session archives a whole family behind a dialog that says "This can't be undone" about something else.
- A cloud session started before a Worker is connected hangs at "Sending…" and loses the message.
- The folder picker offers other agents' folders as bare ids; choosing one makes a second session on that agent and changes its model.
- Reading in Pi marks nothing seen: the page and Slack treat everything read in Pi as unread and unanswered.
- Pi shows nothing of *needs you*: a question, a failure, and other agents' approvals are invisible in the list, and an approval looks "Working".
- An agent started elsewhere takes 2 to 3 minutes to appear; an agent archived elsewhere while open vanishes from under the owner without a word.
- A queued message from elsewhere is "Someone", on the left; an agent's message is headed with an id; a message from the page has no time.
- Children are loose rows; names, pins and renames do not travel either way; cloud-agents projects, portals, sent files and landings do not exist in Pi.
- "Connected to *url*" shows while every request is refused.
- Failures of the look, of a session's link and of the token show only in a server log or in Settings.
- The plugin carries a list model and words it no longer uses, and its own `docs/extending.md` and the foundations here describe a Pi list that does not exist.

Verified against tmustier/cloud-agents commit `503c472`
