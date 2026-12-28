# Raw findings: the Pi plugin (cluster `pi`)

From the drafting of [interfaces/pi-plugin.md](../interfaces/pi-plugin.md). "Seen" means in `npm run dev:pi` (Pi Roam 1.11.0 with plugin 0.21.0 against the offline Worker, stand-in model, no containers) at 1440×900 unless a size is given. Pictures are in `pictures/pi/`. The CLI used beside it was `CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline node cli/cloud-agents.ts`.

How to get the same Pi: `npm run dev:pi`; open the printed sign-in link; pick Anthropic › "Anthropic API key" › any text › Continue › Continue; Settings (cog) › "Cloud agents" › "Use the cloud-agents CLI's sign-in". To make the stand-in model work for a while, send a message of about 2,000 words (it answers at 30 ms a word). The sandbox has no containers, so `bash`, Files, Terminals and Desktop fail there.

## Triage candidates

### PI-01 "Archive" on a session in Pi stops a working agent and every agent below it, with no confirmation

- **Where the owner meets it:** Pi's session list, a cloud session's row menu › "Archive" (one press, no dialog).
- **What happens / expected:** the agent's run is aborted, the agent and all agents it started are stopped as a whole (schedules, watches and portals removed, sandboxes shut down), and the family is archived. `cloud-agents ls --all` then shows `[stopped archived]`. Nothing in Pi says a run was stopped. On the page the same act is refused ("still running: *names*") and "Archive" is hidden while a member is busy. Expected: the same rule in both places, or a confirmation that names what will be stopped.
- **Reproduce:** in a cloud session send a 2,000-word message; while the Stop square shows, row menu › "Archive".
- **Why:** `clients/pi-roam/cloud-archive.ts` `archiveAgent`: on a 409 from `POST /agents/:id/archive` it calls `api.stop(agent, true)` and archives again. Asserted by `test/server.test.ts` "archives and restores a cloud session's agent with the session, stopping one at work". `CHANGELOG.md` 0.10.0: "One still at work is stopped first."
- **Severity:** high (one action doing two things; ends schedules and watches for good; affects children).
- **Fix or product call:** product call.
- **Status:** seen.

### PI-02 "Delete…" on a session archives the agent's whole family behind a dialog about something else

- **Where:** a cloud session's row menu › "Delete…".
- **What happens / expected:** Pi's own dialog: "Delete “*name*”?" "It goes with everything in it: the places and sessions below, and every thing living there, including ones you can't see. This can't be undone." On "Delete" the session is removed from Pi and the agent **and its children** are archived on the Worker (stopped first if busy). The agent then shows under Pi's "Archive" as a cloud row and can be restored, so "can't be undone" is untrue of the agent and says nothing of the children. Seen: deleting one session archived agent `39613e64…` and its child `e06a5475…`, whose own session (pinned in Pi) disappeared within a minute.
- **Reproduce:** start a parent with a child (`/agent_start {"task":"x","name":"Kid"}` to the stand-in), wait for both sessions, delete the parent's.
- **Why:** `cloud-sessions.ts`, the `remove` wrap of `WorkerRunnerWraps`: `archiveAgent(api, agentOf(session, placement))` then `forget`.
- **Severity:** high (silently different from what was confirmed).
- **Fix or product call:** product call.
- **Status:** seen.

### PI-03 A cloud session started before a Worker is connected hangs at "Sending…" and the message is lost

- **Where:** Pi's start screen, "Where it runs" › "Cloud", in a Pi whose "Cloud agents" is "Not connected to a cloud-agents Worker yet."
- **What happens / expected:** "Cloud" is offered. After Enter the session opens with the message greyed and "Sending…", no message box, no error, for good. Connecting afterwards changes nothing on that screen. After a reload the session is empty ("Start of conversation") and the message is gone; the Worker now holds an idle agent named "Pi session". Expected: "Cloud" not offered, or the session refusing with the reason ("Not connected to a cloud-agents Worker yet."), and the text kept.
- **Reproduce:** fresh `npm run dev:pi`, skip the settings step, choose Cloud, send.
- **Why:** `cloud-sessions.ts` `WorkerRunnerWraps.start` → `settled` → `WorkerAddress.read` throws "Not connected to a cloud-agents Worker yet." (`worker-address.ts`); the throw surfaces nowhere in the page. `start-where.tsx` lists every usable machine without asking the connection. Pictures: `cloud-session-before-connecting-sends-forever.png`, `after-connecting-and-reload-first-message-is-gone.png`.
- **Severity:** high (loses work, a dead end). The same path is taken when the token was revoked or the Worker is down at a session's first start (read).
- **Fix or product call:** fix.
- **Status:** seen.

### PI-04 The folder picker offers other agents' folders; choosing one makes a second session on that agent and changes its model

