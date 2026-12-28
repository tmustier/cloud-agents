# Raw: what the agent is told (`instructions` cluster)

Hand-back for [interfaces/agent-instructions.md](../interfaces/agent-instructions.md). "Seen (offline, 390×844)" means the offline Worker (`npm run dev:offline`) driven through its API and `agent-browser` on 2026-12-26. "Seen (real transcripts)" means read from the owner's real agents with `sessions_sql` / `agent_transcript` the same day (251 agents, 9 to 26 December 2026). "Seen (own prompt)" means in this drafting agent's own system prompt, tool list and tool results. The agent's instructions have no screen size; where a size is given it is the page showing the consequence.

## Triage candidates

### INS-1 A child agent is told it writes for its owner; its answer goes to its parent, and after its first run to nobody
- **Where:** any agent started by `agent_start`; the parent's conversation; the family fold in the list.
- **What happens / expected:** a child gets the same preamble as a root agent ("You are a cloud agent working for ${owner}", "Your last message … every link your owner needs", "they see what you write here only when they open this conversation"). The only sign it works for another agent is `[source=agent author=<parent id> requester=<parent id>]` above its task. Its first run's last answer is delivered to the parent and is not *owed*. Every later run (woken by a watch, a schedule, a file from another agent, or its own child's report) ends in a full last answer that is delivered to no one. Expected: a child is told who reads its answers and what happens to later ones; or later answers reach the parent.
- **Reproduce:** start an agent whose child calls `github_watch` and ends its turn; the parent receives "PR opened, I'll be woken when checks finish" as the child's result; the child's answer after the wake appears only in the child's own chat. Real transcripts: 27 turns of children started by `child_result` and 6 by GitHub, each with a complete answer ("The change is now on main: from the next run, each viewer publish writes only the rows that changed.") and no recipient.
- **Why:** `src/agent.ts` `buildPreamble` takes no parent; `start` sets only the envelope's `source`/`author`; `deliver` records a reply address only for an envelope with `replyTo` (`#recordPendingReply`), which `hear`, `#hear`, schedule wakes and `child_result` deliveries do not carry.
- **Severity:** high (affects every multi-agent task; work is reported to nobody). **Product call.**
- **Status:** seen (own prompt; real transcripts).

### INS-2 Ending the turn to wait makes an "answer" that is not one: half of last answers say "I'll confirm when…"
- **Where:** the list row, "Unread", the judge's line, the chat's fold.
- **What happens / expected:** the agent is told "call github_watch and end your turn" and "use the schedule tool and end your turn". Ending the turn is the only thing the product treats as an answer: it folds, is judged, makes the row unread. 12 of 23 sampled last answers end while the agent waits to be woken ("I'll be woken when the build finishes and will confirm it's live."). The judge prompt labels these `needsAnswer: false` with lines like "Release of PR 26 waits on end-to-end run" (9 of 12 in the reconstruction) or true (3 of 12). The owner gets a blue dot for something that needs no look and will be superseded. Expected: a state for "paused, will continue by itself" distinct from "answered".
- **Reproduce:** ask any agent in a repository for a change; it pushes, watches and ends its turn; the row turns unread; minutes later it turns unread again.
- **Why:** `src/agent.ts` `#settleRun` treats every run that ended without failure as "answered"; `src/outcome.ts` `JUDGE` has only "asks" or "reports"; the eye and calendar signs are independent of the outcome.
- **Severity:** high (affects everything; it is the main source of unread noise). **Product call.**
- **Status:** seen (real transcripts); judge behaviour reconstructed.

### INS-3 A wake with nothing to report still produces a full answer, an unread row and a new line
- **Where:** list, chat, "Unread".
- **What happens / expected:** every wake is a run and every run needs a last answer that "stand[s] on its own: the whole result". Of 86 last answers by root agents woken by a watch, 29 say nothing changed, at a mean of 908 characters. One agent was woken 6 times in an evening and wrote 6 answers of 850 to 1,950 characters. Expected: a wake that changes nothing leaves the previous answer and state in place.
- **Reproduce:** watch a pull request with several checks and a merge; count the answers.
- **Why:** preamble "Your last message of a turn" applies to every turn; `deliver` → `#runAsked` deletes the previous outcome on any accepted message; `github-watch.ts` sends a failing check, then all checks, then merged, as separate messages.
- **Severity:** medium. **Product call.**
- **Status:** seen (real transcripts).

