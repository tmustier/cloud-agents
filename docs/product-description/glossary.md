# Glossary

The vocabulary used across these documents. When a document uses one of these words, it means exactly this. Where the page has its own wording, that wording is the term and is quoted; where it has none, a plain word is chosen and the code's name follows in brackets so it can be found.

The product itself uses several of these words loosely. Each entry says so where it does, because those are the places a redesign has to settle.

## The surface

**The page.** The web app served at the Worker's address: one screen made of the *list*, and beside or instead of it one of *chat*, *new agent*, *Usage* or *Settings*. It can be installed to a phone's home screen. Everything in `list/`, `start/`, `chat/` and `global/` is about the page.

**Narrow and wide.** The page has two layouts and one breakpoint: under 860 px of width it is *narrow* (one screen at a time, sliding between them; the list is the home screen), at 860 px and over it is *wide* (the list stays on the left, the other screen on the right). "Phone" and "desktop" in these documents mean narrow at 390×844 with touch, and wide at 1440×900 with a pointer and keyboard. A narrow desktop window is narrow; a tablet in landscape is wide. Touch is detected separately (`pointer: coarse`) and changes only what Enter does in the *message box*.

**The list.** The left or home screen, headed "Agents": approval cards, the search trigger, the filters, then *groups* of agent rows. See [list/list.md](list/list.md).

**The chat.** The screen for one agent, at `/a/<id>`: title bar, the *conversation*, the *dock* (next steps and the message box). The same word is used for the conversation itself in the code ("chat"); these documents say *conversation* for the content and *chat* for the screen.

**Beside the chat.** On a wide page of 1200 px or more, *Changes*, *Desktop* or a *portal* open as a second column to the right of the chat. From 860 to 1199 px there is a third, in-between layout: the list stays but the panel replaces the chat (seen at 1000 px; see [chat/changes.md](chat/changes.md)). On a narrow page each replaces the chat and has its own back button.

**The dock.** The bottom of the chat: the "Scroll to the end" button when scrolled away, the *next steps*, and the message box (or "read only" words on an agent shared to read).

**The bottom sheet.** On a narrow page, what the "More" (⋯) button and the line under the title open: name, project and repository, model and thinking, context and cost, doors to Desktop and Changes, and the menu's actions. On a wide page the same actions are a small popover menu and the figures sit under the message box.

**The palette.** The search and command dialog opened by ⌘K / Ctrl+K, the search field at the top of the list, or the magnifier on a narrow page.

**The owner.** The person an agent works for and the only one who sees its *unread* and *needs you* states, its approvals, its portals and its pin. In a one-person installation, the only person. In these documents "the owner" also means "the person using the page" unless a *member* is named.

**Member, admin, workspace.** A *workspace* is the set of people who sign in to one installation. Each is a *member*; an *admin* can add members and change workspace settings. Members see each other's agents only when those are *shared*.

## The objects

**Agent.** The product's one main object: a durable AI worker with a name, a *task* (its first message), a model, a *conversation*, usually a Linux *sandbox*, and a row in its owner's list. It is created by the owner (page, Slack, CLI, Pi) or by another agent, lasts until archived, and is never deleted. An agent is at once a conversation, a process, a machine and a unit of cost; the page shows all four through the one row and the one chat. The page calls it "agent" everywhere; Pi calls it a "session"; Slack binds one to a thread.

**Name and task.** The *task* is the text of the first message. The *name* starts as the first 60 characters of the task, and is replaced once, after the first run ends, by a 2-to-6-word title written by the *judge*, unless the owner renamed it meanwhile. Renaming by hand ("Rename") sticks.

**Child agent, parent, family.** An agent started by another agent (`agent_start`) is its *child*; the starter is the *parent*. A *family* is an agent with every agent below it. The list shows one row per family head and folds the rest behind a "*N* agents" line; most list states (mark, filters, resting, archive) are computed for the whole family. A *root* agent has no parent in the list.