- **Where:** start screen, "Where it runs" › "Cloud" › "Choose a repository…".
- **What happens / expected:** the menu "Folder on Cloud" lists "Scratch folder", "Home /cloud", then recent folders shown as `~/agents/<agent id>` (one per agent that Pi made a session for), then "Browse…". Picking one and sending a message opens a new session that shows that agent's whole conversation and sends the message to it. The agent's model becomes the new session's (seen: `anthropic/claude-opus-5-5` → `anthropic/claude-fable-5`). Pi's list now has two sessions for one agent; archiving or deleting either archives the agent. Expected: agents' folders not offered as places to start, or picking one opening the existing session.
- **Reproduce:** have any agent started outside Pi with a session; New › Cloud › "Choose a repository…" › a `~/agents/…` entry › send.
- **Why:** `cloud-sessions.ts` `placementAt` takes `agentIn(folder)` as the agent to show for any `/cloud/agents/<id>` folder; `settled` accepts it because `isSessionFolder` is true. Nothing checks `PlacementStore.showing`. The model: `src/pi-session/session-host.ts` `chosenElsewhere` finds no `choiceElsewhere` (the agent was already adopted) and so records Pi's choice (`fromPi` → `#recordModel`). `session-list.ts` `placed` keeps one session per agent, so only one of the two follows the agent's archive state.
- **Severity:** high (one action doing two things; silently changes the model of a running agent's next request).
- **Fix or product call:** fix.
- **Status:** seen. Pictures: `choose-a-repository-offers-other-agents-folders.png`, `second-session-on-the-same-agent.png`.

### PI-05 Reading an answer in Pi marks nothing seen, so the page and Slack treat it as unread and unanswered

- **Where:** any cloud session read in Pi; then the page's list, the phone, Slack.
- **What happens / expected:** the Worker's *seen through* is never written from Pi. Agents opened and read in Pi stay `unread: true` (and `needsYou: question` where they ask). The page showed "Needs you 3 · Unread 3" for three agents just read in Pi. A run started from Pi is *owed*, so its question or failure is also told to Slack and web push after 15 s even while the owner is looking at it in Pi. Expected: seeing the end of a conversation counts wherever it is seen.
- **Reproduce:** open in Pi an agent that ended a run; `curl -H "authorization: Bearer offline" localhost:8788/agents` still shows `unread: true`.
- **Why:** the contract has `seen({ agent, through })` (`contract.ts`, `server.ts`) but no part of the plugin calls it (`grep "\.seen" clients/pi-roam/*.tsx` finds nothing). The transcript is Pi's own component; the plugin has no hook at "end in view".
- **Severity:** high (affects every agent used from Pi; causes alerts for things already read).
- **Fix or product call:** fix, with a product call on what "seen in Pi" means.
- **Status:** seen. Picture: `the-page-for-the-same-agents-needs-you-3-unread-3.png`.

### PI-06 Pi's list shows nothing of "needs you": a question, a failure and other agents' approvals are invisible, and an approval looks "Working"

- **Where:** Pi's session list; Pi's "Inbox".
- **What happens / expected:** a cloud session's row has a cloud, a name and either the time or Pi's animated "Working" mark. An agent waiting for an approval shows the "Working" mark; its approval card exists only under that session's message box. Pi's "Inbox" said "0 requests waiting" while an approval waited. A question, a failure, the status line, the calendar and eye signs are not shown. Expected: at least approvals and questions reachable from the list.
- **Reproduce:** start an agent on `/tool_search {"query":"superhuman send email"}` then `/superhuman__send_email {"to":"a@example.com","body":"Hello"}`; look at Pi's list without opening the session.
- **Why:** since 0.18.0 the plugin has no list (`web.tsx` contributes only `CloudMarks`, a style rule, to Pi's rows; `docs/extending.md`: "Cloud sessions' rows can't be styled through `CodingRailRows`"). The data is in the contract (`needsYou`, `replies`, `pendingApprovals`, `activity`) and an example plugin in `docs/extending.md` draws it, but nothing shipped does.
- **Severity:** high (a state shown wrongly, and three not at all, for every agent).
- **Fix or product call:** product call.
- **Status:** seen. Picture: `pi-list-is-flat-child-beside-parent-approval-shows-as-working.png`.

### PI-07 An agent started on the page, in Slack or from the CLI takes 2 to 3 minutes to appear in Pi

- **Where:** Pi's session list.
- **What happens / expected:** four agents started from the CLI at 20:44:05 were absent at 20:45:32 and present at 20:47:26. Expected: within the minute, as the CHANGELOG promises for archive ("within a minute").
- **Why:** `session-list.ts` `look` skips any unknown agent with `createdAt > Date.now() - NEW_MS` (120 s), a guard meant for agents the plugin itself is creating for a session in a repository; then the 60 s `LOOK_MS`.
- **Severity:** medium.
- **Fix or product call:** fix (the guard could apply only to agents with no task, which is what `startIn` makes).
- **Status:** seen.

### PI-08 A session whose agent is archived elsewhere while it is open in Pi vanishes without a word

- **Where:** an open cloud session.
- **What happens / expected:** within 60 s of `cloud-agents archive <id>` the session left the list and the chat was replaced by "What should the agent do?". No notice, no way back but the "Archive" fold. Text in the message box at that moment was not tested and may be lost. Expected: the chat staying readable with a line saying it was archived (as the page does).
- **Why:** `session-list.ts` `follow` calls Pi's `archiveWorkspace`; Pi closes an archived session.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** seen.

### PI-09 A message queued from the page, CLI or Slack shows in Pi as from "Someone", on the left, with no way to cancel it

- **Where:** an open cloud session while its agent works.
- **What happens / expected:** `cloud-agents send <id> "queued from the CLI"` during a run shows a grey bubble on the left headed "Someone" with "Queued (follow-up)". The owner's own steer beside it is on the right with "Queued (steer)", Edit and Cancel. `CHANGELOG.md` 0.11.0 says "A message sent from the web page, the CLI or Slack no longer shows as from 'Someone'": true once taken, not while queued. Expected: the owner's name or "You", and the same controls.
- **Why:** the queued form is drawn by Pi from the session's live queue, which carries no author Pi knows; the plugin's renderer (`cloud-message.tsx`) only draws committed `cloud.message` entries.
- **Severity:** medium.
- **Fix or product call:** fix.
- **Status:** seen. Picture: `queued-cli-message-is-from-someone.png`.

### PI-10 A message from another agent is headed with that agent's id

- **Where:** a child's session, its first message; any session written to with `agent_send`.
- **What happens / expected:** the bubble's sender is "39613e64-52dc-47cc-9521-c7a1dcd4bb5d". The page shows the agent's name, linked.
- **Why:** `cloud-message.tsx` calls `sentRow`, which calls `rowsOf([entry], IDLE)` with no `names` map (`chat-model.ts`), so `from` falls back to `entry.author`, the id.
- **Severity:** medium.
- **Fix or product call:** fix (the contract's `agents` has the names).
- **Status:** seen. Picture: `message-from-another-agent-shows-its-id.png`.

### PI-11 The owner's message sent from the page or CLI has no time and no copy or link in Pi

- **Where:** an open cloud session.
- **What happens / expected:** Pi's own bubbles show "20:43"; the plugin's bubble for the same person's message from elsewhere shows none, and has no hover actions. Files attached to it show as bare names, not links (read).
- **Why:** `chat-rows.tsx` `ChatRow` case `"message"` renders sender and text only; `sentRow` builds the entry without `at`.
- **Severity:** low.
- **Fix or product call:** fix.
- **Status:** seen (time); read (files). Picture: `cli-message-in-pi-has-no-time-or-sender.png`.

### PI-12 Children are loose sessions; Pi shows no family

- **Where:** Pi's session list.
- **What happens / expected:** a child agent is a top-level row beside its parent, named by its task. Nothing links them. An agent with many children fills the list. Under "Archive" a child archived with its parent is hidden altogether (and reappears there only if its parent is restored alone by a message).
- **Why:** `session-list.ts` `look` opens a session per agent; `archive-rows.ts` `archiveOf` drops rows whose parent is archived; `agent-tree.ts` `treeOf` is not used by the plugin.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** seen (the flat list); read (the Archive rule, `test/archive-rows.test.ts`).

### PI-13 Names and pins do not travel between Pi and the Worker

- **Where:** a cloud session's row menu › "Rename", "Pin"; the page's "Rename", pin.
- **What happens / expected:** renaming "Kid" to "Kid renamed in Pi" and pinning it in Pi left the agent "Kid" and unpinned on the Worker. A rename or the judge's retitle on the Worker never reaches a session already made. A session pinned in Pi is still archived after seven days and by its parent's archive (seen for the latter). Two names for one thing, with no sign which is which.
- **Why:** `session-list.ts` `open` sets the name once (`name.slice(0, 200)`); `look` compares only the archived state. Pin is Pi's own.
- **Severity:** medium (an inconsistency; same thing with two names).
- **Fix or product call:** product call.
- **Status:** seen (Pi → Worker for both, and the pinned child archived with its parent); read (Worker → Pi, seven days).

### PI-14 "Connected to *url*" shows while every request is refused, and the plugin's failures have no place on screen

- **Where:** Settings › "Cloud agents"; everywhere else.
- **What happens / expected:** "Connected to …" is shown whenever an address and a token are stored. A refused token shows only as a red line under the form ("The Worker answered 401 Unauthorized: …"). A failing look writes "cloud-agents: could not match Pi's sessions to the agents" to Pi's `server.log` and shows nothing. Chips and approval cards keep their last state. Only the "Archive" fold says "Can't reach the cloud, so its list may be out of date."
- **Why:** `connection-settings.tsx` (`url !== "" && hasToken`), `server.ts` `refresh` (stores `error`, keeps the lists), `session-list.ts` (`reportError`), `archive-section.tsx` (`cloudFailed`).
- **Severity:** medium.
- **Fix or product call:** fix.
- **Status:** read (`test/server.test.ts` "shows a failing Worker's answer and keeps the last list"); the log line was seen while not connected.

### PI-15 The model Pi shows for a session can differ from the model the agent uses

- **Where:** the model picker under a cloud session's message box.
- **What happens / expected:** for an agent started elsewhere the session is made with Pi's name for the agent's model if Pi offers it, else "any it offers" (the first), and thinking "medium" whatever the agent's is. The agent keeps its own. If Pi is not signed in to the agent's provider, Pi cannot show the right model and shows another. Choosing a model the Worker has no provider for fails with "Cloud sessions can't use *model*: they have no such model provider."
- **Why:** `session-list.ts` `choiceFor` (`all.find(...) ?? all[0]`, `thinking: "medium"`); `src/pi-session/session-host.ts` `showInPi` returns without acting when `offeredInPi` finds nothing, and `chosenElsewhere` then drops the main conversation from what Pi applies.
- **Severity:** medium (a state shown wrongly).
- **Fix or product call:** fix.
- **Status:** read; the matching case was seen ("Claude Opus 5.5 (Anthropic)" for agents started from the CLI).

### PI-16 The approval card in Pi lacks the deadline, a reason for refusing, and its own busy state

- **Where:** under a cloud session's message box.
- **What happens / expected:** the card shows the tool and arguments, "Approve" and "Refuse". It does not say "Refused if you don't answer by …" (the row carries `until`), "Refuse" sends no reason (the Worker accepts one), all cards' buttons share one pending state, and the buttons' names do not include the tool. The heading is "Waiting for your approval" where the page's row says "Waits for your approval".
- **Why:** `approvals.tsx` (one `useAction` for the section; `use.decide({ ...callOf(approval), allow })`), `messages.ts` (`waiting`).
- **Severity:** low.
- **Fix or product call:** fix.
- **Status:** seen (card, "Refuse"); read (the rest). Picture: `approval-under-the-message-box.png`.

### PI-17 Opening a session on Cloud makes an agent named "Pi session" before anything is said

- **Where:** the page's list and `cloud-agents ls`, after a cloud session is started in Pi.
- **What happens / expected:** the agent is created when the session first starts, with name and task "Pi session", `idle`. If the first message never arrives (PI-03, or the owner changes their mind) the agent stays in the owner's list under that name until archived after seven days.
- **Why:** `src/agent.ts` `open` (`PI_SESSION_NAME`), `src/index.ts` `GET /sessions/:id/connect` (`keepNew`), and for a repository `POST /agents` without a task.
- **Severity:** low.
- **Fix or product call:** fix.
- **Status:** seen (`cloud-agents ls` showed "Pi session" after PI-03).

### PI-18 What an agent sends its owner is not in Pi: files, pictures, before and after, portals, started agents

- **Where:** an open cloud session.
- **What happens / expected:** a `send_file` call shows as a tool step only; there is no file row, picture or before-and-after pair. A portal has no chip. An `agent_start` shows as a step ("Used agent_start · 1 step") with no link to the child's session. The agent's instructions tell it "Your owner sees the file in this conversation", which is untrue for an owner reading in Pi.
- **Why:** the transcript is Pi's; the plugin renders only `cloud.message` entries. `watch-chips.tsx` draws `watches` and `schedules`; the contract's `AgentRow` has no `portals`.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** read; the `agent_start` step was seen.

### PI-19 One agent that cannot be matched stops the look for every agent after it

- **Where:** Pi's session list (agents missing, archive not followed).
- **What happens / expected:** inference: `look` loops over all agents inside one promise; `open` or `follow` throwing for one agent (Pi offers no model at all; Pi refuses the archive) ends the loop, and the same agent fails again a minute later. Agents later in the list are never matched.
- **Why:** `session-list.ts` `look`: no per-agent `try`.
- **Severity:** medium.
- **Fix or product call:** fix.
- **Status:** read only (inference).

### PI-20 A running Pi makes the seven-day archive sweep run every minute

- **Where:** the Worker.
- **What happens / expected:** `GET /agents` runs `control.archiveQuiet(owner)`; the look calls it every 60 s and the list refresh every 5 s while a cloud session is on screen. Not wrong by itself, but [agent-states](../foundations/agent-states.md) describes the sweep as happening "when the owner's list is read", with the example of an owner away for a month; with Pi running it is a timer. And a session being open in Pi does not count as "looked at" for the sweep, since Pi never writes seen (PI-05).
- **Why:** `src/index.ts` (`GET /agents`), `session-list.ts`, `fresh-list.ts`.
- **Severity:** low.
- **Fix or product call:** product call.
- **Status:** read only.

### PI-21 The plugin's folder holds a list model and words the plugin no longer uses, and two documents describe a Pi list that does not exist

- **Where:** `clients/pi-roam/`; `docs/extending.md`; this description's foundations.
- **What happens / expected:** `agent-groups.ts`, `agent-landing.ts`, `agent-row.ts`, `patch-model.ts`, and most of `agent-tree.ts` and `chat-model.ts` are imported by `web/` and by the plugin's tests; of the shared models the plugin itself uses `isSession`, `sentRow`, `didOf`, `gist`, `isGoing`, and `schedule-label.ts`. `messages.ts` keeps unused strings in English and German: "Needs you", "Working", "Today", "Yesterday", "Last 7 days", "Older", "1 approval waiting", "Watching for news", "Has a schedule", "Refresh", "Connection", "running", "Close", "Not live, trying again: …" (keys `needsYou`, `atWork`, `today`, `yesterday`, `thisWeek`, `older`, `approvals`, `watching`, `scheduled`, `refresh`, `connection`, `running`, `close`, `reconnecting`: no `t("…")` or `messages.message("…")` names them). There are two `AgentRow` types: the page's (`agent-row.ts`, with project, portals, landings, `askedAt`, `seenAt`) and the contract's (`contract.ts`, without). `docs/extending.md` says the contract's list "holds the agents other members of the workspace shared too"; `worker-api.ts` asks `/agents?all=1` without `shared=1`, so it does not.
- **Severity:** low (but it misleads: see Corrections).
- **Fix or product call:** fix.
- **Status:** read only.

### PI-22 Two Pis on one Worker take each agent's session link from each other

- **Where:** an owner with Pi on two machines.
- **What happens / expected:** read: "One Pi at a time: a new connection replaces the last one" (`src/agent.ts` `#connectPi`). Each Pi makes a session for every agent and connects when the session starts; the other Pi's link is closed, and whatever Pi does on a closed link (reconnect) closes the first's. Not seen; whether it oscillates depends on Pi's reconnection.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** read only.

### PI-23 Pi has its own unread dot, unrelated to the Worker's unread

- **Where:** Pi's session list.
- **What happens / expected:** a blue dot appeared on a child's session after the CLI wrote to it and it answered while not open. It is Pi's own "new since you opened it". It lights for runs that are not *owed*, is cleared only in Pi, and the page's unread is cleared only on the page. One word ("unread") for two states that never agree.
- **Why:** Pi's own session list; nothing in the plugin joins it to `unread`/`seen`.
- **Severity:** medium.
- **Fix or product call:** product call (goes with PI-05).
- **Status:** seen (the dot), read (its rule is Pi's and was not examined).

### PI-24 An archived agent cannot be read in Pi without restoring it

- **Where:** Pi's "Archive" fold.
- **What happens / expected:** a cloud row is one button described "Restores and opens it". There is no way to look first. Restoring brings back the whole family. On the page an archived agent's conversation opens while it stays archived.
- **Why:** `archive-section.tsx` `CloudItem` → `use.restore`.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** seen.

### PI-25 Stop in Pi withdraws a message another sender queued, and that sender is told nothing

- **Where:** Stop in a cloud session while a message from the CLI (or Slack, or the page on another device) waits.
- **What happens / expected:** the bubble "queued from the CLI" disappeared; the owner's own steer went back into Pi's box. `cloud-agents send` had already printed an operation id and learns nothing more. This is the Worker's rule ([turn-model](../foundations/turn-model.md#stop)), met here from Pi's side.
- **Severity:** low here; belongs to `chat/sending.md`.
- **Fix or product call:** product call.
- **Status:** seen.

### PI-26 "Choose a repository…" has no list of repositories

- **Where:** start screen › "Where it runs" › "Cloud" › "Choose a repository…".
- **What happens / expected:** it opens Pi's folder menu. Repositories are folders under "Home /cloud" (`/cloud/<owner>/<name>`), reached by "Home" or "Browse…"; the menu's own top level shows "Scratch folder", "Home" and recent folders. The page's new-agent screen has a repository picker by name. The offline Worker has no repositories, so the browse step was not seen.
- **Why:** `start-where.tsx` (`pick(FOLDER)` opens Pi's location page), `cloud-machine.ts` `offered`.
- **Severity:** medium.
- **Fix or product call:** product call.
- **Status:** seen (the menu, without repositories); read (the folders).

### PI-27 For a person who may only read, the plugin's block under the message box never renders

- **Where:** a Viewer of the "Cloud agents" thing, in a cloud session.
- **What happens / expected:** inference: `InCloud` shows its children only once `use` (the "Run agents" tick) is held, so `Approvals` and `WatchChips`, which have branches for `use === undefined` (cards without buttons, chips without crosses), are never reached without it. A Viewer sees no approvals, watches or schedules. `README.md`'s table says a Viewer can "see agents and approvals".
- **Why:** `in-cloud.tsx` `OnConnection` (`agent === undefined || use === undefined ? otherwise("loading")`).
- **Severity:** low.
- **Fix or product call:** fix.
- **Status:** read only (inference).

### PI-28 The "Where it runs" control reads Pi's own command out of the page

- **Where:** the start screen.
- **What happens / expected:** it finds the command `pi.sessions.change-location` on the element, runs its handler to get a React element, reads `props.holder`, and re-reads on any DOM change of the start composer. If Pi renames the command or changes that page's props the control renders an empty span and Cloud cannot be chosen from the start screen.
- **Why:** `start-where.tsx` `pageAt`, `useStartPage`.
- **Severity:** low (fragility, not a behaviour seen).
- **Fix or product call:** fix.
- **Status:** read only.

### PI-29 The crosses on watch and schedule chips act at once

- **Where:** under a cloud session's message box.
- **What happens / expected:** "Stop watching *x*" and "Stop the schedule: *when*" end the watch or schedule for good on one press, with no confirmation and no undo. (The page's chips are owned by `chat/watches-schedules-portals.md`; this is the Pi side.)
- **Why:** `watch-chips.tsx` (`use.unwatch`, `use.unschedule`).
- **Severity:** low.
- **Fix or product call:** product call.
- **Status:** seen (the chip and its cross; not pressed).

## State machines

### PI-M1 ★ Session placement
- **Where:** `clients/pi-roam/placements.ts` (`Placement`, `PlacementStore`), `cloud-sessions.ts` (`settled`, `placementAt`, the `start` and `remove` wraps), `cloud-paths.ts`, `session-list.ts` (`open`).
- **States:** `unknown` (never started); `here`; `cloud`, own agent (`agent: ""`, the agent has the session's id, folder `/cloud/scratch/<session>`); `cloud`, agent made in a repository (`agent: <id>`, folder moved to `/cloud/agents/<id>`); `cloud`, adopted (`agent: <id>`, made by the look, a restore or `start`); cleared when the session is removed.
- **Made from:** four fields per session (`at`, `connection`, `agent`, `archived`) in a persisted keyed document, plus the session's folder path, which is parsed to decide `agent` (`agentIn`) and the repository (`repoIn`).
- **Moves on:** a session's first start (`settled`, which waits for Pi's access, the agent thing's location and the session's gives); the look; restore; `start`; removal.
- **Smells:** the folder path is the input, so any session placed in `/cloud/agents/<id>` adopts that agent: two sessions on one agent (PI-04). `showing` returns the first session found for an agent; `placed` keeps the last. `unknown` lasts as long as a session is never started ("`undefined` while Pi has no agent for it, as when it is archived"). `cloud` is reachable with a connection that has no address (PI-03). A session's own agent is recognised by "a placement keyed by the agent's id is at cloud", which a coincidence of ids would break. Nothing ever removes a placement whose agent no longer exists on the Worker.

### PI-M2 ★ Archive sync between a session and its agent
- **Where:** `cloud-archive.ts` (`ArchiveSync`, `archiveAgent`, `restoreAgent`), `session-list.ts` (`follow`, `placed`, `look`, `restore`), `cloud-sessions.ts` (`follow` of held `ArchiveSync` references, `remove`).
- **States:** the product of {session archived in Pi or not} × {`Placement.archived`} × {agent archived on the Worker or not}; the six that occur are in the diagram in [interfaces/pi-plugin.md](../interfaces/pi-plugin.md#archive-and-restore-both-ways).
- **Made from:** Pi's archived state of the workspace; the flag in the placement; `archivedAt` in the Worker's list as last read; an `ArchiveSync` object held per cloud session (only for sessions known when the plugin went live or started since); the `inTurn` queue; the look's `before` and `now` snapshots of the flags.
- **Moves on:** Pi's "Archive", un-archive and "Delete…"; the 60 s look; a cloud row pressed under "Archive"; the Worker's 409 (leading to stop-then-archive) and 404 (ignored).
- **Smells:** `ArchiveSync` does not watch "archived" itself: it watches whether the session "gives its agent anything", on the understanding that an archived session gives nothing, and re-reads the archived state when that changes. The retry is "a throw runs it again after a backoff", a property of Pi's `self.on`. Stop-then-archive is not one act: if the second archive fails the agent is left stopped and not archived. `follow` sets the flag before acting and rolls it back on failure, then throws, which ends that look (PI-19). With two sessions on one agent only one follows. "Delete…" runs the same archive but then forgets the placement, so a later restore makes a new session.

### PI-M3 The look
- **Where:** `session-list.ts` (`look`, the `session-list-looks` contribution, `LOOK_MS` 60 s, `NEW_MS` 120 s, `inTurn`), `pause.ts`.
- **States of the loop:** waiting; reading the Worker (up to 20 s); matching; failed (logged, back to waiting). **Per agent:** no session and not eligible (archived, on a runner, under 2 minutes old); no session and eligible → session made and started; session whose flag equals the Worker; session to follow.
- **Smells:** eligibility by age is a stand-in for "the plugin is not in the middle of creating this one". The loop starts with a wait, so a restarted Pi matches nothing for its first minute. The connection is read as "the one thing of the kind"; with none the loop spins silently.

### PI-M4 The connection and its kept lists
- **Where:** `server.ts` (`Snapshot`: `agents`, `approvals`, `refreshedAt`, `error`; `refresh`, `change`, `configure`), `connection.ts` (`Url`, `TokenRef`, `apiOf`), `worker-address.ts`, `fresh-list.ts` (module-level `askedAt`, `LIST_EVERY_MS` 5 s, half that as the minimum gap, visible pages only), `test/migration.test.ts`.
- **States:** not configured; configured and last read good; configured and last read failed (lists kept, `error` set); and, across them, how old the lists are (`refreshedAt`).
- **Smells:** the lists are read only when a page part asks or after an action; every consumer (cards, chips, Archive, other plugins, Pi's agents' `agents` tool, which reads fresh) sees a different age. `askedAt` is shared by every part on a page, so two parts refresh as one, and none refreshes when the tab is hidden. The look and the session links read the address separately (`WorkerAddress`) and do not update `error`. "Connected" is derived from stored values alone.

### PI-M5 A cloud session's link to its agent
- **Where:** `cloud-sessions.ts` (the `session-runner` contribution: the `open` map of sockets, `start`, `stop`, `remove`), `src/index.ts` (`GET /sessions/:id/connect`), `src/agent.ts` (`#connectPi`, `#piSession`, `#piSessionWorks`, `PI_SESSION_CHECK_MS` 15 s), `src/pi-session/session-host.ts` (`HEARTBEAT_CLOSE_MS` 60 s).
- **States:** no link; link open; replaced by a newer link (this Pi's or another's); closed by silence; the agent working with no link (kept alive by the 15 s check).
- **Smells:** one link per agent, last connection wins, with no notion of who was displaced (PI-22, and the two-session case). Messages typed in Pi bypass the Worker's `deliver`; the pieces of `deliver` that matter (owed, clear stopped, cancel self-archive, note the owner wrote, name on first message) are re-done by hand in `onMessage` and `#nameFromMessage`, and "restore if archived" is left to the agent becoming busy.

### PI-M6 Model choice across Pi and the Worker
- **Where:** `src/pi-session/session-host.ts` (`chosenElsewhere`, `showInPi`, `offeredInPi`, `apply`), `src/agent.ts` (`choiceElsewhere`, `choiceInPi`, `#keepChoice`, `#tellPiChoice`, `#recordModel`), `session-list.ts` (`choiceFor`).
- **States:** Pi's setting equals the agent's; another client chose and Pi has not shown it yet (`choiceElsewhere` set); Pi chose since (`choiceInPi` differs from Pi's setting → Pi wins, `choiceElsewhere` deleted); another client chose a model Pi does not offer (Pi's setting and the agent's differ for good).
- **Smells:** three records of "the model" (Pi's setting, `choiceInPi`, `choiceElsewhere`) plus the agent's own and the list's `model` column. "Whoever chose last wins" is decided by comparing snapshots, not times. The unshowable case has no state on screen (PI-15).

### PI-M7 Connections to sandboxes and terminals
- **Where:** `sandboxes.ts` (`Sandboxes`, `Sandbox`: `usedAt`, `working`, `terminals`; `CHECK_MS` 30 s, `IDLE_MS` 2 min, `TERMINAL_IDLE_MS` 30 min, `PASSIVE` requests), `cloud-machine.ts`, `test/sandboxes.test.ts`. The transport waits for the sandbox's first byte, since "a sandbox may take longer to wake than pi-env waits for its daemon".
- **States per session:** no connection; open and in use; open and idle (closes after 2 min); open with terminals (closes after 30 min at a prompt, never while a terminal runs a program); sandbox asleep (attach and close refuse with "The sandbox stopped, and its terminals with it."; listing does not wake it).
- **Smells:** an open Files view or a terminal keeps a sandbox awake (and billed) with nothing on screen saying so; "in use" is inferred from request types.

### PI-M8 The Desktop pane
- **Where:** `desktop-pane.tsx`, `desktop-session.ts` (`DesktopState`), `socket-relay.ts` (`relay`, `BACKLOG_BYTES` 4 MiB), `worker-api.ts` (`DESKTOP_TIMEOUT_MS` 90 s).
- **States:** `starting` ("Starting the desktop…"); `live`; `reconnecting` ("Connecting again…"); `failed` with a reason ("Trying again: *why*"); `unsupported`; and for a session not in the cloud, "This session has no cloud desktop.". The relay adds: forbidden (role lost), dropped for falling behind (closes 1013, the page reconnects).
- **Smells:** "failed" keeps retrying for good (seen against a Worker that can never start one); the "Keyboard" button is the only control and is disabled in every state but `live`.

### PI-M9 The approvals and chips block
- **Where:** `watch-chips.tsx` (`WaitsBelow`, `OfAgent`, `WatchChips`), `approvals.tsx`, `in-cloud.tsx` (`agent`: undefined = loading, null = local, a string = cloud).
- **States:** not a cloud session (nothing); loading (nothing); cloud with nothing waiting (nothing); approvals; chips; an action in flight (every button of the block disabled or pending); an action failed (one red line under the block).
- **Smells:** loading, local and "nothing waiting" look the same. One action state for all cards. Drawn from the kept list, so a decided approval's card stays until the refresh that follows the decision.

### PI-M10 The start screen's "Where it runs"
- **Where:** `start-where.tsx` (`pageAt`, `useStartPage`, `Where`).
- **States:** Pi's location page not found (control absent); machine chosen (This device, Cloud, another); a folder or repository chosen through Pi's menu; machines loading.
- **Smells:** state is Pi's, read through the DOM and a `MutationObserver` (PI-28). The item's wording switches between "Choose a folder…" and "Choose a repository…" on the chosen machine, though the menu it opens is the same.

### PI-M11 Two unreads
- **Where:** Pi's own session list (the blue dot); the Worker's `unread` / `seenThrough` (see M3 in `state-machines.md`).
- **States:** the four combinations of Pi's dot and the Worker's unread for one agent, all reachable, none connected (PI-05, PI-23).

## Corrections

- **`foundations/agent-states.md`, end of "The same states, place by place":** "The Pi plugin's list uses the same grouping, order and marks as the page (it shares `agent-groups.ts`)". Not so at `503c472`. The plugin has had no list since 0.18.0; `agent-groups.ts` is imported only by `web/` and the plugin's tests. Pi shows its own session list with a cloud before the name, no groups of the page's, no marks.
- **`README.md`, Reference:** "`clients/pi-roam/`: the Pi plugin, and the list and chat models the page shares with it". The models live in that folder but the plugin uses little of them (`isSession`, `sentRow`, `didOf`, `gist`, `isGoing`, and `schedule-label.ts`). They are the page's models kept in the plugin's folder.
- **`state-machines.md` P13:** lists `clients/pi-roam/agent-groups.ts` as where the list's groups live; right, but it is page-only code.
- **`list/answers-from-the-list.md`, "Slack, the command line and Pi":** "Pi shows the same list and marks through the shared list model; whether it shows these buttons is in interfaces/pi-plugin.md". Pi shows neither the list, the marks nor the buttons. Suggested replies appear nowhere in Pi; they are in the contract's rows for another plugin to draw.
- **`glossary.md`, "Archived":** "Archiving a family is all or nothing and is refused while any member is busy." From Pi it is not refused: the plugin stops the family and archives (PI-01). The list of what archives ("the owner ("Archive", swipe, "Archive done", …, CLI, Pi)") should add Pi's "Delete…".
- **`glossary.md`, "Session (Pi)":** "the plugin makes one Pi session per agent in use". Usually; more than one session can show one agent (PI-04), and agents under 2 minutes old, on runners or shared by others have none.
- **`glossary.md`, "Agent":** "It is created by the owner (page, Slack, CLI, Pi)". From Pi the agent is created when the session first starts, before any message, named "Pi session"; the first message then becomes its task.
- **`foundations/turn-model.md`, "What can start a run":** "Every one of these goes through the same door". A message typed in Pi does not: it is submitted over the session link straight to the agent's harness (`src/pi-session/session-host.ts` `submit`), and `src/agent.ts` `#connectPi` `onMessage` re-does part of what `deliver` does (owed, clear `stopped`, cancel self-archive, note the owner wrote, name on a first message). It carries Pi's request id, not the page's key, and an archived agent is restored only by becoming busy.
- **`foundations/turn-model.md`, "Stop":** "the turn's partial answer is lost". Seen in the offline Worker after Stop pressed in Pi: the partial answer ("…word880 word881") stayed in the conversation, in Pi and on the page at `/a/<id>` after a reload. Pi adds "Stopped" under it; the page adds nothing. (Stop on the page's own button was not tried here.)
- **`foundations/agent-states.md`, "Archived, and how an agent gets there and back":** "The seven-day sweep runs when the owner's list is read by any client, not on a timer." True, and a running Pi reads it every 60 s (every 5 s with a cloud session on screen), so for an owner with Pi running it is a timer (PI-20).
- **`foundations/agent-states.md`, names table, "An agent":** add Pi's other words: the machine "Cloud", "Scratch folder", "Where it runs" / "Where it works"; and note that the plugin's own strings say "agent" inside Pi ("What should the agent do?", "Wakes the agent only if…") while Pi says "session".
- **`clients/pi-roam/docs/extending.md` (the repository's own, not ours to edit):** says the contract's `agents` "holds the agents other members of the workspace shared too: they have `access`". `worker-api.ts` requests `/agents?all=1` without `shared=1`, and `src/index.ts` returns only the owner's own in that case.
- **`clients/pi-roam/CHANGELOG.md` 0.11.0:** "A message sent from the web page, the CLI or Slack no longer shows as from 'Someone'". It still does while queued (PI-09).