### INS-4 The agent is not told that a small model turns its last answer into the list's line, the "?" and the buttons
- **Where:** list row, filters, reply buttons, the tell.
- **What happens / expected:** nothing in the preamble or any tool description mentions the judge, the 12-word line, "needs an answer", or replies. The agent cannot write for it: asks sit mid-answer (5 of 15 sampled asks), are phrased as "say if you'd rather…", or come two to an answer. Only 3 of 11 reconstructed questions produced exactly `["Yes","No"]`, the only replies that send in one press and the only ones the list shows. Expected: the writer of the text knows what is made of it.
- **Reproduce:** read `buildPreamble`; search it for "status", "list", "Yes".
- **Why:** `src/agent.ts` `buildPreamble`; `src/outcome.ts` `JUDGE`; `web/next-steps.tsx` `AT_ONCE`.
- **Severity:** medium. **Product call.**
- **Status:** seen (own prompt); effect reconstructed.

### INS-5 Surfaces keep different ends of the answer, and none of the limits is told
- **Where:** Slack tell, push, list line, Slack thread.
- **What happens / expected:** the judge reads the last 6,000 characters; the Slack tell is the last 2,500 with "… " in front; a push is the judge's line or the last paragraph cut at 900; with no judge the list line is the first line; a Slack thread gets everything in 3,800-character pieces. Real agents lead with the state ("All three changes are on `main`…") and put caveats last, so the tell of a long answer shows checks and caveats without the headline. 37 of 233 real last answers exceed 2,500 characters. Expected: one rule, told to the agent.
- **Reproduce:** have an agent write a 4,000-character answer with its question in the first paragraph; read the Slack message.
- **Why:** `src/outcome.ts` `MAX_JUDGED`, `MAX_TOLD`, `outcomeAlert`, `unsureVerdict`; `src/web-push.ts` `pushedWords`; `src/slack.ts` `SLACK_MAX_CHUNK_CHARS`.
- **Severity:** medium. **Fix** (tell the agent) and **product call** (which end).
- **Status:** read only for the cut; lengths seen (real transcripts).

### INS-6 A member's question on a shared agent is answered to the member, and labelled, flagged and told to the owner
- **Where:** a shared agent that another member prompts.
- **What happens / expected:** the agent reads `[source=user author=alex requester=alex]` and answers her ("you'll need to book yourself (I can't enter card details)… Send me the time once you've booked"). The run is owed to the owner: his row turns unread, the judge prompt returns `needsAnswer: true` with replies in the owner's voice ("Booked North Salon, Wed 30 Dec"), and he would be told on his phone. She gets no signal (B-24). The agent is told nothing about who an `author` is.
- **Reproduce:** share an agent to prompt; write to it as the member with a request that ends in a question.
- **Why:** `src/index.ts` `messages` route sets `source: "user"` with the member as requester; `deliver` → `#runAsked(text, source !== "agent")`; `tellAt` knows only owner and child.
- **Severity:** medium. **Product call.**
- **Status:** seen (real transcripts) for the answer; the label reconstructed; the alert read only.

### INS-7 Every reply to `agent_send` wakes the sender, which must answer, which can loop
- **Where:** conversations of agents that message each other; their rows.
- **What happens / expected:** `agent_send` without `wait` "delivers its reply back as a message when it settles". The reply arrives as a `child_result` message that starts a run; the sender must end it with a last answer. Real transcripts: four addenda sent, four acknowledgements received, four further answers ("The lead has acknowledged my third addendum; nothing more is needed from me."). Late copies of files do the same ("This is a late copy of the … screenshot, which I already forwarded to you"). Expected: a way to send without asking for a reply, or a reply that does not start a run.
- **Reproduce:** have agent A `agent_send` to B three times without `wait`.
- **Why:** `src/agent.ts` `agent_send` always passes `replyTo: { agentId: self }`; `#reconcile` delivers each settled reply with `deliver({ source: "child_result" })`.
- **Severity:** medium (cost and noise; each such run is also *owed*, see INS-8). **Product call.**
- **Status:** seen (real transcripts).