**Project.** A named folder for agents, optionally tied to one GitHub repository and optionally shared. An agent is in one project or in none; a child lands in its parent's. The list makes one group per project, plus "No project". Not to be confused with the code's `Project` type in `src/project.ts`, which is a snapshot of a repository at start; these documents never use the word that way.

**Repository.** The GitHub repository an agent *started in* (`owner/name`), cloned into its sandbox with that repository's instructions and secrets. Fixed at start.

**Sandbox, runner, target.** Where an agent's tools act: by default its own Linux container (*sandbox*), which sleeps when the agent rests and can be replaced, restoring the last backup; or a paired machine of the owner's (*runner*, shown as `runner:<id>`). An agent on a runner has no Desktop and no repository start, and is not shown as a session in Pi.

**Conversation.** Everything said and done in one agent, as an ordered list of *entries*. It can be *compacted* ("Compact the conversation"): earlier entries stay visible but the model continues from a summary, shown as a marker "Earlier conversation, summarized".

**Entry.** One committed item of a conversation with an ascending number: a message to the agent (from the owner, another member, another agent, a child's report, a schedule, a watch, the watchdog), an answer or step by the agent, a tool result, a summary or a reset. Entries never change. Links to a message (`#m12`) and the *seen* and *said* marks are entry numbers.

**Message.** In these documents, something sent *to* an agent. The page shows six kinds differently: the owner's own (a bubble), another member's (a bubble with their name), another agent's (with that agent's name, linked), a *report* from a child, an *event* (news from GitHub, Cloudflare or a schedule), and a watchdog note. The agent's own text is an *answer*, never a "message" here, although the page's own labels say "Copy a link to this message" on both.

**Answer.** Text the agent wrote for a reader. A run can produce several; the *last answer* of a run is the one the page leaves showing, the judge reads, Slack receives, and a parent gets as the child's report. The agent is told to make it stand alone ([interfaces/agent-instructions.md](interfaces/agent-instructions.md)).

**Step.** A tool call with its result, or a stretch of the model's thinking. Steps between two answers show as one line ("Ran 3 commands, read 2 files…") that opens.

**Turn.** What lies between one thing that wakes an agent and the last answer to it: the waking message, then steps and interim answers, then the last answer. In the page a finished turn's middle is folded to "Worked for 2 hours 6 min ›" and only the waking message, what the turn *made*, and the last answer stay in view. "Turn" is the page's and the system prompt's word ("end your turn"). One *run* can contain several turns if messages were queued; see *run*.

**Run.** One continuous stretch of the agent being *busy*: from the moment a message is accepted while it is at rest until it has nothing left to do. Messages that arrive meanwhile are *steered* into it or *queued* behind it and belong to the same run for the purposes of state: the list's line, unread, needs-you and the Slack alert are decided once per run, when it ends, about its last answer. The code says "run" (`#settleRun`, "The run ended:"); the page shows the word only in that failure line.

**Made things.** What a turn left to look at, kept in view under the folded turn: files the agent sent (`send_file`), pictures, before-and-after pairs, and the agents it started.

**Approval.** A request to run one gated tool call (today: sending an email and similar actions that reach people) with exactly those arguments. It waits up to 24 hours, shows as a card in the chat and above the list, as a Slack message with buttons, and in `cloud-agents approvals`; "Approve" or "Refuse" (the same words in Slack) decides it once, and it is "Refused if you don't answer by" the deadline. While one waits, the agent is *busy* and cannot be archived.

**Suggested replies.** Up to three short answers the judge wrote for the owner, at most 60 characters each. Only exactly "Yes" and "No" are sent as they are; any other is put in the message box to edit.

**Next steps.** The row of buttons above the message box when the agent is at rest: suggested replies, "Archive", "Ship", "Review", and on a narrow page "Next *name* ›".

**Schedule.** Something an agent set up to be woken later or repeatedly (`schedule` tool): once, every *N* minutes, or at a time of day on some weekdays; optionally with a script that runs first and wakes the agent only if it prints something. Shown as a calendar sign on the row and a chip under the chat.

