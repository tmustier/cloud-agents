# Approvals

## Summary

Some tool calls are *gated*: the agent may ask for them, and they run only after the owner has said yes to exactly those arguments. Today that is every tool of a connector set to "Ask first" that is not a read and not on the connector's free list: in the built-in set, Superhuman's sending and similar actions; and by default every changing tool of an MCP server the owner added. While such a call waits, the page shows a *card* with the tool's name, its arguments, "Approve" and "Refuse": inside the conversation of the open agent, and above the list for every other agent. The agent's row says "Waits for your approval" with the "?" mark. The same approval is offered as a Slack message with buttons, in `cloud-agents approvals`, and under the message box of a cloud session in Pi. It waits 24 hours and is then treated as refused.

The owner decides once. The agent is told the outcome as the result of the tool call and carries on with its run. Nothing in the conversation records that a person approved or refused, or when.

Two things about it are easy to miss and are the root of most of what looks wrong below. First, an approval is a record on the Worker that outlives the run that asked for it: stopping the run does not withdraw it. Second, the page's card is fed by the 5-second list read, not by the chat's live link, so the card and the conversation it sits in can disagree.

## The simple case

"Reply to the venue" calls `superhuman__send_email`. Within about five seconds, wherever the owner is in the page:

- its row gets the "?" mark, the line "Waits for your approval" and keeps its time ("now"); "Needs you" in the filters rises by one;
- above the list, above the search field, a card appears: "*Reply to the venue* waits for your approval" (the name is a link to the agent), the tool name in bold ("superhuman__send_email"), two lines of the arguments run together ("to: ana@example.com · body: Dear Ana, Thank you for the note…"), "Approve", "Refuse" and, at the right, "Show all of it".

The owner presses "Show all of it" (or the two lines themselves). The card grows: each argument under its own small grey name ("to", "body"), text as written with its line breaks, in a part that scrolls after half the screen's height; and under the buttons "Refused if you don't answer by Sun 27 Dec, 20:38".

The owner presses "Approve". Both buttons grey out for the length of the request, then the card disappears. The row becomes a working row at the next list read; the agent's conversation shows the tool step with a duration that includes the wait ("superhuman__send_email ana@example.com 55.6 s") and then the agent's next words.

If the owner opens the agent instead, the card leaves the list and shows at the end of the conversation, already opened in full, headed "Waiting for your approval" without the name.

Pictures: [above the list, collapsed](../pictures/approvals/wide-card-above-list-collapsed.png), [above the list, opened](../pictures/approvals/wide-card-above-list-opened.png), [in the chat, wide](../pictures/approvals/wide-card-in-the-chat.png), [in the chat, narrow](../pictures/approvals/narrow-card-in-the-chat.png).

Source: `web/approvals.tsx`, `web/agent-list.tsx` (`lineOf`, `elsewhere`), `web/chat.tsx` (`asked`), `src/approvals.ts`, `src/connector-policy.ts` (`gate`). Seen in the offline Worker at 1440×900 and 390×844.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> asked : the agent calls a gated tool (the call is parked, the owner is notified once)
    asked --> shown : the page's next list read sees pendingApprovals > 0 and reads /approvals (up to 5 s)
    shown --> opened : "Show all of it" / press on the two lines (no way back to collapsed)
    shown --> deciding : Approve or Refuse
    opened --> deciding : Approve or Refuse
    deciding --> shown : the request fails (notice inside the card, buttons back)
    deciding --> gone_here : the Worker recorded the decision (card hidden in this page at once)
    shown --> gone_here : decided on another device, in Slack, the CLI or Pi (card goes at the next list read)
    opened --> gone_here : the same
    asked --> expired : 24 h pass
    shown --> expired : 24 h pass
    gone_here --> delivered : the parked call is woken with the decision
    delivered --> [*] : approved, the tool runs / refused, the agent gets "Your owner refused this…"
    expired --> [*] : the agent gets "Your owner did not approve this within a day…"
    asked --> orphaned : the run is stopped, or the agent is stopped (the record stays, the card stays)
    shown --> orphaned : the same
    orphaned --> gone_here : Approve or Refuse (nothing runs either way)
    orphaned --> expired : 24 h pass