### INS-8 A run started by a child's report is owed, so a parent's "nothing new" answer makes it unread and can flag "?"
- **Where:** list row of any agent with children.
- **What happens / expected:** a `child_result` wake counts as owed (only `source === "agent"` does not). A parent woken by a report becomes unread, is judged, and if the verdict asks (or is unsure) shows "?" and is told. For a root parent that is reasonable for the final report and noise for the others; for a child with its own children it makes a non-root agent unread and "for you" inside the family fold. The foundations say such a run is not owed (see Corrections).
- **Reproduce (seen):** offline Worker; start an agent with the task `Start a helper.` and a line `/agent_start {"task":"Should I use tabs or spaces? Which do you want?","name":"helper"}`. After the child's report the parent's row has `unread: true`, `needsYou: "question"`; the child's has neither.
- **Why:** `src/agent.ts` `deliver`: `this.#runAsked(envelope.text, envelope.source !== "agent")`.
- **Severity:** medium. **Product call.**
- **Status:** seen (offline, 390×844; API and list).

### INS-9 An agent can archive itself on an "unsure" verdict, hiding an answer nobody saw
- **Where:** an agent that calls `agent_archive` with no ids.
- **What happens / expected:** the description says it is archived "once this turn has ended, unless it fails, asks your owner something or gets another message", and "an archived agent's last message counts as read". When no model can judge the run, the verdict is "unsure" (which elsewhere means "the owner had better look"), and the agent is archived anyway, with its answer marked seen. Expected: unsure blocks self-archive, as it sets "needs you".
- **Reproduce (seen):** offline Worker (no judge can answer); start an agent with the task `Fix the header.` and a line `/agent_archive {}`. It is listed as `[idle archived]` as soon as the run ends.
- **Why:** `src/agent.ts` `#archiveIfAsked`: `asksOwner = outcome?.needsAnswer === true && outcome.unsure !== true`.
- **Severity:** medium. **Fix.**
- **Status:** seen (offline; CLI `ls --all`).

### INS-10 A failed `alert_owner` shows only as a red "failed" on a step inside the folded turn
- **Where:** chat.
- **What happens / expected:** when Slack is not set up and no device took the push, the tool answers "Slack is not set up, so this did not reach your owner. Say so in your answer." The page shows the turn as "Worked for 2 seconds ›"; the failure is visible only after opening the fold. Whether the owner learns of it depends on the agent repeating it. The same holds for a successful alert: nothing outside the fold says the agent alerted the phone. Expected: an alert, sent or failed, is something the turn *made* and stays in view.
- **Reproduce (seen):** offline Worker; task with a line `/alert_owner {"message":"Release is done, all green."}`.
- **Why:** `clients/pi-roam/chat-model.ts` `madeBy` keeps only `send_file`, pictures and `agent_start`; `web/chat-rows.tsx` `workedFor`.
- **Severity:** medium. **Fix.**
- **Status:** seen (offline, 390×844). Picture: `pictures/instructions/offline-390-opened-turn-failed-alert-and-file-without-its-note.png`.

### INS-11 `alert_owner` during a run cancels that run's end-of-run tell, whatever the last answer asks
- **Where:** Slack and push.
- **What happens / expected:** an agent that alerts mid-run about one thing and ends with a question about another is treated as "told elsewhere"; the question reaches only the page. The agent is not told this. Expected: the tell is skipped only if the alert carried the same question, or the agent is told.
- **Reproduce:** read only.
- **Why:** `src/agent.ts` `alert_owner` → `#noteTold(live.run.inputs)`; `#tellOwner` → `#toldElsewhere`.
- **Severity:** medium. **Product call.**
- **Status:** read only.

### INS-12 A file's `note` is shown nowhere unless it is a before-and-after pair
- **Where:** the file card under a turn.
- **What happens / expected:** `send_file`'s `note` is "Optional short description of the file". The page reads name, size, type and id from the tool's result sentence; the note is not in that sentence and is not shown. A card reads "report.md 1 KB" (for an 18-byte file). Expected: the description the agent wrote for the owner is shown, or the agent is not asked for it.
- **Reproduce (seen):** offline Worker; `/send_file {"content":"# Report\nAll good.","name":"report.md","note":"The report"}`.
- **Why:** `src/protocol.ts` `formatSentFile` omits the note; `clients/pi-roam/chat-model.ts` `namedFile`.
- **Severity:** low. **Fix.**
- **Status:** seen (offline, 390×844).

### INS-13 A runner agent is told about "your sandbox"
- **Where:** agents on `runner:<id>`.
- **What happens / expected:** only the machine paragraph is swapped. The rest still says "Don't poll or use gh event listen, which keep your sandbox running", `send_file` "from your sandbox", "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox)", and the schedule tool offers `script` and then refuses it ("Scripts run in a cloud sandbox, which you don't have. Leave script out."). The runner paragraph tells it to use `rex`, a tool of the owner's own.
- **Reproduce:** read `buildPreamble` with `target.kind === "runner"`.
- **Why:** `src/agent.ts` `buildPreamble`, `#agentTools`; `src/protocol.ts` `FILE_LIST`.
- **Severity:** low. **Fix.**
- **Status:** read only.

