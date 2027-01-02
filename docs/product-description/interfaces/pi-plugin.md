# The Pi plugin

How agents, runs, approvals, schedules, watches and archiving appear inside Pi (Pi Roam, the coding agent) through the two plugins in `clients/pi-roam/`. Words in *italics* are defined in the [glossary](../glossary.md). States are in [agent-states](../foundations/agent-states.md), runs in [the turn model](../foundations/turn-model.md).

## Summary

Two plugins in `clients/pi-roam/` put cloud agents in Pi, and neither adds a cloud-agents screen.

**The core (`cloud/`, `tmustier.cloud`)** draws nothing in an app’s layout. It makes each agent a **Pi session**, in Pi’s own session list and Pi’s own chat with Pi’s own message box; adds a machine called “Cloud” to Pi’s machines; raises each question and each call that waits for a yes as a **request** of that session, which Pi’s Inbox counts and answers; serves the files agents send; gives Pi’s own agents tools to start and steer cloud agents; and has a settings form (“Cloud agents”) for the Worker’s address and token. Any plugin’s screen that shows Pi’s sessions and requests shows cloud agents with it.

**The look (`cloud-coding/`, `tmustier.cloudcoding`)** is how they appear in Pi’s coding app, built on the core’s contract alone and optional: a small cloud before a session’s name, coloured while its agent waits for the reader; a choice called “Where it runs” under the message box of Pi’s start screen; cards in the chat for the agent’s questions, plan, topics, sent files, started agents and schedules; a block under a cloud session’s message box with likely replies, approval cards and chips for watches and schedules; a “Desktop” button and pane; archived agents in Pi’s “Archive” fold; and a renderer for messages that reached the agent from somewhere other than Pi.

Pi still shows a smaller state model than the page. Pi’s list has no *status line*, no family tree, no projects, no filters and no landings. A child agent is a session beside its parent. Pi’s unread dot is Pi’s own: showing a cloud session in Pi tells the Worker its owner has seen it, but reading it on the page or the phone does not clear Pi’s dot.

Two more differences matter. “Archive” follows the agent’s family; if the Worker refuses because someone is busy, the session returns. “Delete…” removes the Pi session, not the agent.

What an agent’s row, its family, a chat and a schedule are lives in `clients/pi-roam/shared/`, which the Worker, the web page and both plugins import; neither plugin has a separate list or chat screen.

Source: `clients/pi-roam/cloud-coding/web.tsx`, `clients/pi-roam/cloud/CHANGELOG.md`, `clients/pi-roam/cloud/README.md`.

## The simple case

The owner opens Pi. The left column (“Projects and sessions”) has “New”, “Search”, the sessions, and “Archive”. The start screen asks “What do you want to do?”, with “Work without a project”, a message box “Message Pi…”, and under it three controls: “This device” with a laptop icon, the model and the thinking level.

The owner presses “This device”. A menu lists the machines: “Cloud” (cloud icon), “This device”, and last “Choose a folder…”. They pick “Cloud”; the control now reads “Cloud”, and the menu’s last item becomes “Choose a repository…”. They type “Hello from Pi” and press Enter.

Pi opens a session. In the list a row appears with a cloud icon and the name “Session”, then “Hello from Pi” once the first message has named it. The chat shows “Start of conversation”, the message as a bubble on the right with its time, and the answer on the left with copy and quote buttons and a time. While the agent works the row shows an animated mark in place of the time and the Send arrow is a Stop square. Under the message box: the model, the thinking level, a “Where it works” button, context, cache hit rate and cost. In the title bar: “Desktop”.

On the Worker this is an ordinary agent with the session’s id, named “Hello from Pi”; `cloud-agents ls` and the page list it at once. It keeps working if Pi is closed.

## The interaction, event by event

### Connecting Pi to a Worker

Pi has one thing of the plugin’s kind, “Cloud agents”, at Global; it cannot be removed or moved (“Part of this workspace: it can’t be removed or moved.”). Settings (the cog) › “Cloud agents” shows “Not connected to a cloud-agents Worker yet.”, two fields with placeholder labels “Worker address” and “API token” (a password field), “Save” (disabled until both are filled) and “Use the cloud-agents CLI’s sign-in”.

“Use the cloud-agents CLI’s sign-in” reads `~/.config/cloud-agents/config.json` on the machine running Pi. Pi keeps the address and a vault reference, rejecting invalid tokens before creating sessions. “Configured for *url*” means the address and token are stored. A refused refresh can leave that line and the last good lists in place, with the Worker’s error under the form.

```mermaid
stateDiagram-v2
    [*] --> not_connected : "Not connected to a cloud-agents Worker yet."
    not_connected --> connected_ok : Save, or "Use the cloud-agents CLI's sign-in", and the first read succeeds
    not_connected --> connected_failing : the same, and the Worker refuses or can't be reached
    connected_ok --> connected_failing : a later read fails (the last list is kept, the error is stored)
    connected_failing --> connected_ok : a later read succeeds
    connected_ok --> connected_ok : Save again (token replaced in the vault, address changed)
```

Who may do what is Pi’s role on the connection: a Viewer gets “Read”, a Participant “Run agents”, an Admin (people only) “Configure”.

There is no Disconnect. In the start screen’s “Where it runs” dropdown, “Cloud” is disabled until the connection has a URL and token. This isn’t a live check: a token may have been revoked, or the Worker may be down.

Source: `clients/pi-roam/cloud/connection-settings.tsx`, `clients/pi-roam/cloud/server.ts`, `clients/pi-roam/cloud/connection.ts`, `clients/pi-roam/cloud/worker-api.ts`, `clients/pi-roam/cloud/contract.ts`.

### How agents become Pi sessions

Every agent of the owner that is **not archived** and **not on a runner** gets one Pi session, wherever it was started. There are three ways one comes to be.