```

### Starting

The agent starts it, not the owner. It finds gated tools through `tool_search`, whose result marks them "[superhuman, needs owner approval]". Its instructions say: "sending an email and other actions that reach people wait for your owner's approval. The call pauses until they answer, and you get their decision as the tool result. Ask only for what the task needs, and show them the exact text you want to send."

At the moment of the call these are fixed and never change: the tool, the arguments exactly as given, the agent, the deadline (24 hours from now), and a *key* (a digest of the tool name and the arguments). The owner is notified once: a web push "*agent name*" / "Waits for your approval of *tool*" to devices with the bell on, and, only if no signed-in device took that push, a Slack direct message with the arguments and "Approve" / "Refuse" buttons. If that notification fails it is not tried again.

What the owner is shown is the raw call: the tool's internal name ("superhuman__send_email"; in the built-in connector's real tool names) and the argument names of the tool's schema. The card has no sentence saying what will happen ("send an email to…"), no account of why the agent wants it, and no link to the place in the conversation where the agent explained itself; for that the owner opens the agent.

> Technical note: a tool is gated when its connector's access is `write` ("Ask first" in Settings), it is not recognised as a read (by the server's `readOnlyHint` or a read-like verb at the start of its name), it is not in the connector's `free` list and not in its `blocked` list. `open` connectors ("No asking": Linear, Notion, Granola) never ask; `read` connectors (Monaco) offer no changing tools at all. Nothing in the sandbox (`bash`, `git push`, `gh`) is ever gated.

### Ending at once

There is no local path for the owner: a card has only "Approve", "Refuse" and "Show all of it". "Show all of it" changes nothing but this card in this page, cannot be undone (there is no "Show less"), and is forgotten on reload and when the card moves between the list and the chat. For a short call the collapsed lines already show everything and "Show all of it" only reveals the deadline.

For the agent there is a short path: if the same call (same agent, same tool task, same key) was already decided and the decision had not reached it (the Worker restarted in between), asking again returns that decision at once.

### Becoming a run

There is no new run. The press sends the decision with the key, the agent's id and the id of the tool task, so that it names one call. From the moment the Worker records it, it cannot be changed: a second, different decision is refused with "Approval *key* was already approved" (or "refused"). There is no confirmation step and no undo, for "Approve" as for "Refuse". The card is hidden in this page as soon as the Worker answers, before the list is read again.

The page's "Refuse" carries no reason and offers no field for one. The CLI can give one (`cloud-agents refuse <key> not today`); Slack always gives "Refused from Slack".

### While the agent works

While the call is parked the agent's run is in progress and stays so for up to a day. For the owner that state is a mixture ([agent-states](../foundations/agent-states.md#run-state)):

| Where | What an agent waiting for an approval looks like |
| --- | --- |
| Row | "?" mark, "Waits for your approval", and the time since it last did something, as for an agent at rest |
| Filters | Counted in "Needs you", not in "Working" |
| A family's line | "1 for you"; not "working" |
| Chat, live link up | The gated tool's step with a grey dot, the card, the Stop button in the message box, no next steps, the turn unfolded. No "Working…" line, because the newest row is a step |
| Chat, shown *from before* or before the link answers | Treated as at rest: Send button, turn folded |
| ⋯ menu | "Stop it and its agents" (as for a working agent); no "Compact the conversation"; no "Archive" |
| Archive | Refused: "still running: *name*" |
| Slack `!ls`, CLI `ls`, `agents_list` | `waiting_approval` |
| Auto-archive, quiet | Never; it counts as busy |
| Watchdog | Does not look at parked calls |

The owner can write to the agent meanwhile. The message shows under the card as "Sending to the running agent" and stays there: the agent cannot read anything until the approval is decided. So "change the second paragraph first" cannot reach the agent before the email is sent or refused. Seen: "Also copy me in" sent while the card showed; after "Approve" the email went out as first written and the agent then read the message ([picture](../pictures/approvals/wide-message-sent-while-approval-waits-is-not-read.png)). The only way to change what is sent is "Refuse" and then a message.

### When it ends

| Outcome | What the agent is told (the tool call's result) | What the owner sees |
| --- | --- | --- |
| Approved | The tool's real result ("Sent email 1 to ana@example.com") | The card goes; the step gets a duration; the run goes on |
| Refused in the page or Pi | "Your owner refused this, so it was not run." | The card goes; the step shows as an error; the agent usually answers that it was refused |
| Refused with a reason (CLI, Slack) | "Your owner refused this, so it was not run. Their reason: *reason*" (Slack's is always "Refused from Slack") | The same |
| 24 hours pass | "Your owner did not approve this within a day, so it was not run." | The card goes at a list read after the deadline; nothing else marks it; no notification |

After any of them the run continues and ends like any other run: judged, unread, perhaps a question. The conversation keeps the tool step and its result. It does not keep who decided, from where, or when; an approved call looks like any tool call that took a long time.

Source: `src/approvals.ts` (`approvalExtension`, `WAIT_MS`, `approvalToDecide`), `src/control.ts` (`requestApproval`, `decide`, `#notify`, `#syncAgentApprovalCount`, `reportAgentState`), `src/index.ts` (the `/approvals` routes), `src/agent.ts` (`buildPreamble`, `decide`), `src/owner-message.ts` (`tellOwner`), `specs/ApprovalDelivery.tla`, `test/approvals.test.ts`, `test/offline.e2e.test.ts` ("asks before it sends an email, also when the Worker restarts meanwhile").

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | The same card on both. Narrow: with no agent open, every card sits at the top of the home screen above the filters; three cards fill 390×844 and the first row starts at the bottom edge ([picture](../pictures/approvals/narrow-three-cards-fill-the-home-screen.png)). Inside a chat, other agents' cards are not on screen at all; only the back button's count rises. Wide: other agents' cards sit at the top of the list column, above the search field, and scroll with the list; three cards push search, filters and every row off a 900 px-high window ([picture](../pictures/approvals/wide-three-cards-push-the-list-off-screen.png)). With touch the card's buttons are 44 px high. | Opening an agent moves its card from the list into the chat and opens it in full; leaving moves it back, collapsed. Crossing 860 px does not change a card. |
| The agent's state | A card exists only for an agent whose row reports at least one approval. Normally that agent is busy (`waiting_approval`). | If the run or the agent is stopped the card stays ([edge cases](#edge-cases)). An agent that is archived cannot normally have one, but see edge cases. |
| Whose agent | Own only. A member never gets a card, a count or "Waits for your approval" for a shared agent, also one they prompted themselves; `GET /approvals` answers a member with an empty list. | No effect. |
| Kind of agent | A child's approval shows the same card with the child's name; the family's mark becomes "?" and the head's fold line says "1 for you". The head row's own line does not say "Waits for your approval" unless the head itself asks. On a runner or in a sandbox, in a project or none: no difference. | No effect. |
| Keys held | None. The buttons are ordinary buttons (Tab, Enter, Space). There is no shortcut to approve or refuse and no palette command. | No effect. |