### INS-14 The judge's stated limits are not the ones enforced
- **Where:** the list line and reply buttons.
- **What happens / expected:** the prompt asks for a status of "at most 12 words" and replies of "at most 6 words"; the code cuts the status at 120 characters and drops (not cuts) a reply over 60 characters. A good 7-word reply under 60 characters is kept; a 5-word reply of 61 characters disappears without trace. Documents and the glossary describe "≤ 12 words" as if enforced.
- **Reproduce:** read only.
- **Why:** `src/outcome.ts` `JUDGE`, `MAX_LINE`, `MAX_REPLY`, `parseVerdict`.
- **Severity:** low. **Fix.**
- **Status:** read only.

### INS-15 The watchdog's prompt asks for an explanation nobody reads, and its note uses words the agent was never given
- **Where:** a long run; the event row "Watchdog" in the chat.
- **What happens / expected:** the system prompt says "Explain what happened and what it is doing right now in plain language"; the question then demands exactly `OK`, `STUCK: …` or `HUNG: …`. The note to the agent begins "wut interrupted you" (the name of the owner's Pi extension) and speaks of "the user" where the preamble says "your owner". The owner sees the same text in the chat.
- **Reproduce:** real transcript: "wut interrupted you: you had been blocked for 10 min on: bash: …".
- **Why:** `src/watchdog.ts` `SYSTEM_PROMPT`, `QUESTION`, `nudge`, `stoppedNote` (ported from `/wut`).
- **Severity:** low. **Fix.**
- **Status:** seen (real transcripts) for the note; prompts read only.

### INS-16 Nothing tells the agent to report lost work, and the owner is told only if restoring fails outright
- **Where:** after a sandbox is replaced.
- **What happens / expected:** the agent reads, attached to its next `read`/`write`/`edit`/`bash` result, "Your sandbox stopped unexpectedly and was replaced. /workspace is back as it was at …; later changes are gone. … Check what is missing before you go on." It is not asked to tell its owner. The note is delivered only with the four coding tools: an agent whose next calls are `agent_send`, `send_file` with `content` or a connector does not see it until later. In the page the note is inside a step.
- **Reproduce:** read only.
- **Why:** `src/sandbox.ts` `replacedNotice`; `src/agent.ts` `startingAfter` wraps `codingTools` only; `#takeSandboxNotice`.
- **Severity:** medium. **Product call.**
- **Status:** read only.

### INS-17 The line above messages is never explained to the agent
- **Where:** every message not written by the owner.
- **What happens / expected:** `[source=child_result author=helper requester=aef65f47-…]` is the agent's only information about who is speaking and who will read the answer. The system prompt does not mention it. For a child's task the `author` is the parent's bare id; for `agent_send` it is the sender's name. A Slack message from the owner carries no line, so the agent cannot know its answer goes to Slack as plain text.
- **Reproduce:** read `formatDeliveredMessage` and `buildPreamble`.
- **Why:** `src/protocol.ts` `formatDeliveredMessage`; `src/agent.ts` `start` (`author: record.requester`), `agent_send` (`author: selfRecord?.name`); `src/index.ts` Slack handler.
- **Severity:** medium. **Fix.**
- **Status:** seen (own prompt; real transcripts).

### INS-18 With no judge, the list line is the answer's first line with underscores and backticks stripped, routing line included
- **Where:** list row when the verdict is unsure.
- **What happens / expected:** the fallback line removes `*`, `_`, `` ` ``, `#`, `>` anywhere in the line, so `child_result` reads "childresult" and `snake_case` names lose their underscores. Seen: `You said: [source=childresult author=helper requester=aef65f47-…]`. Every row also gets "?" (unsure means needs you).
- **Reproduce (seen):** offline Worker, any agent.
- **Why:** `src/outcome.ts` `unsureVerdict`.
- **Severity:** low. **Fix.**
- **Status:** seen (offline, 390×844). Picture: `pictures/instructions/offline-390-list-unsure-lines.png`.

### INS-19 Nobody can find out who stopped an agent
- **Where:** an agent stopped by another agent or from Slack.
- **What happens / expected:** `agent_stop` passes "stopped by ${id}" and Slack passes "stopped from Slack"; the receiving method ignores the argument. The stopped agent is told nothing, and neither the page nor `agents_list` records the cause.
- **Reproduce:** read only.
- **Why:** `src/agent.ts` `stop(_reason?: string)`.
- **Severity:** low. **Fix.**
- **Status:** read only.

### INS-20 "Ship" tells the agent to open a pull request where the repository's instructions say not to
- **Where:** the "Ship" next step in a chat of an agent in this repository.
- **What happens / expected:** "Ship" sends, as the owner, "Ship this. If the repository has a file .agents/ship.md, do what it says. Otherwise open a pull request and watch its checks." This repository's `AGENTS.md`, which the agent also holds, says "Push finished work to `main` directly; no pull request is needed unless Thomas asks for one." The agent has to decide which of the owner's two voices wins; "what the owner asks for in a message" is told to take precedence, so the button overrides the repository's rule.
- **Reproduce:** read only.
- **Why:** `web/next-steps.tsx` `SHIP`; `src/instructions.ts` `INTRO`.
- **Severity:** low. **Product call.**
- **Status:** read only.

### INS-21 The agent's bash command is its status line
- **Where:** list row while working.
- **What happens / expected:** the line under a working agent's name is the first non-comment line of its bash command after a leading `cd … &&`. The agent is not told, so rows read `sleep 600; tail -30 /tmp/smoke.log | grep…` (as one real agent reported from the owner's screenshots). 24 real bash calls sleep five minutes or more.
- **Reproduce:** preview or offline; any bash step.
- **Why:** `src/outcome.ts` `stepOf`.
- **Severity:** low. **Product call.**
- **Status:** read only here (the row itself is described in `list/list.md`).