1. **Started in Pi on the Cloud machine.** The session exists first; the agent is made when the session first starts, with the session’s own id, in the folder `/cloud/scratch/<session id>`. It starts idle with the name and task “Pi session”; the first message becomes its task and its name (the first 60 characters).
2. **Started in Pi in a repository** (“Choose a repository…”, then a folder `/cloud/<owner>/<name>`). When the session first starts, the plugin asks the Worker for a new agent in that repository (no task), gets back an id different from the session’s, and moves the session’s folder to `/cloud/agents/<agent id>`.
3. **Started anywhere else** (the page, Slack, the CLI, another agent, a schedule’s parent). The plugin’s server makes a session for each agent it has none for whenever it reads the Worker’s list (every 60 seconds, and every 5 while a page shows a cloud session): named with the agent’s name at that moment (cut at 200 characters), on the Cloud machine, in `/cloud/agents/<agent id>`, with Pi’s name for the agent’s model if Pi offers that model and otherwise the first model Pi offers, thinking “medium”.

Pi stays connected to a cloud agent **only while its session is open, the agent works or waits for a yes, and for five minutes after**, matching Pi’s own session lifecycle rather than holding a socket open to every listed agent (which would keep each Durable Object awake and billed). An agent that worked elsewhere is looked at once on the next refresh so Pi’s list shows when it last worked.

Agents that do not become sessions:

| Agent | In Pi |
| --- | --- |
| Archived | No session. Listed under “Archive” with a cloud; pressing it restores and opens it. An archived agent cannot be read in Pi without restoring it. |
| On a runner (`runner:<id>`) | Nowhere: no session, not under “Archive”. |
| One that Pi is having made for a session of its own (way 2) | No second session: while that runs, the look and the list’s read leave unknown agents alone, and the session it was made for is recorded as its own. |
| Another member’s, shared with the owner | Not shown. The plugin asks the Worker for the owner’s own agents only. |

> Technical note: in way 2 the new agent is on the Worker before Pi has recorded which session it belongs to. Pi counts the makings it has under way (`settling.ts`): a read of the Worker’s list that overlaps one makes no session for an agent it doesn’t know, and the next read does. An agent started on the page, in Slack or by another agent gets its session with the next read of the list: within 5 seconds while a page shows a cloud session, within a minute otherwise. An agent started through the plugin’s own `start` (by one of Pi’s agents or another plugin) gets its session at once.

Each child agent becomes a session of its own, at the top level of Pi’s list, beside its parent. Nothing in Pi says which session started which, except the parent’s conversation (“*Name* finished”).

```mermaid
stateDiagram-v2
    [*] --> unknown : a session exists in Pi, never started
    unknown --> here : first start, on This device or another machine of Pi's
    unknown --> cloud_own : first start on Cloud in "Scratch folder" or "Home" (the agent has the session's id)
    unknown --> cloud_repo : first start on Cloud in a repository's folder (the Worker makes an agent with its own id)
    unknown --> cloud_own : a new session started on a recent agent folder gets its own scratch folder
    [*] --> cloud_adopted : the 60 s look, restore from "Archive", or the plugin's start made the session for an agent
    cloud_own --> gone : delete the session, forget the placement
    cloud_repo --> gone : the same
    cloud_adopted --> gone : the same
    here --> gone : the session is deleted
```

Where a session runs is settled once. Choosing another machine later does not move it.

Source: `clients/pi-roam/cloud/session-list.ts`, `clients/pi-roam/shared/agent-tree.ts`, `clients/pi-roam/cloud/cloud-sessions.ts`, `clients/pi-roam/cloud/placements.ts`, `clients/pi-roam/cloud/cloud-paths.ts`, `clients/pi-roam/cloud/worker-api.ts`, `src/index.ts`, `src/agent.ts`.

### The 60-second look

One loop on Pi’s server, for as long as Pi runs, whether or not any page is open: wait 60 s; read every agent from the Worker (archived ones too); for each agent with no session, make one if it qualifies; for each agent whose session’s archived flag differs from the agent’s, make the session follow the agent. Looks, restores and starts run one at a time.

A failed list read leaves the sessions untouched and is logged on the Pi server. A failure opening or matching one agent is logged with its id; Pi goes on to the next agent in the same pass. The failed one can be tried again at the next look.

The look never renames a session, never removes one whose agent has gone, and never moves one.

> Technical note: the Worker checks for quiet families periodically when serving lists (`Control.pageList`, 60 s). A running Pi can keep that check active without a browser open.

Source: `clients/pi-roam/cloud/session-list.ts`, `clients/pi-roam/cloud/pause.ts`, `src/control.ts`.

### Archive and restore, both ways

Pi’s own “Archive” on a session’s row menu (“Pin”, “Rename”, “Move…”, “Share…”, “Settings”, “Archive”, “Delete…”) acts at once, with no confirmation.

| Done where | What happens to the agent | What happens in Pi |
| --- | --- | --- |
| “Archive” on a cloud session in Pi, agent at rest | Archived with its whole family (the Worker’s rule). | The session leaves the list at once; the open chat is replaced by the start screen. Sessions of its children leave at the next look (up to 60 s). |
| “Archive” on a cloud session, agent or child busy | The Worker refuses. The plugin does not stop anyone. | Pi undoes the local archive. The session returns to the list; there is no extra confirmation. |
| “Delete…” on a cloud session | Neither agent nor children are archived or stopped. | Pi deletes its session and the plugin forgets the placement. A still-listed agent can get another session at a later look. |
| Archived on the page, CLI, by itself, by a parent, or after two days | — | Within 60 s the session is archived in Pi. If it was open, the chat is replaced by the start screen with no notice. |
| Restored elsewhere (“Restore”, or a message that the agent accepted, or it became busy) | — | Within 60 s the session is back in the list. |
| Pressing a cloud row under “Archive” in Pi | Restored with its family. | The session is un-archived, or made if Pi had none, and opened. Children’s sessions return at the next look. |
| Un-archiving a session by Pi’s own means | Restored (a 404 from the Worker is ignored). | — |