## Cancel and interrupt

"Before it becomes a run" here means: the card shows, or the decision request is in flight. "While the agent works" means: after the decision, while the run goes on.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | The Stop button ends the run; the step shows "stopped". **The approval is not withdrawn:** the card stays with live buttons, the row stays "?" / "Waits for your approval" with run state `waiting_approval` although nothing runs, "Archive" stays hidden and archiving is refused with "still running: *name*", for up to 24 hours. Pressing "Approve" then makes the card go and runs nothing; pressing "Refuse" does the same. "Stop it and its agents" / `cloud-agents stop`: the same, with run state `stopped`; the row still shows "?" and "Waits for your approval". Seen, all of it. | An ordinary stop of an ordinary run. |
| Sending another message meanwhile | Accepted, shown as "Sending to the running agent", not read until the approval is decided or expires. A message from Slack or the CLI queues the same way. | Ordinary steer. |
| Going elsewhere in the page | The card follows: in the chat while that agent is open, above the list otherwise. Its opened state and any failure notice are lost in the move. A decision in flight completes; the list stays mounted, the chat's card does not, but the request is not cancelled. | No effect. |
| The agent finishes, asks or fails meanwhile | It cannot finish while parked. If the agent has a second approval pending, deciding one leaves the other card. | Ordinary. |
| An approval or another agent's question arrives | A new card is put above the existing ones (newest first), pushing the others, the search field, the filters and every row down by its height, at a list read, under whatever the pointer is over. Nothing is announced in the page; focus and what is typed in a message box are untouched ([picture](../pictures/approvals/wide-card-arrives-while-typing-to-another-agent.png)). | The same. |
| The agent is woken by something else | A schedule, a watch or a child's report queues behind the parked run; the approval is unaffected and the news is not read until it is decided. | Ordinary. |
| Reload | The card shows again after the first list read and the approvals read; collapsed above the list, opened in the chat. A decision whose request had left may or may not have been recorded; if it was, the card does not come back. | No effect. |
| The page is hidden or closed and shown again | Nothing is read while hidden. On return the list is read at once and cards follow. An approval decided elsewhere meanwhile still shows until that read returns. | No effect. |
| The network is lost | The press fails; the card shows "Can't reach the server." inside it, above the buttons, and the buttons work again ([picture](../pictures/approvals/wide-approve-while-offline.png)). Nothing is queued. If only the approvals read fails, a notice shows above the cards and the old cards stay. | No effect. |
| The sign-in runs out | The press fails with the sign-in notice; the page reloads itself to sign in. The decision is not kept. | No effect. |
| Second device or tab, or another member | Decided elsewhere: this page's card stays until its next list read (up to 5 s while visible, indefinitely while hidden). Pressing it in that gap shows, inside the card, "No pending approval db1171cfefd9ae73b1200746412af29e84d2e317250b5aa4ad2180e53dd2992a" (the whole 64-character key; [picture](../pictures/approvals/narrow-approve-after-decided-elsewhere-shows-raw-key.png)), or "Approval *key* was already approved" if the decision had not reached the agent yet. The card then goes at the next read. Another member cannot decide. | No effect. |
| The target changes underneath | Renamed or moved: the card's name follows at the next read. Stopped by its parent (`agent_stop`): as "Stop" above. Archived: normally impossible while it waits (refused); see edge cases for how it happens anyway. Sandbox replaced: no effect, the approval lives on the Worker. Worker restarted: no effect (tested). | Ordinary. |
| The window changes | No effect on the card. On a narrow page the opened card's arguments scroll inside the card after half the screen's height, inside a list or chat that also scrolls. | No effect. |