### INS-22 When the run's last step has no text, an interim sentence becomes "the last answer"
- **Where:** chat, list line, judge.
- **What happens / expected:** the judge is given the newest text among the last 10 entries after the last message; the page shows the last answer row of the turn. A failed real run left "Update `says` and add an offline test for the database." as the turn's last text.
- **Reproduce:** read only for the judge; the failed turn seen (real transcripts).
- **Why:** `src/agent.ts` `#lastSaid` (`answers.find(({ text }) => text !== "")`, `LAST_ENTRIES`); `chat-model.ts` `folded`.
- **Severity:** low. **Fix.**
- **Status:** read only.

## State machines

### I1 What the agent has been told (the system prompt as state)
- **Where:** `src/agent.ts` `buildPreamble`, the `sections` list near line 513, `#takeInstructions`, `#takeProject`; `src/instructions.ts`; KV keys `instructions`, `project`, `projectProblem`, `piSession`.
- **States:** live parts, rebuilt on every model request (preamble, added connectors, skills, secrets, tool descriptions); frozen parts, copied once at creation (owner's standing instructions, the repository's `AGENTS.md` and skills, target); absent parts (no repository, runner, not a Pi session).
- **Moves on:** a release (live parts change for every agent mid-conversation); the owner editing secrets or connectors (next request); nothing for the frozen parts.
- **Smells:** an old agent runs with today's preamble and last month's standing instructions. If the owner lifts a rule in their instructions, running agents keep it. Nothing shows the owner which text an agent holds.

### I2 Who gets an answer (reply address per message)
- **Where:** `src/agent.ts` `deliver` (`replyTo`), `#recordPendingReply`, table `pending_replies`, `#reconcile`; `#runAsked` (`owed`); `#tellOwner`, `toldInputs`.
- **States of a run's last answer:** shown only (page); also reported to a parent (as a tool result if the parent is parked, else as a message); also posted to a Slack thread; also judged and told to the owner; told elsewhere already.
- **Made from:** whether the starting message had `replyTo` (agent or Slack), `source` (owed unless `agent`), whether the agent has a parent (`isChild` blocks the tell, not unread), `toldInputs`, the verdict.
- **Smells:** the recipients are fixed by the message that started the run, not by who the agent thinks it is writing to. A child's later runs have no recipient. A run can be owed to the owner and reported to a parent at once (a person writes to a child while its task is still running: `owed || before.owed`). Extends M2 and M11.