The “Archive” fold in Pi’s list is the plugin’s: it hides Pi’s own and shows one list, newest first, of Pi’s archived sessions and the Worker’s archived agents, the latter marked with a cloud. An agent shows once even where Pi also has an archived session for it. Left out: agents on runners, and an agent whose parent is also archived (“one archived with its parent comes back with it”). 30 rows, then “More”. Empty: “Nothing archived.” If the last read of the Worker failed: “Can’t reach the cloud, so its list may be out of date.” Local rows have a bin (“Delete *name*”) and, when archived inside a project, “in *place*”; cloud rows have neither. Every row’s button is described “Restores and opens it”. While the fold is open and the page visible the list is read every 5 s.

**When they race.** Each session keeps one remembered flag: “its agent was last archived (or restored) to match it”. Pi tells the Worker only when the session’s archived state differs from that flag; the look changes the session only when the Worker’s state differs from the flag. So:

- A change made in Pi is sent to the Worker and the flag is set afterwards. If the Worker can’t be reached the attempt is repeated after a backoff; meanwhile the look sees flag and Worker agree and leaves the session as the owner put it.
- A change made elsewhere is followed by setting the flag first and then archiving or restoring the session, so that Pi does not send it back to the Worker.
- A look takes the flags before and after reading the Worker and skips any session whose flag changed during the read: a change made in Pi while the look was reading wins over the (older) list.
- If both sides changed in opposite directions between two looks (archived in Pi and sent; then restored on the page by a message), the Worker’s later state wins at the next look: the session comes back.
- If a message has just restored an agent, a new Archive request from Pi still has to pass the Worker’s busy check.

```mermaid
stateDiagram-v2
    state "listed in both, flag = not archived" as A
    state "archived in Pi, flag = not archived (Pi must tell)" as B
    state "archived in both, flag = archived" as C
    state "archived on the Worker, flag = not archived (Pi must follow)" as D
    state "restored in Pi, flag = archived (Pi must tell)" as E
    state "restored on the Worker, flag = archived (Pi must follow)" as F
    [*] --> A
    A --> B : Archive in Pi
    B --> C : the Worker accepts Archive
    B --> A : the Worker refuses a busy family and Pi restores its session
    B --> B : the Worker can't be reached (retried after a backoff)
    A --> D : archived elsewhere
    D --> C : the next look (up to 60 s) archives the session
    C --> E : un-archived in Pi, or a cloud row pressed under "Archive"
    E --> A : the Worker restores
    C --> F : restored elsewhere, or the agent became busy
    F --> A : the next look restores the session
```

Source: `clients/pi-roam/cloud/cloud-archive.ts`, `clients/pi-roam/cloud/session-list.ts`, `clients/pi-roam/cloud/cloud-sessions.ts`, `clients/pi-roam/cloud-coding/archive-section.tsx`, `clients/pi-roam/cloud-coding/archive-rows.ts`.

### Starting an agent from Pi

On Pi’s start screen, under the message box:

- **Where it runs.** A dropdown with accessible name “Where it runs”, showing the chosen machine’s name and icon. Items: every machine the person may use (“Cloud”, “This device”, others; an unavailable one is disabled), then “Choose a folder…”, or “Choose a repository…” when Cloud is chosen. Picking a machine starts the session in that machine’s scratch folder.
- **Repository.** “Choose a repository…” opens Pi’s own command menu at “Where it runs › Cloud › Folder on Cloud” with: “Scratch folder” (Current), “Home /cloud”, then recent folders, then “Browse…”, then “Other machines”. Repositories are reached through “Home” or “Browse…”: `/cloud` lists one folder per GitHub owner, each holding that owner’s repositories (the Worker’s list, last worked in first, kept for 60 s). There is no list of repositories by name and no search by repository in this menu itself.
- **Recent folders.** Pi can show `~/agents/<id>` among recent locations. Choosing one for a **new** session gives the session scratch space of its own, not the other agent’s history or model. To continue with that agent, open its existing row. Pi remembers which agent belongs to a session separately from the folder name.
- **Model and thinking.** Pi’s own pickers, listing only models of providers Pi itself is signed in to. The Worker must have a provider of the same name: otherwise the session fails with “Cloud sessions can’t use *model*: they have no such model provider.”
- **Name.** There is no name field. The session is “Session” until the first message; then Pi names it and the Worker names the agent from the same message. Attachments use Pi’s “Attach files”.
- **Project.** Pi’s “Work without a project” is Pi’s own project, unrelated to a cloud-agents *project*. An agent started from Pi is in no cloud-agents project and cannot be put in one from Pi.

Pi’s agents and other plugins start agents through the plugin instead (`start({ task, repo?, model?, name? })`): there a repository is `owner/name`, a model is the Worker’s `provider/model`, and a name can be given. The session for it is made at once.

> Technical note: the “Where it runs” control has no API of Pi’s to stand on. It finds Pi’s own “Change location…” command in the page, runs it to get Pi’s location page, and re-reads it whenever the sentence above the message box changes. If Pi changes that command the control renders nothing.

Source: `clients/pi-roam/cloud-coding/start-where.tsx`, `clients/pi-roam/cloud/cloud-machine.ts`, `clients/pi-roam/cloud/cloud-sessions.ts`, `clients/pi-roam/cloud/cloud-paths.ts`, `clients/pi-roam/cloud/server.ts`, `clients/pi-roam/cloud/worker.ts`, `src/pi-session/session-host.ts`.

### What a cloud session shows

**The conversation** is Pi’s own transcript, drawn by Pi, fed by the agent over a socket from Pi’s server to the Worker. Pi draws the owner’s messages sent from Pi, answers, thinking, and steps (with durations and chevrons; a running step shows its tool name, a gist of its arguments and a running timer). An agent that answers with a single emoji and nothing else reacts to the message: the emoji sits on the message rather than below it. The plugin draws messages that reached the agent other than through Pi (entry kind `cloud.message`), using `chat-model.ts` (`sentRow`) and `chat-rows.tsx`:

