# Raw findings: Slack

From drafting [interfaces/slack.md](../interfaces/slack.md). Real Slack was not available. "Seen (offline)" means: the offline Worker (`npm run dev:offline`), a member `thomas` linked to Slack ID `U0FFL1NE`, events and button presses signed by hand and posted to `/slack/events` and `/slack/interactions`, and every outgoing `chat.postMessage` and `response_url` call captured by a temporary, uncommitted stand-in for `slack.com` in `offline/outside.ts`. The captured posts are in [pictures/slack/offline-slack-posts.txt](../pictures/slack/offline-slack-posts.txt) (lines cut at 900 characters; `SLACKPOST <fake ts> <body>` and `SLACKHOOK <body>`). The stand-in model repeats the message ("You said: …") and calls tools named on lines such as `/alert_owner {…}`. How Slack renders or notifies was never seen.

## Triage candidates

### S1. One answer is posted in the thread once for every Slack message it settles
- **Where the owner meets it:** a thread in which they wrote more than one message during a run (`!steer`, or a reply that the run absorbed).
- **What happens / expected:** the same final answer appears two or more times in a row. Expected once.
- **Reproduce (seen):** start an agent that parks (an approval); send `!steer a steer while it waits` in the thread; approve. Thread gets "You said: a steer while it waits" twice (posts 764.711 and 764.749 in the capture), then the queued reply's own answer.
- **Why:** `src/agent.ts` `#reconcile` loops over `pending_replies` rows, one per Slack message (`#recordPendingReply` in `deliver`), and posts `settled.text` for each; a steered message and the task are settled by the same answer.
- **Severity:** medium. **Kind:** fix. **Status:** seen (offline).

### S2. `!stop` posts each "Agent ended unanswered" line twice
- **Where:** the thread after `!stop` while a Slack message is unanswered.
- **What happens:** with a task and one queued reply, "Agent ended unanswered (aborted). Run `!status` for details." appeared four times, then "Stopped 1 agent(s): `87e88113`". Expected two at most (one per S1), arguably one.
- **Reproduce (seen):** DM a task that parks on an approval; reply once in the thread; `!stop`.
- **Why (inference):** `Agent.stop` calls `#reconcile` directly while the sync loop triggered by `harness.abort()` runs another pass; both read `pending_replies WHERE delivered_at IS NULL` before either marks the rows delivered. `postSlackReply` has no idempotency key.
- **Severity:** medium. **Kind:** fix. **Status:** seen (offline).