### I3 The watchdog, per message
- **Where:** `src/watchdog.ts` `Watched` (`anchor`, `through`, `startedAt`, `checkedAt`, `callsSinceCheck`, `nudges`, `interrupted`, `actedAt`), `#look`, `#act`, `#follow`; KV via `kept`.
- **States:** not watching (agent at rest or only parked); watching, too early (under 15 min, or fewer than 3 tool results since the last check); may nudge; nudged once; nudged twice (no more); interrupted once (no more); cooling (10 min after any action).
- **Moves on:** a 30 s tick; a new message from a person or an agent (starts afresh; a schedule, watch or child report does not); the observer's reply; a tool call passing 10 min.
- **Smells:** "per message" is per message from a person or agent, so a run that chains many watch wakes keeps one budget of 2 nudges. An interruption is allowed before the 15 minutes if a call has run 10. The observer's verdict is acted on only if the agent is still on the same message when it returns.

### I4 A sandbox note waiting to be read
- **Where:** `src/agent.ts` KV `sandboxNotice`, `webBlocked`; `#takeSandboxNotice`; `startingAfter`.
- **States:** none; one or more sentences waiting (joined by new lines, each kept once); delivered with the next coding tool result and forgotten.
- **Smells:** delivery depends on which tool the agent calls next; a run that ends first leaves the note for the next run, possibly days later.

### I5 "Archive me when this turn ends"
- **Where:** `src/agent.ts` KV `archiveOnceDone`; `#archiveOnceDone`, `#archiveIfAsked`, `#runAsked` (clears it).
- **States:** not asked; asked (refused at once if anything below it is busy); cancelled by a new message, a failure or a stop; waiting for the judge; archived; kept because the verdict is a sure question.
- **Smells:** an unsure verdict archives (INS-9). The agent is told "You will be archived once this turn has ended." and is not told if it was not. Part of M4.

### I6 What the judge was given
- **Where:** `src/agent.ts` `#lastSaid`, `#judgeRun`; `src/outcome.ts` `judgeContext`, `Judging`.
- **States:** an answer with text exists among the last 10 entries → judged by the small model of the answer's maker; none → "Finished without an answer", not judged; no small model for that provider, a failed request or unparseable JSON → unsure; the agent busy again or another run ended by the time the reply comes → thrown away.
- **Smells:** the model is chosen from the message that gave the answer, so changing the agent's model mid-run changes who judges. Detail of M2.

## Corrections

- **foundations/turn-model.md, "What can start a run", row "A child reports back": "Owed to the owner: no, unless the run was already owed".** The code makes every run owed unless its starting message has `source === "agent"` (`deliver`: `#runAsked(envelope.text, envelope.source !== "agent")`); a child's report has `source: "child_result"`, so the run it starts is owed. Seen in the offline Worker: a parent woken by its child's report had `unread: true` and `needsYou: "question"`.
- **glossary.md, "Owed":** lists "a person, a schedule, a watch or the watchdog"; add a child's report (and a reply to `agent_send`, which arrives the same way). The watchdog never starts a run (its note is refused at rest), so it cannot cause one to be owed; it steers into a run that already is or is not.
- **foundations/agent-states.md, "Only owed runs count … It becomes owed as soon as a person writes to it":** a child's run also becomes owed when a watch, a schedule or its own child's report wakes it. Such a child can be unread and "for you" in the page; it is still never told to Slack (`isChild`). **bug-triage.md B-09** ("A child's question never reaches the owner") holds for the child's first run and for Slack, not for these later runs.
- **foundations/turn-model.md, watchdog row and timings:** "a small model … after 15 min, then every 3 min, at most 2 nudges". It is GPT-6 Luna when the owner has a ChatGPT sign-in, else the small model of the agent's maker, else the agent's own model (`#askObserver`). Besides nudging it can stop a tool call that has run 10 minutes, once per message, and that does not wait for the 15 minutes.
- **foundations/agent-states.md, "the status line (at most 12 words, 120 characters)" and glossary "Suggested replies … at most 60 characters each":** 12 words and "at most 6 words" are what the judge is asked; 120 characters (cut) and 60 characters (dropped, not cut) are what is enforced.
- **foundations/agent-states.md, "It sees only the task, the last message and the last 6,000 characters of the last answer":** also only the first 6,000 characters of the task and of the last message; and "the last answer" is the newest text among the last 10 entries, which can be an interim answer.
- **glossary.md, "Agent … started by … another agent":** nothing wrong, but note that the page's "Ship" and "Review" buttons send fixed texts as the owner; they are instructions the product writes in the owner's name.
- **list/answers-from-the-list.md, edge case "Unsure verdicts have no replies, so no buttons":** confirmed (offline Worker: `replies: []`, `needsYou: "question"` on every row).