| What arrived | In Pi | On the page |
| --- | --- | --- |
| The owner’s message from the page, CLI or Slack | A bubble on the right like Pi’s own, without time, copy or link buttons. | A bubble with time and “Copy a link to this message”. |
| The same while it waits behind a run | A grey bubble on the **left**, headed “Someone”, with “Queued (follow-up)” and no way to cancel or edit. | “Queued”. |
| Another agent’s message (a child’s task) | A bubble headed with the sender’s **id**. | The sender’s name, linked. |
| A child’s report | A folded line with a robot icon: “*Name* finished” or “*Name* ended without an answer”, opening to the report. | A report row with the child’s name. |
| News from a watch, a schedule’s wake, a watchdog note | One muted line: the watched thing as a link (`repo#6`, `repo@abc1234`, a Worker’s name) or the source’s name, then “: *title*”, then any further text. News that ends a GitHub watch says what happened, without the agent-facing “You are no longer watching it”. | An event row. |
| Another member’s message | A bubble with their name (named only when more than one person wrote). | The same. |
| Files attached to such a message | Pictures inline (loaded through Pi), other files as their names, not links. | Pictures and file chips. |

**The agent's own tools** have cards in the transcript, each under its step: `ask_owner` (each question with its reason and options; an open one is answered there, by an option, other words or “Skip”, and then says “Answered: …”, “Skipped” or “Not open any more”; one that wants a secret, a sign-in or a page filled in says “This one is answered on the cloud agents page.” with a link), `plan` (the steps, ticked, the one in hand bold), `where_it_stands` (the topics with a sign for each state), `send_file` (name, size and note; a picture or a recording shown, a web page live in a frame, a before-and-after pair side by side), `agent_start` (name, task, how the child stands, “Open its session”), `schedule` (its name, when, its message) and `alert_owner` (the message). A live page that offers an answer gets it shown under the frame with “Send”.

What the page shows and Pi does not: a finished turn folded to “Worked for …”; started agents' marks; links to a message; the red “The run ended: …” line; “Ship”, “Review”, “Archive”, “Next”; pictures that go with a question; the cards for secrets, sign-ins and pages to fill in.

What Pi shows and the page does not: “Stopped” with a stop icon under a stopped run; “Start of conversation”; a quote button on each answer; “Queued (steer)” on its own waiting message with **Edit** and **Cancel**.

**Sending.** Enter sends. At rest it starts a run. The bubble shows greyed with “Sending…” until the agent has it.

**Steering.** While the agent works, a message from Pi is a steer: it shows under the conversation, on the right, with “Queued (steer)” and, below it, a pencil (“Edit”) and a cross (“Cancel”).

**Stopping.** While the agent works and the box is empty, the send arrow is a square, “Stop”. Pressing it ends the run: the partial answer stays, “Stopped” appears under it, the owner’s own waiting steer is put back in the message box, and a message another client had queued disappears. The agent is `idle`. There is no “Stop it and its agents” in Pi; Archive is refused for a busy family.

**Questions and approvals in Pi's Inbox.** Each open question and each call that waits for a yes is a request of the session that shows the agent, so Pi's Inbox counts it (“Inbox, 1 request waiting”) and lists it under “Waiting for me” with the session's name; opening it shows the same form as the chat's card, or the approval card. An answer or a decision goes to the Worker through its own routes, at once while a page of Pi is open and within a minute otherwise. One settled on the page, in Slack or from the command line leaves the Inbox once a page of Pi is open. In the session list, the cloud before the name of a session whose agent waits for the reader is drawn in the link colour and read out as “Cloud, waits for you”. An agent no Pi session shows (archived, on a runner, or started elsewhere in the last two minutes) has no requests.

**Likely replies.** Chips under the message box, before the watches, when the agent rests with no open question or approval: “Yes” and “No” send at once, any other goes into the message box.

**Read state.** Once a page the owner looks at shows a cloud session the Worker counts as unread, the plugin tells the Worker it was seen up to what the agent said last, so the page and the phone stop calling them to it. Reading on the page or phone does not clear Pi's own unread mark.

**Approvals.** Under the message box of the session whose agent asks, “Waiting for your approval” has one card per call. “Send this email?” shows the recipients, subject, message and attachments supplied by the service. The text of HTML mail includes the destinations of links. “Open the draft” opens the service when it provided a link. If Pi has only a draft id, or lacks the recipients or message, it offers “Open the chat” and **no Approve button**. Other calls show the tool’s name and arguments, with a lone argument as code and a `bash` command highlighted. Why the agent makes a call stands among those, as “reason”.

“Approve” and “Decline” decide that call. Typing in “Or say what to change” replaces the buttons with “Send back with this change”, a refusal with the reason, not an edit. Clearing it restores the available buttons. “Until” gives the local deadline; after it, “Expired” replaces the controls. Only the card being decided waits or shows its error. Success refreshes the lists. The session row still shows Pi’s “Working” mark. The step shows a running timer and the message box offers Stop. Pi’s own “Inbox” does not count these approvals. Open an agent’s session to see its cards.

**Watches and schedules.** Chips under the message box (below the approvals): an eye and “Watching *repo#6*” (a link that opens GitHub or Cloudflare in a new tab, or plain text for a runner watch) with a cross “Stop watching *repo#6*”; a calendar and the schedule’s words (“Every 1 h”, “Weekdays at 09:00”, a date and time for a single one) with a cross “Stop the schedule: Every 1 h”. Pressing a schedule opens a popover: its words as title, its message, “Wakes the agent only if this script prints something or fails:” and the script if it has one, “Next: …”, and “Last: *when*, woke the agent / nothing to report / the script failed / skipped, the agent was still busy”. Press the cross and the chip offers “Undo” for five seconds before Pi sends the request. Each chip waits separately. Leaving the session before the timer fires cancels the unsent request. *Portals* have no chip in Pi. Chips and cards are read from the list the plugin keeps, refreshed every 5 s while the session’s page is visible.