**Watch.** Something an agent set up to be woken by news: a GitHub pull request, issue or commit (`github_watch`), or a failing Cloudflare Worker (`worker_watch`). Shown as an eye sign on the row ("watching for news") and a chip under the chat.

**Portal.** A web app running in the agent's sandbox that the agent opened to its owner on a port, with a title. Shown as a chip under the chat that opens it beside the chat. Only the owner gets portals.

**Landing.** How far a branch the agent committed to has got on GitHub: `unpushed`, `pushed`, `open` (a pull request), `closed`, `merged`, `released`. A landing is *over* when nothing more is expected (as far as its repository takes work, or its pull request was closed). The row shows the least advanced one still on its way ("PR 12 open", "On rain-alerts, not merged"), or the furthest once all are over ("PR 38 released").

**Draft.** What is written in a message box and not yet sent, including attachments and chips. Kept per agent (and per new-agent screen) in the tab and on the Worker, so it follows the owner to another device.

**File.** Something attached to a message by a person, or sent by the agent with `send_file`. Stored on the Worker; pictures and recordings show inline.

## State

The page computes three independent things about an agent and then shows one *mark*. The full account is in [foundations/agent-states.md](foundations/agent-states.md); these are the definitions.

**Run state** (`status`). One of five words, stored per agent and shown raw in Slack and the CLI: `running`, `waiting_approval`, `idle`, `failed`, `stopped`. Never shown as a word in the page.

**Busy.** `running` or `waiting_approval`. A busy agent cannot be archived and has no unread or question state.

**Working.** The page's word for `running` only: the turning ring on a row, the pulsing dot elsewhere, the "Working" filter, "Working…" under the conversation, "1 working". An agent waiting for an approval is busy but not "working" in the page.

**At rest.** Not busy: `idle`, `failed` or `stopped`. (The code says "resting" for something narrower; see *resting*.)

**Waiting.** Used by the product for four different things, which is why these documents avoid the bare word: (1) *waits for your approval*; (2) *waits for you* with a question or failure (see *needs you*); (3) waits for the world, meaning it has a watch or schedule and will wake by itself; (4) a queued message that waits for the run to end. Each document says which.

**Owed.** A run is *owed* to the owner when a person, a schedule, a watch or the watchdog caused it, and not when another agent did (that agent gets the answer instead). A run that started for an agent and was then written to by a person becomes owed. Only owed runs can make an agent unread, need you, or alert Slack. (An agent restarted with no known cause is owed only if it has no parent.)

**Said through** (`saidThrough`). The number of the newest entry of the agent's last ended run. Missing while it has never ended a run, and after a run that was stopped.

**Seen through** (`seenThrough`). The newest entry the owner has had on screen: the end of the conversation was in view, in a visible page, with the chat *settled*. Stored on the Worker, so it is the same on every device. Set to 0 by "Mark as unread".

**Unread.** An agent at rest whose last owed run ended on an entry the owner has not seen (said through > seen through), or which the owner marked unread. Shown as a bold name and, when nothing stronger applies, a blue dot. Cleared by seeing the end of the conversation, by swiping right ("Read"), by archiving, and by the agent becoming busy again (the state is not shown while busy and is recomputed when the run ends).

**Needs you** (`needsYou`). The agent is stopped at a point only the owner can move it past. Three kinds: `approval` (an approval waits; applies even while busy), `question` (the judge found that the last answer of an owed run asks something, offers a step that waits for a yes, or the judge could not tell), `failure` (the last owed run failed). A question or failure keeps needing you after it has been read, until the agent runs again or is archived; it does not apply to a stopped agent. The page shows this as "?" (question or approval) or "!" (failure), the "Needs you" filter, "for you" in a family's line, and "with news" in the back button. Another member never sees it.