## Interactions with other systems

**Access and sharing.** Approvals are the owner's alone. A member who may prompt a shared agent can make it call a gated tool; the owner is asked, and nothing tells the owner who caused it (the card shows the agent, not the person). The member sees a run that does not move, with a Stop button, and no word about an approval.

**What is kept, and where.** The Worker keeps every approval with its arguments, deadline, decision, the decision's time and reason, and when the agent was told; the newest 100 can be read with `cloud-agents approvals --all`. The page keeps, in memory only, which cards it decided (to hide them at once) and which are opened. Nothing about approvals is in the tab's or the device's storage.

**Parents and children.** A child's approval is the owner's to give, not the parent's: `agents_list` tells a parent "`approval` (a tool call of its waits for a person's yes). Approvals are people's alone: tell the person". A parent waiting on that child with `wait=true` waits with it, up to its own 24 hours. The child's card names the child, which may be a name the owner has never seen.

**Archived agents.** An agent with an approval pending cannot be archived from the page (the button is hidden) and the Worker refuses while its run state is `waiting_approval`. An agent that was *stopped as a whole* has run state `stopped`, which the Worker does not count as busy, so the CLI or another agent can archive it with the approval still pending: its card then stays above the list and the folded "Archived" heading carries a "?" ([picture](../pictures/approvals/wide-card-for-an-archived-stopped-agent.png)). Seen.