**Files.** Sent from Pi: Pi’s “Attach files” and `@` mentions; the agent receives them as mentions, with pictures fitted to its model (model-only file paths are kept out of Pi). Sent by the agent (`send_file`): its card, above, loaded from this Pi’s own address so the Worker’s token stays on the machine; files over 50 MB are not shown. The session’s files are under “Add a view” › “Files”.

**The model shown.** Pi’s pickers show Pi’s setting for the session. For a session made for an agent started elsewhere, the plugin picks Pi’s name for the agent’s model if Pi offers it and otherwise the first model Pi offers; the agent keeps its own model either way. Changing the model or thinking in Pi changes the agent’s. A change made elsewhere is shown in Pi if Pi offers that model through the same provider; “whoever chose last wins”. Context, cache and cost under the box are Pi’s own, for this conversation.

Source: `clients/pi-roam/cloud-coding/cloud-message.tsx`, `clients/pi-roam/cloud-coding/chat-rows.tsx`, `clients/pi-roam/shared/chat-model.ts`, `clients/pi-roam/shared/reaction.ts`, `clients/pi-roam/cloud-coding/pictures.tsx`, `clients/pi-roam/cloud/approvals.tsx`, `clients/pi-roam/shared/letter.ts`, `clients/pi-roam/cloud-coding/watch-chips.tsx`, `clients/pi-roam/shared/watch-label.ts`, `clients/pi-roam/shared/schedule-label.ts`, `clients/pi-roam/cloud-coding/fresh-list.ts`, `clients/pi-roam/cloud/in-cloud.tsx`, `clients/pi-roam/cloud-coding/tool-cards.tsx`, `clients/pi-roam/cloud/request-forms.tsx`, `clients/pi-roam/cloud/requests.ts`, `clients/pi-roam/cloud/cloud-requests.ts`, `clients/pi-roam/cloud/waiting-requests.tsx`, `clients/pi-roam/cloud-coding/reply-chips.tsx`, `clients/pi-roam/cloud-coding/sent-view.tsx`, `clients/pi-roam/cloud/file-route.ts`, `src/pi-session/session-host.ts`, `src/pi-session/input.ts`, `src/agent.ts`.

### The agents list inside Pi

There is none of the plugin’s. Pi’s own session list shows cloud sessions among local ones:

- **Mark of a cloud session:** a 16 px cloud before the name, read out as “Cloud”.
- **Order and groups:** Pi’s own: “Pinned” (Pi’s pin) first, then sessions by when they last did something; Pi’s projects if the owner uses them. None of the page’s groups (“Pinned” on the page, projects, “No project”, “Shared with you”), order (needs you, unread, working), or resting fold.
- **Signs on a row:** the time since it last worked (“now”, “3m”), replaced by Pi’s animated “Working” mark while a run is in progress, including while it waits for an approval; a blue dot when the session got something new while not open (Pi’s own unread). No “?”, “!”, tick, calendar or eye.
- **Tree:** none. Children are rows like any other.
- **Search:** Pi’s “Search” over Pi’s sessions.

The plugin’s contract (`tmustier-cloud/contract`) exposes every agent’s row (`status`, `activity`, `needsYou`, `replies`, `unread`, `saidThrough`, `pendingApprovals`, `repo`, `parentId`, `watches`, `schedules`, `usageCost`, `pinned`, `target`, times, sharing) and `send`, `seen`, `stop` and the rest so another Pi plugin can build custom list views on top of it (`clients/pi-roam/cloud/docs/extending.md`). The contract’s row has no project, portals, landings, `askedAt` or `seenAt`.

Source: `clients/pi-roam/cloud-coding/web.tsx`, `clients/pi-roam/cloud-coding/cloud-mark.ts`, `clients/pi-roam/cloud/contract.ts`, `clients/pi-roam/shared/agent-row.ts`, `clients/pi-roam/cloud-coding/messages.ts`.

### Sandboxes, machines, the desktop, terminals

- **The Cloud machine.** One thing, “Cloud”, beside “This device” under Machines. Its files are a virtual tree: `/cloud` (home) holds the repository owners; `/cloud/scratch/<session>`, `/cloud/agents/<agent>` and `/cloud/uploads/<session>` are inside one agent’s sandbox each. Anything else is refused with “Each cloud session has a folder of its own: choose Scratch folder or a repository.” Files cannot move between sessions, file changes are not reported automatically, and Pi cannot open web addresses from a cloud session’s sandbox.
- **Files, Changes, Terminals** are Pi’s own views under “+” (“Add a view”) beside “Chat”. Each talks to the session’s sandbox and wakes it if it sleeps. A connection nobody uses closes after 2 minutes; one with a terminal after 30 minutes at its prompt, never while the terminal runs a program; checked every 30 s. A terminal whose sandbox stopped is gone: “The sandbox stopped, and its terminals with it.” Asking for the terminals of a sleeping sandbox does not wake it. “Changes” shows the repository last worked in below the session’s folder (up to 4 levels deep).
- **Desktop.** “Desktop” in the window’s bar while a cloud session shows opens a pane beside the chat: a canvas, a status line (“Starting the desktop…”, “Connecting again…”, “Trying again: *why*”, “This browser can’t show it. Use a current Chrome, Edge or Safari.”), and a “Keyboard” button, disabled until live. Opening it starts the sandbox’s desktop (up to 90 s). The picture goes from the Worker through Pi’s server to the page so the token stays on Pi’s machine; a viewer more than 4 MiB behind is dropped and reconnects. On a phone, a tap clicks where you tap and asks for the keyboard on recognised Chrome text fields, one finger scrolls, two zoom, and paste sends text directly without putting it on the sandbox clipboard. On a session that is not in the cloud the pane says “This session has no cloud desktop.”
- **The agent’s own tools.** A cloud session’s own agent gets the cloud agent’s tools (`bash`, `agent_start`, `schedule`, …), not Pi’s widgets, documents or canvas.