**Failed.** Run state `failed`: the last run ended without an answer for a reason other than being stopped (the model's provider, a limit, the host being shut down repeatedly, "probably out of memory"). The row says "Failed: *reason*" in red. Being stopped is not failing.

**Stopped.** Two different things. *Stopping a run* (the Stop button, `abort`): the run ends, queued messages are withdrawn and returned to the message box, the agent is at rest as `idle`, and nothing is recorded as failed or unread. *Stopping an agent* ("Stop it and its agents", `cloud-agents stop`, `agent_stop`, `!stop`): the run is ended and also its schedules, watches and portals are removed and its sandbox is shut down; run state becomes `stopped` until the next message. The page labels both "Stop".

**Done.** In the page, a family none of whose members is busy, needs you or is unread, which has no watch or schedule, and all of whose landings are *over* (merged, released, or closed). Shown as a green tick, counted as "*N* done", and offered "Archive done". An agent that committed to no branch is never "done" in this sense, however finished its work is. The judge's status line may still say "Done" or "Merged"; that is text, not this state.

**Quiet.** A family with no mark, or with only a question (not an approval), that has neither done anything nor been looked at for 3 days. Counted as "*N* quiet".

**Resting.** Done or quiet. Resting families are folded behind one line at the end of their group ("2 done · 1 quiet"). Pinned and archived groups have no resting fold.

**Mark** (`signOf`). The one sign at the left of a row, for the whole family, the first that holds: *needs you* "?" (any member has a question or an approval), *failed* "!" (any member's failure needs you), *working* (turning ring; any member is `running`), *unread* (blue dot), *done* (green tick), or none.

**Status line** (`activity`). The grey line under a row's name. While working: what the agent is doing now ("npm test -- --run src/offline", "Reading src/offline.ts", "Using github watch"). At rest: the judge's one-line account of the last run, at most 12 words ("Asks whether to open a pull request", "Merged, checks green"), or the first line of the answer if no judge could run, or "Finished without an answer". With an approval: "Waits for your approval". Failed: "Failed: *reason*". Before it, where they apply: the other member's name, and the landing label.

**Pinned.** A flag the owner sets on an agent. A family with any pinned member moves to the "Pinned" group at the top, out of its project's group, and is never auto-archived or folded as resting.

**Archived.** Put away: out of every group but "Archived" (folded by default, at the bottom), out of filters, counts, the back button's news and other members' lists. Its schedules and watches are ended for good and its portals closed. Nothing is deleted; the conversation still opens and a message *restores* it. Archiving a family is all or nothing and is refused while any member is busy. Four things archive: the owner ("Archive", swipe, "Archive done", ⌘⇧E / Ctrl+Shift+E, CLI, Pi), the agent itself (`agent_archive`, "once this turn has ended, unless it fails, asks your owner something or gets another message"), a parent agent, and time (seven days quiet). Archiving marks the last answer as seen.

**Restored.** No longer archived. Happens by "Restore", by any message that the agent accepts, and by the agent becoming busy for any reason.

**Shared.** An agent's owner (or its project, or the workspace default) lets every member open it: *to read* ("Shared: workspace can read") or *to prompt* ("Shared: workspace can prompt": send messages and stop runs, "with their sign-ins and at their cost"). Children are shared the same way. Shared agents of others appear in the "Shared with you" group.

**Held.** While an agent is open, its row does not sink below the place it had when it was opened, so that reading it does not move it away under the owner's eyes.

**Settled.** A chat is settled when its live link is up to date, the agent is not busy and nothing is queued. Only a settled chat can be marked seen or show suggested replies.

**From before.** A chat shown from this tab's memory while the live link is still being opened. It can be a few seconds or many minutes old; nothing on screen says so.

## Modes

**Access.** *Own*, *shared to read*, or *shared to prompt*. Decides which controls exist at all.

**Model and thinking.** Each agent has a `provider/model` and a thinking level, changeable at rest or mid-run "from the next model request on".

**Filter.** One of "Needs you", "Unread", "Working" above the list; pressing one shows only families that have such a member, with resting folds opened and Archived hidden. Not kept across a reload.

## The interaction

**Send.** Give a message to an agent at rest: it is accepted and a run starts.

**Steer.** Send a message to a working agent so that it reads it at its next step, within the current run. In the page a message sent from the box to an agent the page knows to be working is a steer; it shows under the conversation with "Sending to the running agent" until the agent takes it.

**Queue.** Send a message that waits until the current run ends and then starts the next turn. The page queues the suggested replies, "Ship" and "Review" (which cannot be pressed while working), and a box message sent in the moment before the page learns the agent started; otherwise queued messages come from other interfaces (Slack, the CLI without `--steer`, schedules, watches, other agents). They show with "Queued", in the same bubble as the owner's own messages whoever sent them.

**Sending….** The page's own state for a message between the press and the Worker's answer, shown greyed with "Sending…". Messages are delivered one at a time in the order sent.

**Wake.** Anything that starts a run without the owner writing: a schedule coming due (or its script printing), news from a watch, a child's report, another agent's message, an approval decided, another member's prompt, the watchdog. Shown in the conversation as an event, a report or a message with a name.

**Judge.** A small model that reads the task, the last message and the last answer when an owed or unowed run ends with an answer, and returns a title (first run only), the status line, whether it *needs an answer*, and suggested replies. It takes up to a minute; until it returns, the row shows the run as ended but with no new line. If no small model is available or it fails, the result is "unsure": the answer's first line, needs you, no replies, no Slack alert.

**Tell.** Alert the owner outside the page about an ended run that needs them: 15 seconds after judging, unless the owner has seen that entry by then or was already told (a Slack thread got the answer, or the agent used `alert_owner` during the run). Retries from one minute, doubling, up to an hour apart. Children's runs are never told.

**Alert.** A message that reaches the owner's phone: web push on devices where the bell is on, and Slack only when no signed-in device took the push (they are alternatives, not both). Sent for an approval ("Waits for your approval of *tool*"), for a *tell*, and when the agent calls `alert_owner`.

## Events that end or interrupt

**Stop.** See *stopped*. In interrupt tables, "Stop" means stopping the run unless "the agent" is said.

**Withdrawn.** A queued or steered message that had not been taken when the run was stopped is removed from the conversation and, if this person wrote it, put back in the message box. Reports from children are kept instead.

**Ends.** A run *ends* in one of three ways: *answered* (it wrote a last answer, or finished with none), *failed*, or *stopped* (aborted). Only the first is judged; only the first two can need you.

**Expired.** An approval not decided within 24 hours: the call is not run and the agent is told "Your owner did not approve this within a day".

**Signed out.** The page's sign-in has run out. The list and chats in the tab are forgotten, and the page reloads itself to sign in again unless the owner is typing.

**Cut off.** The chat's live link is down or stale (no data for 45 seconds, or 5 seconds when the page is shown again). The chat keeps showing what it had, is not *settled*, and reconnects by itself with waits doubling from half a second to 15 seconds.

## The interface

**Group.** A foldable section of the list: "Pinned", one per project, "No project", "Shared with you", "Archived". Folding is remembered per device.

**Row.** One agent in the list: mark, name (bold if unread), on the right the calendar and eye signs and the time since it last did something ("now", "5m", "3h", "2d") or nothing while working, and the status line below.

**Card.** An approval, shown above the list (for agents other than the open one) and in the open agent's conversation.

**Chip.** A small labelled token: under a chat for each watch, schedule and portal (each with a way to end it); in the message box for an attached file, a quote, or a line comment.

**Notice.** A line of red text where an action failed ("Can't reach the server."). There is no global error surface; each control shows its own.

**Sign.** A small icon without words: the mark, the calendar ("has a schedule"), the eye ("watching for news").

## Other interfaces

**Thread** (Slack). A Slack thread bound to one agent: a first mention starts the agent, replies in the thread are messages to it, and its last answer of each run is posted back.

**Session** (Pi). Pi's name for a conversation; the plugin makes one Pi session per agent in use and keeps Pi's archived flag equal to the agent's.

**Fleet** (CLI, Slack, the agent's tools). The tree of all of an owner's agents, as `cloud-agents ls`, `!ls` and `agents_list` print it.