**Offline and reconnection.** Cards come from the list read, so a page that cannot reach the Worker keeps its old cards and gets no new ones. The chat's live link plays no part: the tool step appears parked the instant it happens, and the card with the buttons up to five seconds later (3.4 s measured).

**Other devices and members.** One decision counts, the first. Every other surface keeps offering the approval until it next reads: the page for up to 5 s, Pi for its own refresh, Slack for ever (its message keeps its buttons until someone presses one).

**Notifications and unread.** Asking sends one push ("Waits for your approval of *tool*", tagged with the agent so a later notification about the same agent replaces it; pressing it opens the agent's chat) or, failing that, one Slack message. There is no reminder before the deadline and no notice at expiry. An agent that waits for an approval is never unread; "needs you: approval" takes precedence over everything else about it, and continues to do so for a stopped or archived agent.

**Slack, the command line and Pi.** Slack: a direct message "*Cloud agent "name" wants to run `tool`*" with the arguments as indented JSON (cut without a mark where the whole would pass 3,000 characters), "Agent `id` · Key `8 characters`", and "Approve" and "Refuse" buttons. Pressing one replaces the message with the same text and "*Approved* by @person" or "*Refused* by @person". A press that cannot be applied replaces the whole message with "Could not apply decision: *reason*", which removes the arguments and the buttons. `!approvals` posts the newest ten pending approvals again as "Pending approval for *tool*" with fresh buttons, and "No pending approvals." when there are none. The approval message's thread is bound to the agent, so a reply there is a message to it (queued until the approval is decided). CLI: `approvals [--all]` prints the first 8 characters of the key, the tool, "agent *id*" (not the name), "waiting until *ISO time*" or "approved" / "refused", and the arguments; "Nothing waiting." when empty; `approve <key>` and `refuse <key> [reason...]` take a prefix of the key and print "*tool*: approved (delivered)". Pi: under the message box of the cloud session, a section "Waiting for your approval" with the tool in bold, the arguments (a lone argument as it is, several as "name: value" lines), "Approve" and "Refuse"; no deadline, no collapsed form, and nothing for an agent that is not the open session.

**Phone and desktop.** The same card. The differences are where it is (see Variants) and that on a phone other agents' cards cannot be reached from inside a chat.

**Keyboard and assistive technology.** Each card is a region named "Approve *tool*?". The collapsed lines are a button with `aria-expanded="false"`; once opened the button is gone, so the expanded state is never announced. Two cards for the same tool have the same region name. Nothing announces a card arriving.

Source: `src/sharing.ts` (`forMember`), `src/control.ts` (`archiveAgentTree`, `#notify`, `#push`), `src/outcome.ts` (`attentionOf`), `src/slack.ts` (`buildApprovalBlocks`, `buildApprovalResolvedBlocks`, `approvalText`, `slackRespondToInteraction`), `src/index.ts` (`handleSlackInteractions`, `!approvals`), `cli/cloud-agents.ts`, `clients/pi-roam/approvals.tsx`, `clients/pi-roam/watch-chips.tsx`, `clients/pi-roam/worker.ts`, `clients/pi-roam/agent-tree.ts` (`canArchive`).

## Edge cases

- **Two identical calls share a key.** The key is a digest of tool and arguments only, so two agents sending the same email, or one agent asking twice, have the same key. The page and Pi name the call (agent and task) and decide the right one. The CLI cannot: `approve db1171cf` answers "500 db1171cf matches 2 approvals", and the whole 64-character key answers "The same call was asked for more than once. Decide on the page, or send !approvals in Slack for new buttons". `approvals` prints the two with the same 8 characters. An old Slack message (from before messages named the call) is refused the same way. Seen in the offline Worker.
- **The same agent asks again after a stop.** The stopped run's approval is still pending, so the chat shows two identical cards, one that does nothing and one that the agent is parked on, newest first, with nothing to tell them apart ([picture](../pictures/approvals/narrow-two-identical-cards-one-from-a-stopped-run.png)). Seen: pressing "Approve" on the older one removed it and sent nothing; the agent stayed parked.
- **A name the owner cannot read.** An agent that asks during its first run still has its automatic name, the first 60 characters of its task, because the judge's title comes only when a run ends. The card's first line is then that raw text.
- **Arguments that are not text.** A list of strings is shown joined by commas when collapsed and as JSON when opened; a nested object is shown as indented JSON when opened. A long value is clamped to two lines when collapsed; nothing marks how much is hidden.
- **More than 100 pending approvals** are not all returned; the newest 100 are. Slack's `!approvals` shows ten and does not say there are more.
- **Expiry with nobody to tell.** If the run was stopped, nothing wakes at the deadline. The card goes (the Worker stops listing the approval), and from the code the row's "Waits for your approval" stays until the agent next reports its state, which for a stopped agent is its next message. Read only.
- **Approval refused, then the agent tries again with one word changed.** That is a new key and a new card; nothing links it to the refusal.
- **The deadline's clock.** "Sun 27 Dec, 20:38" is British style, 24-hour, in the device's time zone; message times in the same chat are "8:38 PM".

## Open questions and verification

Seen in the offline Worker (`npm run dev:offline`, stand-in Superhuman and model) at 1440×900 and 390×844: the card above the list collapsed and opened; the card in the chat; the row, filter count and back-button count; "Approve" and what the agent was told; refusing with a reason through the API and what the agent was told; a message sent while the card showed not being read until after the email went; three cards filling the list; a card decided elsewhere and then pressed; "Approve" while offline; Stop with a card showing and everything that follows from it; the same call asked again after a stop; `cloud-agents stop` and then `archive` with a card showing; a card arriving while typing to another agent; the delay between the parked step and the card; the CLI's `approvals`, `approve`, `refuse` and its failure on two identical calls.

Seen in the preview (`scripts/preview-page.mjs`): a card whose arguments include a list ("to: venue@example.com · subject: Saturday · body: Hello…").

Read only, not seen: Slack (no bot in the offline Worker; the buttons' route is exercised by `test/offline.e2e.test.ts`), the web push, Pi, the 24-hour expiry and what the row shows after it, a shared agent's approval as the member sees it, the sign-in running out mid-press, more than 100 approvals.

Looks wrong (each is in [raw/approvals.md](../raw/approvals.md)):

- Stopping a run or an agent leaves its approval pending: a card that approves nothing, a row that says "Waits for your approval", and an agent that cannot be archived for a day.
- "Approve" on such a card is accepted and nothing runs; the owner is not told.
- A message written while an approval waits cannot be read before the decision, and nothing says so.
- The page cannot give a reason for refusing; the CLI can; Slack gives a fixed one.
- Cards above the list have no limit and push the list off the screen.
- On a phone, an approval for another agent is invisible from inside a chat.
- The card is up to 5 s behind the conversation it sits in.
- The raw tool name and argument names are the whole description of what will happen.
- The collapsed card does not show the deadline; the opened card cannot be closed.
- Errors quote a 64-character key.
- The CLI cannot decide either of two identical calls.
- Slack's text is cut at 3,000 characters without a mark while "Approve" approves all of it; a failed press erases the Slack message's content; a Slack message decided elsewhere keeps its buttons.
- If a signed-in device takes the push, Slack gets no message and so no buttons.
- No reminder and no expiry notice; one failed notification is never retried.
- Nothing in the conversation records the decision.
- "Waiting for your approval" (chat card, Pi) and "waits for your approval" (list card, row); the brief's and the glossary's "Reject" and `deny` do not exist: Slack's button is "Refuse", the CLI's word is `refuse`.

`main` moved during this work: commit `1beb197` ("Show an agent that waits to go on as waiting: a ring in the list, and a line in its chat where "Working…" is") changes `web/chat.tsx` and the list; `web/approvals.tsx`, `src/approvals.ts` and `src/slack.ts` are unchanged there. This document describes `503c472` only.

Verified against tmustier/cloud-agents commit `503c472`