### S3. A re-sent starting event runs the task twice
- **Where:** a new thread, when Slack retries the event (it does when it gets no 200 within 3 seconds).
- **What happens:** the agent runs the task, then runs it again as a queued follow-up; two answers in the thread, double cost, and any side effects twice. Expected: a retry is ignored.
- **Reproduce (seen):** post the same top-level `message.im` event twice, 4 s apart. Thread: "Started agent …", "You said: Second task", "You said: Second task".
- **Why:** `src/index.ts` `dispatchSlackMessage`: the first delivery goes through `Agent.start` with the id `task:<agent id>`; the retry finds the thread bound and calls `deliver` with `slack:<message ts>`, a different id, so the harness does not deduplicate. `event.eventId` is parsed and never used; `x-slack-retry-num` is not read. `specs/SlackBridge.tla` asserts `AtMostOneMessagePerEvent` over a single counter that cannot exceed 1 by construction.
- **Severity:** high (one action done twice; an agent's side effects repeated). **Kind:** fix. **Status:** seen (offline).

### S4. Only answers to messages sent from Slack reach the thread
- **Where:** any thread after its first answer.
- **What happens:** "I'll reply here when done" is posted once; runs caused by a child's report, a schedule, a watch, the page or the CLI post nothing in the thread. A long task that fans out to children "finishes" in the thread with "Started child agent …" and the real result never arrives there. If such a later run asks or fails, a separate alert arrives as a new direct message with a different thread. Expected: either the thread follows the agent, or the first post does not promise it.
- **Reproduce (seen):** DM `/agent_start {"task":"child says hi","wait":false}`; the thread gets the answer about starting the child; the run on the child's report posts nothing.
- **Why:** replies are owed per input (`pending_replies` keyed by operation id with `replyTo.slack`), not per agent; `#reconcile` posts only for those rows.
- **Severity:** high (the thread is a dead end for exactly the long tasks agents are for). **Kind:** product call. **Status:** seen (offline).

### S5. Every top-level direct message starts a new agent, including a misplaced reply and any unknown `!command`
- **Where:** the direct-message channel with the bot.
- **What happens:** answering an alert at the top level instead of in its thread starts an unrelated agent with the answer ("yes, go ahead") as its task. `!help`, `!archive`, `!STOP`, `!stop  --tree` (two spaces), a bare `!steer` are tasks or messages, not errors. `steer: X` at top level starts an agent with task "X". Expected: at least unknown `!words` refused; a visible difference between "new agent" and "reply".
- **Reproduce (seen):** DM `!help` → "Started agent `38b90d8d` …" then "You said: !help". `!STOP` in a bound thread → "You said: !STOP".
- **Why:** `parseSlackCommand` (exact, case-sensitive matches; everything else is a message); `dispatchSlackMessage` starts an agent for any message in an unbound thread; in a DM every top-level message is its own thread.
- **Severity:** medium (creates agents and cost by mistake; the alert's small print "reply in this message's thread" is the only guard). **Kind:** product call. **Status:** seen (offline).

### S6. A direct message with a file or picture is dropped whole, silently
- **Where:** DM to the bot with an attachment; also any edited message.
- **What happens:** nothing: no agent, no reply, the text is lost too. In a channel mention the text arrives and the file is ignored. Expected: the text delivered, or a reply saying files are not taken.
- **Reproduce (seen):** event with `subtype: "file_share"` → no post, no agent.
- **Why:** `parseSlackEventPayload` returns `ignore` when `event.subtype !== undefined`; the manifest has no `files:read` scope.
- **Severity:** medium (a dead end with no feedback). **Kind:** product call (files) / fix (feedback). **Status:** seen (offline) for the drop; that real Slack sets `file_share` on such messages is from Slack's documentation, not seen.

### S7. In a channel thread, replies without a mention never arrive
- **Where:** a thread started by mentioning the bot in a channel.
- **What happens:** the owner replies in the thread as the bot's first post invites ("I'll reply here…"), and nothing happens. Only messages that mention the bot again are received. In direct messages plain replies work.
- **Why:** `slack-app-manifest.yaml` subscribes to `app_mention` and `message.im` only, with no `channels:history`.
- **Severity:** medium. **Kind:** product call. **Status:** read only.

### S8. `!stop` is the heavy stop, and Slack has no light one
- **Where:** `!stop` in a thread.
- **What happens:** it removes the agent's schedules and watches, closes portals and shuts the sandbox down, the same as the page's "Stop it and its agents" (minus children). The reply "Stopped 1 agent(s): `id`" does not say so. The page's Stop button (end this run, keep everything) has no Slack command. Queued Slack messages are withdrawn and not returned.
- **Why:** `dispatchSlackMessage` calls `Agent.stop("stopped from Slack")` (the reason is unused: the parameter is `_reason`); there is no route to `Agent.abort` from Slack. Stop warnings (`stop` returns one) are dropped.
- **Severity:** medium (silently more destructive than the word suggests). **Kind:** product call. **Status:** seen (offline) for the output and `[stopped]`; the removal of schedules and watches is read.

### S9. Stopping an agent that waits for an approval leaves the approval pending
- **Where:** `!stop` (also Stop on the page) while an approval card is out.
- **What happens:** the approval stays pending for up to 24 h. The card keeps its buttons; `GET /approvals` lists it; the agent shows `[stopped]` at first, then `[waiting_approval]` and "needs you: approval" again after its next message even though it is at rest and answering. Pressing "Approve" replaces the card with "*Approved* by @you" although nothing runs (the Worker's own answer says `"delivered":"closed"`).
- **Reproduce (seen):** DM a task that calls `superhuman__send_email`; `!stop`; send another message in the thread; `!ls` shows `[waiting_approval $0.0007]`; press Approve.
- **Why:** nothing in `Agent.stop` / `abort` withdraws rows from Control's `approvals`; `reportAgentState` (`src/control.ts` about line 1505) paints `waiting_approval` over any reported status except `stopped` while `pending_approvals > 0`; `handleSlackInteractions` shows the resolved card whatever `Agent.decide` returned.
- **Severity:** high (state shown wrongly for a day; a confirmation of something that did not happen). **Kind:** fix. **Status:** seen (offline). Belongs with `chat/approvals.md` too.

### S10. Approval cards are never updated when decided elsewhere, and a stale press overwrites the card with an error
- **Where:** a card in the direct messages after deciding on the page, the CLI, Pi, another copy of the card (`!approvals`), or after 24 h.
- **What happens:** buttons stay live. Pressing gives "Could not apply decision: No pending approval <64 hex characters>", which replaces the card's text; a second press of the *same* button after the decision was delivered does the same to a card that had read "*Approved* by …". Expected: cards resolve everywhere, or a stale press says what was decided.
- **Reproduce (seen):** approve once; press Approve again → HTTP 409 and the replacement text.
- **Why:** Control keeps no record of the card's channel and timestamp (the `SlackApprovalAction.channel` / `messageTs` fields are parsed and unused), so it cannot `chat.update`; `approvalToDecide` throws once nothing is pending or undelivered. `SlackBridge.tla` says a repeated same decision is idempotent; in code that holds only until `delivered_at` is set.
- **Severity:** medium. **Kind:** fix. **Status:** seen (offline).

### S11. Long approval arguments are cut with no mark, and the card has no link to the page
- **Where:** an approval card for a call with large arguments (an email body).
- **What happens:** the text is cut to fit 3,000 characters (name and tool at 200 each); nothing shows that it was cut; the card links nowhere. The owner approves "exactly those arguments" without having been able to read them all.
- **Why:** `src/slack.ts` `approvalText`, `escapedWithin` (plain slice), `MAX_SECTION = 3000`, `MAX_NAME = 200`; `buildApprovalBlocks` takes no URL (compare `buildAlertBlocks`).
- **Severity:** high (confirming something not fully shown). **Kind:** fix. **Status:** read only (`test/slack.test.ts` "keeps an approval within Slack's limit").

### S12. The thread never says the agent waits for an approval, and the card may not come to Slack at all
- **Where:** an agent started in Slack that calls a gated tool.
- **What happens:** the thread stays silent. The card goes to the owner's direct messages, not the thread, even for a channel-started agent; and it is not sent to Slack at all when a signed-in device took the web push. The owner watching the thread sees an agent that never answers.
- **Why:** `Control.#notify` → `#messageOwner` → `tellOwner` (`src/owner-message.ts`): Slack only when push was not delivered `inFull`; `#messageInSlack` posts to the user, never a channel.
- **Severity:** medium. **Kind:** product call. **Status:** card in DM seen (offline); the push-took-it path read only (`test/owner-message.test.ts`).

### S13. "Run `!status` for details" points to a command with no details
- **Where:** "Agent ended unanswered (model_error). Run `!status` for details."
- **What happens:** `!status` prints `busy=false, sandbox=false, cost=$0.0000`. The failure's detail (the page's "The run ended: …", the list's "Failed: reason") is not available in Slack. The reason is a code word (`aborted`, `model_error`, `no_model`), and "aborted" is used for the owner's own stop.
- **Why:** `#reconcile` builds the line from `settled.reason`; `!status` in `dispatchSlackMessage` prints three fields of `Agent.status()`.
- **Severity:** low. **Kind:** fix. **Status:** seen (offline).

### S14. Thread answers are the agent's Markdown sent as Slack markup, unescaped
- **Where:** every answer in a thread.
- **What happens:** `postSlackReply` sends the answer as `text` with no blocks and no `slackEscape`. Alerts use a `markdown` block and escape their fallback. So the same answer reads properly as an alert and as raw `**`, `#`, tables and `[x](y)` in a thread; `<…>` sequences may be read by Slack as links or mentions (inference). The agent is not told its reader is in Slack.
- **Why:** `src/control.ts` `postSlackReply` vs `#messageInSlack` + `buildAlertBlocks`.
- **Severity:** medium. **Kind:** fix. **Status:** the payloads seen (offline); the rendering not seen.

### S15. A thread post that Slack refuses is retried every 5 seconds with no end
- **Where:** an agent whose thread's channel the bot was removed from, or whose token was revoked.
- **What happens:** `#reconcile` returns `REPLY_RETRY_MS` (5 s) for ever; nothing is shown anywhere; the agent's own archive request is held back while it retries; a multi-part answer is re-posted from part one each try if a later part fails. By contrast a missing token marks the reply delivered and drops it.
- **Why:** `src/agent.ts` `#reconcile` (`needsRetry`), `src/control.ts` `postSlackReply` (throws on `!ok`, returns `false` with no token).
- **Severity:** medium. **Kind:** fix. **Status:** read only.

### S16. `!ls` and `!approvals` typed in a channel publish the owner's list and pending tool arguments
- **Where:** any channel the bot is in.
- **What happens:** `!ls` prints up to 25 agent names, states and costs; `!approvals` posts up to 10 cards for *all* the owner's pending approvals (not the thread's agent) with arguments (email recipients and bodies) and buttons. Others' presses are ignored silently. Both caps are silent.
- **Why:** `dispatchSlackMessage`: `control.approvals(true).slice(0, 10)`, `formatFleetTree(rows).slice(0, 25)`, `reply` posts in the event's channel.
- **Severity:** medium. **Kind:** product call. **Status:** seen (offline) for the output in a channel thread; the caps read.

### S17. People who are not linked, or write in another member's thread, get no reply at all
- **Where:** a colleague mentioning the bot; a member replying in a teammate's agent thread; anyone pressing a button that is not theirs.
- **What happens:** HTTP 200, nothing posted. The bot looks broken.
- **Why:** `handleSlackEvents` returns early on `principal === undefined` and on `threadOwner !== principal.owner`; `handleSlackInteractions` likewise.
- **Severity:** low. **Kind:** product call. **Status:** seen (offline) for an unlinked user's message and press; the second-member case read.

### S18. Replying in the thread of a job alert or the Cloudflare-costs message starts an unrelated agent
- **Where:** the bot's direct messages that are not about one agent's run: job-watch alerts, and "… An agent is finding out why: <link>".
- **What happens:** these messages are not bound to any agent (the costs message even names one), so a reply in their thread starts a new agent with the reply as its task.
- **Why:** `src/control.ts` `#tellCloudflareJump` and the `JobWatches` `send` call `slackPostMessage` directly without `bindSlackThread`.
- **Severity:** low. **Kind:** fix (bind the costs message to its agent). **Status:** read only.

### S19. Slack alerts and push are alternatives, and "delivered to a push service" counts as told
- **Where:** an owner with the bell on on any signed-in device.
- **What happens:** Slack gets no alert and no approval card when a push service accepted the notification, whether or not a person saw it (a closed laptop). `alert_owner` is described to the agent as "through Slack. Their reply reaches you"; by push there is no thread to reply in. When neither Slack nor push is available the tell is counted as done, silently.
- **Why:** `src/owner-message.ts` `tellOwner`; `src/control.ts` `alertUnlessSeen` returns `delivery.kind !== "failed"`.
- **Severity:** medium. **Kind:** product call. **Status:** read only (`test/owner-message.test.ts`). Owned by `global/notifications.md`.

### S20. Nothing acknowledges a reply, a steer, or progress
- **Where:** any bound thread.
- **What happens:** no reaction, no "queued", no "steering", no sign of work for the whole run. A queued message and a dropped one (S6, S7, S17) look the same until the answer does or does not come.
- **Why:** `dispatchSlackMessage` returns after `deliver` without posting; the manifest has no `reactions:write`.
- **Severity:** medium. **Kind:** product call. **Status:** seen (offline).

### S21. An agent can have many threads, each showing part of the conversation; the page shows none of it
- **Where:** an agent with a starting thread plus alert and approval-card threads; the same agent on the page.
- **What happens:** each thread shows only answers to messages typed in it. The page shows Slack messages as ordinary owner bubbles with no source, and gives no hint that threads exist. Bindings are permanent and cannot be listed or removed.
- **Why:** `slack_threads` (`INSERT OR IGNORE`, no delete, no reverse lookup); the author `slack:<user>` is stored on the entry and not used by `web/`.
- **Severity:** low. **Kind:** product call. **Status:** seen (offline) for replies through an alert thread; the page side read (no "slack" in `web/` apart from a placeholder in `settings-keys.tsx`).

### S22. Small things
- "No agent is bound to this thread yet." for a top-level `!status` in a DM, where the "thread" is the command itself and can never be bound. Low, copy. Seen.
- "Stopped 1 agent(s)". Low, copy. Seen.
- `!status` says `busy=true` for an agent waiting for approval and does not say archived for an archived one. Low. Seen.
- Agent names from Slack are the first 60 characters of the message, line breaks included, which lands inside `*…*` in `!ls` and the cards. Low. Seen in the payloads.
- Linking a Slack ID is possible only from the command line (`users add --slack`); the page cannot do it or show it. Low, product call. Read.
- In the offline Worker the primary owner is called `owner`, which `normalizeOwnerId` refuses ("Invalid owner id"), so `POST /users {owner:"owner", slackUserId}` fails there and the primary cannot be linked to Slack offline; `test/offline.e2e.test.ts` "lets a key alone…" does exactly that call (not run here; may depend on the environment's `OWNER`). Low. Seen.

## State machines

### Slack thread binding
- **Where:** `src/control.ts` table `slack_threads` (`bindSlackThread`, `slackThreadAgent`), per owner; `src/directory.ts` table `slack_thread_owners` (`bindSlackThreadOwner`, `slackThreadOwner`), workspace-wide; written from `src/index.ts` `dispatchSlackMessage` and `src/control.ts` `#messageInSlack` via `deliverToOwner`.
- **States per (channel, thread):** unbound; agent made but thread not yet bound (between `keepNew` and `bindSlackThread`); bound in Control but owner not registered in Directory (`register` failed three times: logged `slack_thread_not_registered`); bound and registered. There is no unbound-again.
- **Made from:** two rows in two Durable Objects written one after the other, plus the agent's `requestId = slack:<channel>:<thread>`.
- **Moves on:** the first accepted message in the thread; an alert or approval card being posted (its own message becomes a bound thread).
- **Smells:** "bound in Control, unregistered in Directory" lets another linked member write into the thread: the owner check passes (no owner known), then the message is looked up in *their* Control, finds no binding, and starts *their* agent in the same thread. (Read only, inference.) Many threads to one agent with no reverse index. `INSERT OR IGNORE` means the first binding wins for ever. The spec's `threadAgents ∈ {0,1}` models none of this.

### Delivery of one Slack message (deduplication)
- **Where:** `src/index.ts` `dispatchSlackMessage`; `src/agent.ts` `start`, `deliver`; the harness's operation ids.
- **States:** not seen; seen as the starting message (id `task:<agent>`); seen as a thread reply (id `slack:<message ts>`); seen again.
- **Smells:** the same Slack event has two possible ids depending on whether the thread was bound when it arrived, so a retry of a starting message is a new message (S3). `eventId` is parsed and unused. Message timestamps are unique per channel, the id has no channel.

### Reply owed to a thread
- **Where:** `src/agent.ts` table `pending_replies` (`#recordPendingReply`, the loop in `#reconcile`), `toldInputs` (`#noteTold`, `#toldElsewhere`).
- **States per Slack message:** recorded and still pending in the harness; settled, not yet posted; posted (`delivered_at` set) and noted as told; posted but not noted (no submission found); "delivered" without posting (no bot token); failing to post (retry every 5 s, unbounded).
- **Made from:** one row per message, the harness's pending set, a 5 s timeout on `harness.wait`, a 50-entry list of told inputs.
- **Smells:** one row per message, not per answer (S1); two reconcile passes can both post before either marks (S2); the retry has no cap and blocks `#archiveIfAsked`; a timeout or "aborted" error from `wait` is swallowed without retry being requested; chunked posts are not resumable.

### Approval card in Slack
- **Where:** `src/control.ts` `#notify`, `src/index.ts` `handleSlackInteractions` and the `!approvals` branch, `src/slack.ts` builders. Sits on top of M5 (Approval) in `state-machines.md`.
- **States per card (there can be several per approval):** not sent (push took it); live with buttons; replaced by "*Approved* / *Refused* by"; replaced by "Could not apply decision: …"; live but stale (decided elsewhere, expired, agent stopped).
- **Smells:** the Worker does not remember any card, so "live but stale" is permanent and unobservable; a card can go from "*Approved* by" to "Could not apply decision" by a second press; "Approved" is shown even when the agent's task was already closed (S9).

### Telling the owner (Slack or push)
- **Where:** `src/owner-message.ts` `tellOwner`, `deliverToOwner`, `eitherWay`; `src/control.ts` `#messageOwner`, `alertUnlessSeen` (`told_through`); `src/agent.ts` `#tellOwner`; `src/outcome.ts` `tellAt`, `afterTelling`. Extends M2.
- **States:** not due; due at `tellAt`; told elsewhere (thread or `alert_owner`); seen; push delivered in full (Slack skipped); Slack delivered (thread bound, `told_through` set); failed, retry at 1, 2, 4 … 60 min; unavailable (counted as told).
- **Smells:** "unavailable" and "delivered" both end the machine, so an owner with neither Slack nor push is never told and nothing records it; `told_through` is set by either route, so a push to a device nobody looks at suppresses Slack for good.

## Corrections

- **glossary.md, "Approval"** and **foundations/agent-states.md** ("Slack message with Approve / Reject buttons"; names table "Reject (Slack)"): Slack's buttons read "Approve" and "Refuse", and the card afterwards "*Approved* by" / "*Refused* by" (`src/slack.ts` `buildApprovalBlocks`; seen in the captured payloads). "Reject" appears nowhere in the Slack code. Page and Slack use the same word; only the CLI's `deny` differs.
- **foundations/agent-states.md, technical note on `waiting_approval`** ("The Worker rewrites `running` to `waiting_approval`"): it rewrites any reported state except `stopped` (`src/control.ts` about line 1505: `pendingApprovals > 0 && report.status !== "stopped" ? "waiting_approval" : report.status`). An agent at rest with a leftover approval shows `waiting_approval` (seen offline, S9). The run-state diagram's `waiting_approval --> stopped` should note that the approval survives and the state returns after the next message.
- **foundations/agent-states.md, table "The same states, place by place"**, column "Web push / Slack alert": push and Slack are not both sent. Slack is sent only when no signed-in device took the push in full (`src/owner-message.ts`). Same for **turn-model.md** "Slack and push after 15 s" and the **glossary's "Alert"** ("Slack, and web push").
- **Same table, "Finished, not yet seen"**: "a thread-bound Slack agent posts its answer in the thread" holds only for runs that answer a message sent from Slack; other runs of a thread-bound agent post nothing (S4). Same for the **glossary's "Thread"** ("its last answer of each run is posted back") and **turn-model.md** step 5.
- **foundations/objects.md**, `AGENT |o--o| SLACK_THREAD`: an agent can be bound to many threads (its starting thread and one per alert or approval card sent to Slack); a thread to exactly one agent.
- **foundations/agent-states.md, "Ending a run" names**: `!stop` equals "Stop it and its agents" only with `--tree`; plain `!stop` stops the one agent as a whole.
- **glossary.md, "Queue"**: Slack can also steer (`!steer`, `steer:`), so not every Slack message is queued; turn-model's "Slack thread replies queue" is true of plain replies only.