Source: `clients/pi-roam/cloud/cloud-machine.ts`, `clients/pi-roam/cloud/sandboxes.ts`, `clients/pi-roam/cloud/cloud-repositories.ts`, `clients/pi-roam/cloud-coding/desktop-pane.tsx`, `clients/pi-roam/shared/desktop-session.ts`, `clients/pi-roam/shared/desktop-keyboard.ts`, `clients/pi-roam/shared/desktop-fields.ts`, `clients/pi-roam/cloud/socket-relay.ts`.

### What Pi can do that the page cannot, and the reverse

| Only in Pi | Only on the page |
| --- | --- |
| Edit or cancel a steer that the agent has not taken yet | Marks, “Needs you”, “Unread”, “Working” filters and counts |
| “Stopped” shown under a stopped run | The status line (what it does now, how the last run ended) |
| Browse and edit the sandbox’s files; terminals; Pi’s Changes view | Families: children under their parent, “*N* agents”, one mark for all |
| `@` mentions of Pi’s files, people, sessions | Projects, moving an agent, sharing with the workspace |
| Pi’s own “Pin” and “Rename” | Secrets, sign-ins and pages to fill in that an agent asks for |
| “Delete…” for the Pi session | Pictures that go with a question |
| Local sessions and cloud sessions in one list; Pi’s projects and sharing of a session | Portals; landings (“PR 12 open”) |
| Pi’s agents driving cloud agents (`agents`, `start`, `send`, `wait`, `abort`, `stop`) | “Mark as unread”, seen across devices; notifications |
| Another plugin drawing agents anywhere in Pi (`tmustier-cloud/contract`) | Reading an archived agent without restoring it; agents on runners; other members’ shared agents |
| Rename and pin that stay private to Pi (the agent is untouched) | Rename and pin of the agent; “Compact the conversation”; “Stop it and its agents”; Models/Cost; search across messages |

### The agent’s states, as Pi shows them

The situations are those of [agent-states](../foundations/agent-states.md#the-same-states-place-by-place). “Row” is Pi’s session row. “Tool” is what Pi’s agents and other plugins read (`agents`, the contract’s rows), which nothing draws by default.

| Situation | Pi’s row | In the open session | Pi’s word | Tool / contract row |
| --- | --- | --- | --- | --- |
| Working | cloud, name, animated mark in place of the time | live steps with timers; Stop | “Working” (the mark’s name) | `status: running`, `activity` |
| Waits for an approval | **the same as working** | “Waiting for your approval” card under the box; the step’s timer runs; Stop offered | “Waiting for your approval” | `waiting_approval`, `needsYou: approval`, `approvals: n` |
| Asked a question (owed) | time; Pi’s blue dot if it ended while the session was closed | the answer; nothing more | — | `idle`, `needsYou: question`, `replies` |
| Finished, not yet seen | the same | the answer | — (Pi’s dot is Pi’s) | `idle`, `unread: true` |
| Finished, seen | time | — | — | `idle` |
| Finished, all branches landed | time | — | — | `idle` (no landings in the row) |
| Finished, waiting on the world | time; no sign | chips “Watching …”, “Every 1 h” under the box | “Watching”, the schedule’s words | `watches`, `schedules` |
| Failed (owed) | time | Pi’s own error row | — | `failed`, `needsYou: failure` |
| Run stopped with Stop | time | “Stopped” under the partial answer | “Stopped” | `idle` |
| Agent stopped as a whole | time | “Stopped” | “Stopped” | `stopped` |
| Child asked something (not owed) | a row of its own; Pi’s dot | its answer | — | `idle`, `parent` |
| Quiet for 3 days | time (“3d”) | — | — | `idle` |
| Archived | not in the list; under “Archive” with a cloud and the time since | cannot be opened without restoring | “Archive”, “Restores and opens it” | left out unless `archived: true` is asked; then `archived: true` |
| On a runner | nowhere | — | — | listed, `session` absent |

Words that differ:

| Thing | The page | Pi |
| --- | --- | --- |
| An agent | “agent” | “session” (the plugin’s own text says “agent” in “Stops … the agent”, “Wakes the agent only if…”) |
| The sandbox as a place | “sandbox” (Settings, Desktop) | the machine “Cloud”; “Where it runs” on the start screen and “Where it works” in a session |
| An agent with no repository | “No project” / no repository | “Scratch folder” |
| The connection | sign-in | “Cloud agents” (the thing), “Configured for *url*” |
| A waiting message | “Queued”, “Sending to the running agent” | “Queued (follow-up)”, “Queued (steer)” |
| A child’s report | report row | “*Name* finished” / “*Name* ended without an answer” |
| Putting away | “Archive” | “Archive” (comes back if busy); “Delete…” removes the session |
| Permission levels | own, shared to read, shared to prompt | “Read”, “Run agents”, “Configure” |

### Starting

A message in a cloud session, in the five phases. Nothing is captured before the press but Pi’s own draft. The plugin adds nothing to the box of a running session except the block below it.

### Ending at once

Nothing in a cloud session ends locally: every message goes to the agent. “Where it runs” on the start screen, folding “Archive”, opening a schedule’s popover and opening the Desktop pane are local and start nothing (the Desktop pane wakes the sandbox).

### Becoming a run

At Enter the message leaves Pi’s page for Pi’s server and from there over the session’s socket to the agent. It shows greyed with “Sending…” until the agent has stored it. From Pi it does not go through the Worker’s message route: the agent takes it straight from the session link, marks the run as *owed* to the owner, clears `stopped` and any pending self-archive, notes that the owner wrote (which moves the row up on the page), and on a first message names the agent. If the session has no working link to the Worker the message stays at “Sending…”.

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
    waits_for_approval --> working : Approve, Don't, or 24 hours
    working --> answered : nothing left to do
    working --> stopped : Stop ("Stopped", partial answer kept)
    waits_for_approval --> stopped : Stop
    sending --> sending : no link to the Worker (stays for good; lost at reload)
    answered --> [*]
    stopped --> [*]
```

### While the agent works

Steps and the answer stream into Pi’s transcript. The row shows the working mark. The owner can steer, stop, change model or thinking, open Files, Terminals, Changes or Desktop, decide an approval, end a watch or schedule, go to another session, or close Pi. Messages from the page, CLI, Slack and other agents appear in the same conversation as the plugin’s rows.

### When it ends

The answer is there; the row shows the time again, and a blue dot if the session was not open. Nothing in Pi says whether the answer asks something. On the Worker the run is judged and may alert Slack and push as for any owed run; Pi takes no part. The Worker’s *seen through* is not moved by reading in Pi, so the page still shows it unread and needing you.

Source: `src/agent.ts` (`#connectPi`, `#runAsked`, `#nameFromMessage`, `#piSessionWorks`), `src/pi-session/session-host.ts` (`submit`), `clients/pi-roam/cloud/cloud-sessions.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Pi’s page has its own narrow layout: at 390×844 the list is behind a “Projects and sessions” button, and “Desktop” sits in the title bar before the session’s name. The plugin’s block (approvals, chips) is under the message box at every width. | No effect on a run. |
| The agent’s state | Working and waiting for an approval look alike in the list. At rest, needs you (question, failure) and unread are not shown. Stopped shows “Stopped” in the chat. Archived: no session; under “Archive”. | A run ending or an approval arriving changes the open session within seconds (the transcript is live; the card within 5 s). Other sessions’ rows show only working or not. |
| Whose agent | Own agents only. Another member’s shared agent has no session. Within Pi, a person’s role on the “Cloud agents” thing decides: without “Run agents” the plugin’s block under the box does not render, and the Desktop is refused. Pi’s own “Share…” of a session lets other people of that Pi write to the agent as the owner. | A role removed while a desktop is open closes it (“forbidden”). |
| Kind of agent | Started by the owner or by another agent: no difference in the row; a child’s first message is headed with its parent’s id. In a sandbox: a session. On a runner: nothing. In a repository: the session’s folder is `/cloud/agents/<id>` and “Changes” finds the repository below it; in none: “Scratch folder”. A cloud-agents project is invisible. | A session’s place never changes after its first start. |
| Keys held | Pi’s own: Enter sends. The plugin defines no keyboard shortcuts. | — |

## Cancel and interrupt

| Event | Before it becomes a run (typed, or “Sending…”) | While the agent works |
| --- | --- | --- |
| Stop | Nothing of the plugin’s to stop. A message stuck at “Sending…” (no link to the Worker) has no cancel. | The square in the message box, “Stop”: the run ends, the partial answer stays, “Stopped” shows, the owner’s untaken steer returns to the box, a message queued from elsewhere is withdrawn and vanishes. The agent is `idle`. “Stop it and its agents” does not exist in Pi; `cloud-agents stop`, `!stop` or the page’s menu stop it from outside and Pi shows “Stopped”. Pi’s agents can call `abort` and `stop`. |
| Sending another message meanwhile | Pi handles the draft. | In Pi: a steer with Edit and Cancel until taken. The page, CLI and Slack also steer by default. A queued follow-up from elsewhere can show as “Someone” on the left, with no controls, then as the owner’s message on the right once taken. |
| Going elsewhere in Pi (another session, Settings, the start screen) | Pi keeps the draft. | The run goes on. The row shows the working mark, then the time and Pi’s dot. The plugin’s 5 s list refresh stops when no cloud session’s box and no open “Archive” fold is on screen. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not applicable at rest. | The answer appears. A question shows as an ordinary answer: no replies, no mark. Text being typed stays in the box. |
| An approval or another agent’s question arrives | For this session: the card appears under the box within 5 s and pushes the page’s lower part up; the box keeps its text. For another session: nothing in Pi shows it; Pi’s “Inbox” stays at 0. | The same. The owner learns of another agent’s approval in Pi only by opening that session (or through Slack or web push, which the Worker sends regardless). |
| The agent is woken by something else (a schedule, a watch, a child’s report, another person) | The session’s row turns to the working mark; in the open session a muted event line or a “*Name* finished” fold appears and a run starts. A message typed meanwhile becomes a steer. | The event or report is queued behind the run and shows when taken. |
| Reload (of Pi’s page) | A message at “Sending…” with no link to the Worker is lost: the session reloads empty. | The run goes on; the page reloads the transcript from Pi’s server. The plugin’s list is read again at once. |
| The page is hidden or closed and shown again; Pi itself is closed | Hidden page: the plugin’s 5 s refresh stops and runs at once on return. | **Pi closed** (its server stopped, the machine asleep): the agent works on and finishes; the Worker checks every 15 s that the run is still going so the platform does not evict it. After Pi restarts, the session shows the whole answer. While Pi is closed nothing is matched: agents started, archived or restored meanwhile show up to 60 s after Pi runs again (new ones if at least 2 minutes old). |
| The network is lost, the Worker can’t be reached, or the stream goes silent | The message stays “Sending…”. Requests to the Worker give up after 20 s. | The session’s link closes after 60 s of silence and Pi’s own reconnection applies. The look fails silently (server log only). “Archive” says “Can’t reach the cloud, so its list may be out of date.” Chips and cards keep their last state with no sign of age. The Desktop says “Trying again: *why*”; terminals “Connecting again…”. An archive or restore made in Pi is retried after a backoff. |
| The sign-in runs out (the Worker’s token is revoked or replaced) | As when not connected: “Sending…” for good. | The only place that says so is Settings › “Cloud agents”: “The Worker answered 401 Unauthorized” in red under “Configured for *url*”. Sessions, chips and the look fail without a notice. The fix is to enter a token again. |
| The same agent is open on a second device or tab, or another member prompts it | Two pages of one Pi share the same transcript. | **The page and Pi:** both show the run live; a message from the page appears in Pi; Stop on either ends it. **Two Pis on one Worker:** each makes its own session for every agent; an agent holds one Pi link at a time, and a new connection closes the previous one. Each Pi’s archive archives the agent, and the other Pi follows within 60 s. Model: “whoever chose last wins”. |
| The target changes underneath: archived, restored, renamed, moved, stopped by its parent, its sandbox replaced | Archived elsewhere while open in Pi: within 60 s the session is archived and the screen changes to the start screen with no notice. A message sent in the window before the look reaches the agent, which makes it busy and restores it; the look then finds nothing to do. | Pi reverses “Archive” when the Worker refuses a busy family. Renamed on the page: Pi’s session keeps its old name for good; renamed in Pi: the agent keeps its name. Pinned in Pi: not pinned on the Worker, so Pi’s pin does not protect it from the two-day archive. Moved to a project: invisible. Stopped by its parent: the run ends. Sandbox replaced: terminals are gone; files are the last backup. |
| The window changes | Pi’s layout is Pi’s. The plugin’s block is in the flow under the box and scrolls with it. | An approval’s card under the box takes room from the conversation above it; its arguments scroll inside 16rem of height. |

## Interactions with other systems

**Access and sharing.** The Worker sees one caller: the owner whose token Pi holds. Everything anyone does in that Pi is done as that owner, at their cost. Inside Pi, the role on “Cloud agents” gates the plugin’s own controls (Viewer: read the lists; Participant: start, message, stop, decide approvals, end watches and schedules, desktop; Admin: address and token), and Pi’s sharing of a session gates the chat. A session’s own agents get at most a Participant’s reach, and none of their tools decides an approval. The cloud-agents *shared* state of an agent is in the contract’s row but shown nowhere; other members’ shared agents are not fetched.

**What is kept, and where.** On the Worker: the agent, its conversation, approvals, schedules, watches. In Pi’s store on Pi’s machine: the Worker’s address; the token (in Pi’s vault, never sent to a page); the last lists of agents and approvals with when they were read and the last error; per session, its *placement* (unknown, here, or cloud; the connection; the agent’s id when it differs from the session’s; the archived flag); the session’s own name, pin, project and unread state; whether the “Archive” fold is open (per page).

**Parents and children.** Each is a session; no link between them in the list. Archiving a parent’s session archives the children’s agents at once and their sessions within 60 s. Restoring from “Archive” restores the family; the children are not listed under “Archive” while their parent is archived too. A child’s first message shows its parent’s id as the sender.

**Archived agents.** See the table above. Not readable without restoring. Pi’s “Archive” fold replaces Pi’s own.

**Offline and reconnection.** Nothing is queued by the plugin. The look and the list refresh simply fail and try again at their next tick; archive changes made in Pi are retried. No part of the plugin’s UI says the lists are old except the “Archive” fold’s note.

**Other devices and members.** See the interrupt table. The Worker’s *seen through* is never written from Pi’s own parts (the contract has `seen`, used by nothing shipped), so reading in Pi clears nothing on the page or phone.

**Notifications and unread.** Pi has its own dot per session for “something new since you last had it open”. It is not the Worker’s *unread*: it lights for runs that are not *owed* (a child’s) and does not light the page. The Worker’s alerts (Slack, web push) go out for runs started from Pi as for any owed run, because nothing tells the Worker the owner is looking at the session in Pi.

**Slack, the command line and Pi.** A message from Slack or the CLI to an agent shows in its Pi session as the owner’s. An agent started from Pi can be driven from the CLI and the page like any other. Pi’s “Use the cloud-agents CLI’s sign-in” reuses the CLI’s stored address and token.

**Phone and desktop.** Pi’s own layouts. The plugin has no width-dependent behaviour except the Desktop pane’s touch and mobile keyboard handling.

**Keyboard and assistive technology.** The cloud mark is announced “Cloud” before the name. The approvals block is a section with a level-2 heading “Waiting for your approval”. Chips’ crosses are named “Stop watching *x*” and “Stop the schedule: *when*”. Archive rows are buttons described “Restores and opens it”; the cloud in them is an image named “Cloud”. The Desktop canvas is focusable and named “Desktop”; its status line has role `status`. The decision buttons and refusal field name their tool for screen readers. “Undo” names the watch or schedule.

## Edge cases

- **Invalid connection.** A stored but unusable sign-in can still leave a first message at “Sending…”. A configured address is not proof that the Worker accepted the message.
- **A session started on Cloud and never sent to.** The agent is made when the session first starts, not at the first message: opening the start screen’s session creates an idle “Pi session” agent, which the page lists under that name.
- **Delete followed by rediscovery.** The new session shows the existing Worker conversation. Pi’s deleted local session settings are not restored by matching.
- **A long family.** An agent that starts twenty children gives twenty sessions in Pi’s list, each named by its task, with no grouping.
- **Names follow, once a minute.** The session is made with the agent’s name at that moment, usually the first 60 characters of its task. When the *judge*’s title comes, the next look gives it to the session, unless someone has renamed the session in Pi: then Pi’s name stays. A rename made while Pi was stopped is not caught up.
- **Approve with stale lists.** The card is drawn from a list up to 5 s old. Deciding a call that was already decided elsewhere gives the Worker’s refusal as a red line under the cards.
- **A viewer of the Pi.** Sees cloud sessions in the list and, where Pi shares the session, the chat, but none of the plugin’s block.
- **The model Pi lacks.** An agent on a provider Pi is not signed in to is opened with Pi’s first model shown.
- **A second look while one runs** cannot happen; looks, restores and starts queue behind each other, so a slow Worker (20 s timeout per request) delays a restore the owner pressed.
- **Agents left out of “Archive”.** A child archived together with its parent is hidden there; if the parent is later restored by a message (which restores one agent only, per [agent-states](../foundations/agent-states.md#archived-and-how-an-agent-gets-there-and-back)) the child is archived, has no session, and now shows under “Archive”.
- **Other members’ agents.** Being shared an agent on the page does not give it a Pi session. The plugin requests the connected owner’s list.
