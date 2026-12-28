# Sending, steering, queueing and stopping

What happens from the press of Send until the message is the agent's, and what Stop does. What is in the box before the press is in [composing.md](composing.md). How a message becomes a run on the Worker is in [foundations/turn-model.md](../foundations/turn-model.md); this document is the page's side and says where the two do not line up. The buttons above the box (suggested replies, "Ship", "Review") send through the same path and are in [next-steps.md](next-steps.md).

Words in *italics* are in the [glossary](../glossary.md) or [raw/composing-glossary.md](../raw/composing-glossary.md).

## Summary

Pressing Send empties the box at once and shows the message at the end of the conversation, greyed, with "Sending…" above its text. The page then gives it to the Worker. When the Worker has it, the greyed copy is replaced by the conversation's own copy: an ordinary bubble if the agent was at rest (a run starts), or a bubble marked "Sending to the running agent" (a *steer*) or "Queued" if the agent was busy. If the Worker cannot be reached, the greyed copy disappears, the text is written back into the box in front of anything typed since, and a red notice says why; pressing Send again unchanged cannot deliver it twice.

The round button at the right of the box is two buttons. It is Send whenever the box holds something. When the box is empty and the agent is busy it is Stop. Stop ends the run, takes back messages the agent had not yet read, and writes those back into the box.

The page has **no single record of "a message on its way"**. The state is spread over the box, a list in the chat screen's memory, the tab's storage and the conversation, joined by comparing texts. Most of what looks wrong in this area comes from those four disagreeing for a moment, or for good.

## The simple case

"Rain alerts" is at rest. The owner types "Use the hourly forecast instead" and presses Enter.

1. The box empties. The Send button greys.
2. A greyed bubble appears at the end of the conversation: "Sending…" in small grey letters, the text under it. The conversation scrolls to the end. The next steps above the box vanish.
3. About 0.15 to 0.25 s later (measured in the offline Worker on one machine) the greyed bubble is replaced by a normal bubble with a time, and "● Working…" appears under it. In the list the row gets the pulsing dot and loses its time within the next list read.
4. 0.7 s after the press the greyed Send button becomes a dark Stop square (if the agent is still working and the box still empty).
5. The answer streams in. When the run ends, Stop becomes a greyed Send again, the turn folds, and the next steps return.

Seen in the offline Worker at 1440×900, sampled every 20 ms: box emptied and "Sending…" at +0 ms, "Working…" at +143 ms, Stop at +684 ms.

## The interaction, event by event

### One message, from the press to the agent

```mermaid
stateDiagram-v2
    [*] --> in_box
    in_box --> leaving : Send / Enter (box empties, "Sending…")
    leaving --> waiting_its_turn : an earlier message of this chat is still being delivered
    waiting_its_turn --> leaving : the earlier one ended (delivered or failed)
    leaving --> delivered_twice_guarded : the Worker answered (for up to 4 s the page holds its own copy, hidden while the conversation shows the same text)
    leaving --> in_box : the request failed (text back before what was typed since, notice)
    delivered_twice_guarded --> started_a_run : the agent was at rest
    delivered_twice_guarded --> steer_waiting : the agent was busy and the page knew ("Sending to the running agent")
    delivered_twice_guarded --> queued_waiting : the agent was busy and the page did not know at the press ("Queued")
    steer_waiting --> taken : the agent reads it at its next step
    queued_waiting --> taken : the run would have ended; it starts the next turn
    steer_waiting --> withdrawn : Stop
    queued_waiting --> withdrawn : Stop
    withdrawn --> in_box : only in the tab that pressed the Stop button
    withdrawn --> [*] : stopped any other way (text gone)
    started_a_run --> [*]
    taken --> [*]
```

### Starting

The press is Enter with a pointer, ⌘/Ctrl+Enter with touch, or the Send button. Nothing happens if the box is empty, holds only spaces, or a file is still uploading.

Decided at the instant of the press, and not revisited:

- **The text and the files**: the box's content flattened ([composing](composing.md#what-each-chip-becomes)).
- **Steer or not**: whether the page believes the agent is busy *now*. That belief comes from the chat's live link, or from the list's `running` while the link is still opening. It is sent with the message as a flag and is not re-evaluated when the message is actually delivered.
- **The key**: a fresh random key, unless the content is exactly what failed last time in this box, in which case the failed attempt's key.
- **Where it shows**: after the conversation's newest entry at that moment (the page remembers that entry's number as "since").

### Ending at once

- **Empty, spaces only, or uploading:** nothing. No shake, no notice.
- **A `/` command picked from the list:** runs locally; nothing is sent ([composing](composing.md#slash-commands)).
- **Refused by the Worker at once:** "text is required" cannot be reached from the box; "no such file" appears if an attached file's id is unknown (for a member, also if the file was not uploaded for this agent); a read-only agent has no box. A refusal shows as any failure does: text back in the box and the Worker's words in the notice.
- **No connection:** fails within milliseconds: "Can't reach the server." (seen with the browser set offline: the greyed bubble flashed for under 100 ms).

### Becoming a run

The page sends one request per message with the text, the file ids, the steer flag, the key, and "this is the draft". Until the Worker answers, the message exists only in this tab: greyed in the conversation, and in the tab's storage as *leaving* so a reload does not lose it.

**In order.** Messages sent from the same chat screen are delivered one after another: the second request does not start until the first has ended, successfully or not. Two messages pressed quickly both show "Sending…", in the order pressed. A send has a 30 s time limit, so a stalled first message holds the second back for up to 30 s. The order is kept only by that one chat screen: leave the chat and come back while a message is on its way and the next message does not wait for it (seen: the later message arrived first).

**The Worker takes it.** The Worker clears the agent's `stopped` flag, records the message with its files, and hands it to the agent's harness with the key: at rest it starts a run; busy, it goes into the agent's inbox as a steer or a follow-up. The Worker then forgets this agent's draft, restores the agent if it was archived, and notes that the owner wrote (which moves the row up). From this point the message cannot be taken back, except by Stop while it still waits in the inbox.

**The answer comes back.** The page keeps its own greyed copy in a list for 4 more seconds, but hides it whenever the conversation shows a message with the same text: either a queued message with exactly that text, or a bubble newer than "since" with exactly that text (pictures ignored). Normally the conversation's copy arrives over the live link within a few tens of milliseconds of the answer, sometimes before it, and the eye sees one bubble change from greyed to normal. The 4 s are there so that the message does not blink out if the live link is behind.

> Technical note: arrival is judged by comparing text, not by the key, although the Worker returns the key as the operation's id and the conversation's entries do not carry it. Everything in "What looks wrong" about doubled or ghost bubbles follows from this.

**The same key twice counts once.** Seen: with the Worker's answer thrown away by the page after the Worker had taken the message, the message appeared in the conversation and the agent started working, while the box got the text back with "Can't reach the server." ([picture](../pictures/composing/wide-answer-lost-message-arrived-but-box-says-cant-reach.png)). Pressing Send again unchanged sent the same key; the conversation still had one message. The second attempt's greyed "Sending…" copy stayed on screen under the real message for the full 4 s, because the real message is older than the second attempt's "since".

### While the agent works

**Sending to a working agent is a steer.** The bubble shows "Sending to the running agent" above the text and stays at the end of the conversation, after the answer being written, until the agent takes it. Then it becomes an ordinary bubble at the place in the conversation where it was read, with the time it was read.

What "takes it" means in practice (seen with the stand-in model, which only reads messages between model requests): two steers sent during a 12 s answer both sat as "Sending to the running agent" until the answer finished, about 7 s; then the first became a bubble and was answered, then the second. The run did not end in between: "Working…" stayed, Stop stayed. So a steer does not interrupt a long answer or a long tool call; it is read at the next gap. During that wait nothing distinguishes "the agent will read this in a second" from "the agent is 40 minutes into a build" ([picture](../pictures/composing/wide-two-steers-waiting-sending-to-the-running-agent.png)).

**A steer to an agent waiting for an approval waits with it.** Seen: "actually use b@example.com" sent while the approval card was up showed "Sending to the running agent" for as long as the card was undecided (watched for 11 s; no upper bound short of the approval's 24 hours). "Working…" does not show in that state.

**"Queued" is reachable from the box.** The foundations say the box always steers a working agent. It does when the page knows the agent is working. A message pressed before the page has learned that the previous message started a run carries "do not steer", and when it is delivered to the now-busy agent it is a follow-up: the bubble says "Queued" and waits for the whole run to end, not for the next step. Seen: "one …" then "two quick" 0.4 s later, with 1.5 s of delay on each request: the second showed "Sending…" for 2.8 s and then "Queued" until the first answer finished ([picture](../pictures/composing/wide-second-quick-message-shows-queued-not-steered.png)). Without added delay the window is the delivery time, about 0.2 s here and longer on a phone connection. The owner cannot choose between the two and nothing explains the two labels.

Meanwhile the owner can type the next message (the box is free at once), attach, quote, change the model, leave. The next steps stay hidden while anything is on its way.

### When it ends

A sent message has no end of its own; it becomes part of a run, and the run ends as in the [turn model](../foundations/turn-model.md#the-end-of-a-run). For the page:

- The message is an ordinary bubble with a time, a link button, and its files.
- The Worker has no draft for the agent; the tab has none.
- The row in the list moved to the top of its attention band ("the one the owner wrote to most recently first").
- The run is *owed*, so its end can make the agent unread, need you, and alert.

If sending failed:

- The greyed bubble is removed at once.
- The box gets the message back: its chips intact (attachments included), then a blank line, then whatever was typed since. The caret is not moved.
- A red notice above the box gives the reason: "Can't reach the server." for a network error; "You're signed out." with a "Sign in" button; the Worker's own words for a refusal ("no such file"); the browser's own words for a time-out after 30 s ("signal timed out"; read, with the wording checked in the browser).
- The notice disappears at the next change to the box. It does not disappear when the connection returns (seen: still "Can't reach the server." after going back online).
- The draft (now the returned text) is saved to the Worker as any draft.
- **Retry with the same key** happens only if Send is pressed with the box's content exactly as it failed. If the owner typed anything since, or edits the returned text, the next press is a new message with a new key. So when a message did reach the Worker but its answer was lost, and the owner had typed since, the next send delivers the first text a second time.

Source: `web/message-box.tsx` (`submit`, `tried`, `sendsAtOnce`), `web/sending.ts` (`useSending`, `hasArrived`, `DELIVERED_MS`), `web/draft.ts` (`keepWhileSent`, `holdDraft`, `before`, `storedDraft`), `web/chat.tsx` (`post`, `onTheirWay`, `busy`), `web/api.ts` (`send`, `TIMEOUT_MS`), `web/hooks.ts` (`problemOf`), `src/index.ts` (the `messages` route), `src/agent.ts` (`deliver`), `src/timeline-view.ts` (`toQueued`), `test/phone.test.ts` ("a message on its way"), `test/drafts.test.ts`.

## The Send and Stop button

One place on screen, two buttons, swapped by a rule the owner cannot see.

```mermaid
stateDiagram-v2
    [*] --> send_greyed : box empty, agent at rest
    send_greyed --> send : the box gets content
    send --> send_greyed : the box is emptied (agent at rest) / a file is uploading
    send --> held : press Send (box empties)
    held --> stop : 0.7 s later, if the box is still empty and the agent is busy
    held --> send_greyed : 0.7 s later, agent at rest
    held --> send : the owner types within the 0.7 s
    stop --> send : the first character typed
    send --> stop : the box is emptied while the agent is busy
    stop --> stop_greyed : press Stop (box read-only until the Worker answers)
    stop_greyed --> send : messages were withdrawn and are now in the box
    stop_greyed --> send_greyed : nothing was withdrawn
    stop_greyed --> stop : the stop request failed (notice above the box)
    stop --> send_greyed : the run ends by itself
    send_greyed --> stop : the agent becomes busy (a wake, another device)
```

- **Send** (up arrow on the accent colour) shows whenever the box holds anything, working or not. Greyed when the box is empty, only spaces, or uploading.
- **Stop** (white square on black) shows only when the chat believes the agent is busy **and** the box is empty **and** no press of Send happened in the last 0.7 s.
- **The 0.7 s hold.** After a press of Send the button stays a greyed Send for 0.7 s "so that a second press doesn't stop the agent". A second press inside the 0.7 s does nothing. A second press after it stops the run just started. A run shorter than 0.7 s never shows Stop.
- **A box with anything in it has no Stop.** To stop from the box the owner must first empty it. This includes: a half-written steer; a draft left from yesterday; a draft adopted from another device; text returned by a failed send; text returned by a previous Stop. Seen: a tab holding an old draft showed Send throughout a run. The other way to stop is ⋯ → "Stop it and its agents", which is a different, heavier action.
- **While Stop is pressed and unanswered** the button is greyed and the box cannot be typed in (seen: about 0.15 s in the offline Worker; as long as the request takes).
- **Keys.** Enter never stops: on an empty box it does nothing. Escape does nothing. There is no shortcut for Stop.
- **Before the chat's live link answers** (a chat shown *from before*), busy is taken from the list and means `running` only, so an agent waiting for an approval shows Send until the link answers; then Stop.

Source: `web/message-box.tsx` (`SWAP_MS`, the `Composer.Stop` / `Composer.Submit` condition), `web/chat.tsx` (`busy`, `onStop={busy ? stop : undefined}`).

## Stop

Two actions are called Stop in the page. Both are described in the [turn model](../foundations/turn-model.md#stop); this is what the owner sees of each from the chat.

### The Stop button (stopping the run)

```mermaid
stateDiagram-v2
    [*] --> pressed : Stop (box empty, agent busy)
    pressed --> pressed : the page notes the texts now waiting ("Sending to the running agent", "Queued")
    pressed --> failed : the request fails (notice; nothing changed)
    pressed --> stopped : the Worker aborted the run
    stopped --> box_filled : the page writes the noted texts that this person wrote into the box
    stopped --> box_empty : nothing was waiting
    box_filled --> [*]
    box_empty --> [*]
```

What is cut, seen in the offline Worker:

- **The answer being written stops where it is and stays.** A 400-word answer stopped at word 205 remained in the conversation as an answer ending at "w205", with a time and the copy, quote and link buttons, and was still there after a reload ([picture](../pictures/composing/wide-after-stop-partial-answer-kept-and-withdrawn-back-in-box.png)). The turn model says the partial answer is lost; with this harness and stand-in model it is kept. Nothing marks it as cut short: no "stopped" word, no ellipsis.
- **A tool call in progress** shows the word "stopped" after its name (seen on an email call parked on an approval).
- **"Working…" goes** and the button becomes Send. Folding of the stopped turn is in [transcript.md](transcript.md).
- **Nothing says the run was stopped.** No line in the conversation, no notice, nothing in the list: the row has no mark and no status line. In another tab or for another member the run simply ends.

What is withdrawn:

- Messages that were waiting ("Sending to the running agent" or "Queued") disappear from the conversation, except child reports and schedule or watch news, which stay and start a run at once.
- The page that pressed Stop writes the withdrawn texts into its box, joined by blank lines, in the order they waited, as **plain text**. Seen: "first waiting" and "second waiting" came back as two paragraphs.
- **Attachments do not come back.** A withdrawn "steer with file" + `notes.txt` returned as the words "steer with file notes.txt" with no chip and no file ([picture](../pictures/composing/wide-stop-returns-withdrawn-message-without-its-attachment.png)). Sent again, the agent gets the file's name and no file. Quotes come back as `>` lines and paths in backticks, which re-send correctly.
- The returned text is a draft from then on (saved to the Worker 0.7 s later).
- **Whose texts:** for the agent's owner, every waiting message that has no routing line, which is every message the owner sent as themselves from any interface: this page, another tab or device, the CLI, a Slack thread (read for the last two). For another member, only the waiting messages that carry that member's own name as author; the owner's and other members' are withdrawn from the conversation and returned to nobody.
- **Only the page that pressed.** Seen with two tabs: a steer sent from tab 1 and Stop pressed in tab 2 put the text in tab 2's box; tab 1's box stayed empty and its bubble vanished. Stopping through the API (as the CLI's `abort` does) withdrew the steer and returned it to no box: the text was gone.

A ghost: for up to 4 s after a message is delivered, the page still holds its own copy of it. If Stop withdraws the message inside those 4 s, the conversation's copy disappears, the page's copy has nothing to hide behind, and the message shows greyed with "Sending…" although it is not being sent, while the same text is already back in the box. Seen: 1.7 to 2.4 s of "Sending…" after Stop ([picture](../pictures/composing/wide-after-stop-withdrawn-message-in-box-and-still-sending.png)).

### Stop racing a send

Seen: a steer pressed with the request made slow (3 s); 0.7 s later the button was Stop although "Sending…" was still showing; Stop pressed. The run stopped; the box stayed empty (the in-flight message was not yet in the agent's inbox, so there was nothing to withdraw); "Sending…" stayed; 1.7 s later the request arrived at an agent now at rest and **started a new run on it**. The agent the owner had just stopped was working again, on the message they presumably meant to stop with it.

The same happens for a first message: press Send, and Stop 0.7 s later while the request is still on its way: the stop finds nothing to stop, and the message then starts the run.

The reverse race is read, not seen: Stop notes the waiting texts first and aborts second; a steer the agent takes between the two is written back into the box and is also in the conversation.

### Stop while an approval waits

Seen: the email call showed "stopped"; a waiting steer came back to the box; the button became Send. But the approval card stayed in the conversation with "Approve" and "Refuse", the list row kept "?" and "Waits for your approval", and the Worker went on reporting the agent as `waiting_approval`, so it could not be archived ([picture](../pictures/composing/wide-stop-during-approval-card-stays-and-list-says-waits.png)). It stayed so for the 20 s watched; by the code it stays until the approval is decided or expires after 24 hours. Pressing "Approve" on the dead card removed it, sent nothing, and the row became at rest. Details of the card belong to [approvals.md](approvals.md).

### "Stop it and its agents" (stopping the agent)

In the ⋯ menu (wide), the bottom sheet (narrow), the palette, and as `/stop` in the box, only while the chat believes the agent is busy. No confirmation. It stops this agent and every agent below it, removes their schedules and watches, closes their portals and shuts their sandboxes down; the run state becomes `stopped`.

For sending it differs from the Stop button in one way that loses work: **withdrawn messages are not returned to the box.** Seen: a steer "steer that will be lost" waiting; "Stop it and its agents" pressed; the bubble vanished and the box stayed empty ([picture](../pictures/composing/wide-stop-it-and-its-agents-steer-gone-not-in-box.png)). The text existed nowhere afterwards.

A warning the Worker returns if a sandbox's files could not be saved is not shown. If the request fails, the notice appears at the end of the conversation, not above the box.

Source: `web/chat.tsx` (`stop`, `ownItems`), `web/message-box.tsx` (the `Composer.Stop` handler), `clients/pi-roam/chat-model.ts` (`withoutEnvelope`, `writtenBy`), `src/protocol.ts` (`formatDeliveredMessage`), `src/agent.ts` (`abort`, `stop`, `deliver`'s `onAbort`), `src/index.ts` (`abort`, `stop` routes; the Slack delivery), `src/sharing.ts` (`PROMPTS`).

## Sending to an archived agent

The chat of an archived agent looks like any other: same box, same placeholder, no banner. Sending works, restores that one agent (not its family), and starts a run. Nothing asks first or says afterwards that it was restored; the row reappears in its group at the next list read. Its schedules and watches, ended when it was archived, do not come back. Seen in the offline Worker (archived through the API with the chat open: the list showed "Archived 1", the chat did not change; "wake up" sent; the row was back with "?" 5 s later) and in the preview. See [archiving.md](archiving.md).

## Sending as another member

On an agent shared to prompt the box says "Message *Name*’s agent". The member's message is delivered with a routing line naming them, which the agent reads and the page strips; in the conversation every person's bubble then carries its author's name. The run is owed to the agent's owner, at the owner's cost, with the owner's sign-ins. The member gets no unread mark when it answers. The member can press Stop; it stops the run for everyone and returns only the member's own waiting messages to the member's box (read; not seen, the offline Worker has one person). The owner's waiting steer withdrawn by a member's Stop is returned to nobody. "Stop it and its agents" is not offered to a member. See [sharing.md](sharing.md).

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow and wide send the same way. Touch: only the Send button or ⌘/Ctrl+Enter sends; Enter is a new line. On a device without hover (a phone), the bubble's time and link are hidden until the bubble is tapped. | Narrow ↔ wide while "Sending…": no effect; the chat screen stays mounted. |
| The agent's state | At rest: starts a run. Working: steer ("Sending to the running agent"), or "Queued" if the page did not know. Needs you with a question or failure: starts a run; the question or failure is cleared. Waiting for an approval: steer that waits with the approval. Stopped: starts a run and clears `stopped`. Archived: restores it and starts a run. | The flag is fixed at the press. An agent that finishes between the press and delivery gets a steer-flagged message at rest, which starts a run. An agent that starts between the press and delivery gets a queue-flagged message: "Queued". |
| Whose agent | Own: as described. Shared to prompt: the message carries the member's name; Stop returns only the member's texts; no "Stop it and its agents". Shared to read: no box. | Sharing reduced to read while "Sending…": the Worker refuses with "its owner shared this agent to read only", which shows as the notice; the text returns to a box that is about to be replaced by read-only words (read). |
| Kind of agent | A child: sending makes its run owed to the owner from then on, so it can become unread and alert. On a runner, in a project or not: no difference. | No effect. |
| Keys held | Enter / ⌘/Ctrl+Enter send by device. Enter on an empty box never stops. Shift makes a new line. Escape does nothing to a send or a run. | No effect. |

## Cancel and interrupt

"Before it becomes a run" is from the press until the Worker has answered ("Sending…"). "While the agent works" is from then until the run ends, including a steer or queued message still waiting.

| Event | Before it becomes a run ("Sending…") | While the agent works |
| --- | --- | --- |
| Stop | There is no cancel for a message on its way. The Stop button (appearing 0.7 s after the press if the agent is busy) stops the run but not the send: the message then arrives at an agent at rest and starts a new run (seen). "Stop it and its agents" behaves the same. | Stop button: run ends, partial answer kept, waiting messages withdrawn and written into this page's box as plain text without attachments. "Stop it and its agents", `!stop`, `cloud-agents stop`, `cloud-agents abort`, another tab's Stop: waiting messages are withdrawn and not returned to this box (lost, or in the other tab's box). |
| Sending another message meanwhile | Allowed at once. Delivered after the first ends, in order, each "Sending…". If the first started a run the page did not yet know of, the second is "Queued", not a steer. | A steer; several can wait; they are read in order at the next gap. |
| Going elsewhere in the page | The send continues. On return to the chat while it is still on its way, **nothing shows it**: no "Sending…", box empty (seen), until it arrives. If it fails while away, the text is written into the draft and is in the box on return, with no notice. A message sent after returning does not wait for it and can arrive first (seen). | No effect; the conversation shows the waiting bubbles again from the live link. |
| The agent finishes, asks or fails meanwhile | The message arrives at an agent at rest and starts a run, whatever its flag. If the finished run asked something, the judge's verdict for it is dropped. | A waiting steer that was never read starts the next turn of the same run; the run does not end until it is answered (seen). If the run *fails* with steers waiting: not seen; by the code they stay in the inbox. |
| An approval or another agent's question arrives | No effect on the send. | The agent is parked; steers wait as long as the approval does. Stop now leaves the approval behind (see above). |
| The agent is woken by something else | The message, flagged "do not steer" at the press, arrives at a busy agent: "Queued" until that run ends. | No effect. |
| Reload | The tab remembers the message as *leaving*. After reload it is back in the box, before any newer draft. Whether it was delivered is not known to the page: if it was, the conversation has it **and** the box has it, and Send delivers it again with a new key (seen: [picture](../pictures/composing/wide-reload-mid-send-message-delivered-and-back-in-box.png)). The restored text is also saved to the Worker as a draft and follows to other devices. | Waiting bubbles come back from the live link. Nothing else is lost. |
| The page is hidden or closed and shown again | Hidden: the request continues if the browser lets it; the 4 s copy and the chain live on in memory. Closed: the request may or may not have been sent; *leaving* dies with the tab; the Worker's draft was held unchanged during the send, so if the message did not arrive the pre-send draft is still on the Worker and returns on the next open (read). | The live link is reopened on return if it was silent for 5 s; bubbles and button catch up. |
| The network is lost | Before the request leaves: fails at once; text back, "Can't reach the server." Mid-request: "Sending…" for up to 30 s, then text back with the browser's time-out words. Either way the Worker may have it; an unchanged resend is safe, a changed one duplicates. | The chat is *cut off* and shows what it had: a waiting bubble, "Working…" and Stop can all be stale, with no sign. Pressing Stop fails with "Can't reach the server." above the box. |
| The sign-in runs out | Text back, "You're signed out." with "Sign in" inside the box. The page does not reload itself while the caret is in the box. After signing in the text is still there (seen with a stand-in for the sign-out). | Stop fails the same way. |
| Second device or tab, or another member | The other tab shows the message only when it arrives (no "Sending…" there). If the other tab held the same draft, it still holds it after this tab sent it. Two tabs sending at once: both arrive, order by arrival; each tab's own "is the agent busy" decides steer or queue. | Another tab's or member's Stop withdraws this tab's waiting message; here it just vanishes. Another member's steer shows here as a waiting bubble without their name (the routing line is stripped; the name appears once it is a bubble). |
| The target changes underneath | Archived between press and delivery: delivered and restored. Sandbox replaced: no effect on sending. | Stopped by its parent (`agent_stop`): as "Stop it and its agents" from elsewhere: waiting messages vanish, nothing in the box. Archived: cannot be while busy. |
| The window changes | No effect. | No effect. On a phone the keyboard stays open across a press of Send or Stop. |

Where the owner is left after each: after Stop, in the same chat with the withdrawn text in the box and the caret wherever it was; after a failed send, the same with a notice; after a reload mid-send, in the same chat with the message in the box and possibly also in the conversation; after "Stop it and its agents", in the same chat with an empty box.

## Interactions with other systems

**Access and sharing.** Sending and the Stop button need prompt access; everything else about stopping needs ownership. A member's uploads must have been made for this agent or the message is refused with "no such file".

**What is kept, and where.** The Worker: the message once taken; the agent's inbox for waiting ones. This tab's storage: *leaving* (the message while on its way), the draft. The page's memory: the list of messages on their way with their 4 s, the delivery chain, the failed attempt's key, the 0.7 s hold. A reload keeps the first two and loses the rest, which is why a reload forgets the key and can duplicate.

**Parents and children.** Writing to a child makes it owed to the owner. Stopping a parent with the Stop button does not stop its children; "Stop it and its agents" does. A child's report waiting in the parent's inbox survives the parent's Stop and restarts the parent at once ([turn model](../foundations/turn-model.md#stop)).

**Archived agents.** A message restores one agent. See above.

**Offline and reconnection.** Nothing is queued for later: a send while offline fails and returns to the box. The notice does not clear on reconnection. The draft is saved when the browser reports the network back.

**Other devices and members.** No "Sending…" is shown anywhere but the tab that sent. Waiting bubbles show everywhere. A Stop affects everyone and tells no one.

**Notifications and unread.** Sending clears the previous run's outcome (question, failure, replies, status line) at the moment the Worker takes the message. A Slack or push alert scheduled for the previous run still fires if its 15 s have not passed and the new run has not started (per the turn model). Stop leaves the agent with no mark and no line.

**Slack, the command line and Pi.** The same message door. The CLI chooses steer with `--steer`; without it a message to a busy agent queues ("Queued" in the page). `cloud-agents abort` is the Stop button without a box to return text to. `!stop` and `cloud-agents stop` are "Stop it and its agents" (the CLI without `--tree` stops one agent). See [interfaces/](../interfaces/cli.md).

**Phone and desktop.** The same, apart from Enter. The hazards of the shared button are worse on touch: the button is 36 px, the swap from Send to Stop happens under the thumb 0.7 s after a tap, and there is no hover or tooltip to say which it is; the two differ by icon and colour only.

**Keyboard and assistive technology.** The buttons are labelled "Send" and "Stop"; when one replaces the other, focus moves to the new one, so a keyboard user who pressed Space on Send has Stop focused 0.7 s later. "Sending…", "Sending to the running agent" and "Queued" are plain text inside the bubble, not announced. The failure notice is an alert. Nothing announces that a run was stopped.

## Edge cases

- **The same text twice.** "Yes" sent, answered, and "Yes" sent again: the second's own copy is hidden only by a bubble newer than its "since", so it behaves normally. But a waiting message with the same text from anywhere (another tab, Slack) hides this tab's "Sending…" copy at once, before this tab's message has arrived; if it then fails, the text returns to the box with no greyed bubble ever having shown.
- **A retry of a message that did arrive** shows a greyed "Sending…" copy under the real one for 4 s (seen).
- **A message the Worker changes** (none found for the owner; a member's gets a routing line, which is stripped before comparing) would show doubled for 4 s.
- **Double press of Send.** The second press inside 0.7 s hits a greyed Send; after 0.7 s it hits Stop.
- **Send pressed during an upload.** Nothing; no hint that the upload is why.
- **Stop with nothing waiting.** The box stays empty.
- **Stop on a run that has a child's report waiting.** The run restarts at once on the report (read).
- **A run that ends in under 0.7 s.** Stop never shows.
- **A steer that would have been read a moment later.** Stop withdraws it; whether the agent had "seen" it is not shown anywhere beyond the label going away.
- **"Queued" from the list's "Yes"/"No" or a suggested reply pressed on a stale page.** They always send "do not steer"; see [answers from the list](../list/answers-from-the-list.md).
- **The new-agent screen** uses the same box in its other mode: the box does not empty at the press, turns read-only until the agent exists, and keeps its text if starting fails. See [start/new-agent.md](../start/new-agent.md).

## Open questions and verification

Seen in the offline Worker (`npm run dev:offline`, the real Worker with a model that repeats the message at 30 ms a word) at 1440×900, sampling the box, the button and the bubbles' labels every 20 ms:

| Tried | Result |
| --- | --- |
| Send at rest | "Sending…" 143 to 260 ms; Stop at 0.68 to 0.70 s after the press |
| Two steers during a 12 s answer | both "Sending to the running agent" for about 7 s, then answered one after the other in the same run |
| Stop with two steers waiting | answer cut at word 205 and kept; both texts in the box with a blank line between; ghost "Sending…" for 1.7 s |
| Stop with a steer that had a file | text back without the file |
| "Stop it and its agents" with a steer waiting | steer gone, box empty, run state `stopped` |
| Stop from a second tab; abort through the API | text in the second tab's box; text nowhere |
| Stop 1 s into a slow (3 s) steer | run stopped, then restarted by the arriving message |
| Second message 0.4 s after the first, requests slowed 1.5 s | "Queued" |
| Send with the request made to fail after 3 s, typing meanwhile | "will fail slowly", blank line, "typed since" in the box; "Can't reach the server." |
| The Worker takes the message, the page loses the answer | bubble and "Working…" in the conversation, text and notice in the box; unchanged resend counted once, greyed copy for 4 s |
| Reload 0.8 s into a send the Worker had taken | message in the conversation and in the box; Enter sent it again |
| Leave the chat mid-send and return | no "Sending…", empty box; a later message overtook it |
| Browser offline, then online | immediate failure; notice stays after reconnecting; same key on resend |
| Worker answering 401 to everything | text back with "You're signed out. Sign in"; "Sign in" reloads; text still there |
| Agent finishes while typing | box untouched; the message started a new run |
| Steer while an approval waits, then Stop | steer waits indefinitely; Stop leaves the card and "Waits for your approval" |
| Send to an agent archived underneath | restored silently |

Seen in the preview at 390×844 with touch emulated: Enter as a new line, Meta+Enter and the button sending, the caret staying in the box, Stop on an empty box for a working agent.

Only read: another member's Stop and what it returns; Slack and CLI messages landing in the box after Stop; the 30 s time-out's wording in the notice; a failed run with steers waiting; closing the tab mid-send; the reverse Stop race; sharing reduced under a send. The stand-in model reads steers only between model requests; a real model's "next step" may come sooner.

`main` after `503c472`: `web/sending.ts`, `web/message-box.tsx`, `web/draft.ts` unchanged; `web/chat.tsx` changed outside `post`, `stop`, `busy` and `onTheirWay`; `src/agent.ts` `deliver`, `abort`, `stop` not compared line by line.

What looks wrong (each is in [raw/composing.md](../raw/composing.md)):

- "Stop it and its agents" throws away waiting messages; so does any stop not made with this page's Stop button.
- Stop returns a withdrawn message without its attachments.
- Stop does not stop a message that is on its way; it arrives and restarts the agent.
- A reload mid-send puts a delivered message back in the box, ready to be sent twice.
- A box with any text has no Stop; emptying it is the price of stopping.
- The Send button becomes Stop under the finger 0.7 s after a send.
- Stop during an approval leaves the approval, the card and the list's "Waits for your approval" behind.
- Nothing ever says a run was stopped, by whom, or that an answer was cut short.
- "Sending to the running agent" does not say when the agent will read it, and waits silently behind a long step or an approval.
- "Queued" appears for a message typed quickly after another, with no way to choose or understand it.
- The retry key protects only an unchanged resend, and is forgotten on reload.
- A withdrawn message shows as "Sending…" for up to 4 s; a retried one shows doubled for 4 s.
- Leaving and returning mid-send hides the message and breaks the order.
- The failure notice outlives the failure; the time-out's notice is the browser's raw words.
- A send has no cancel.
- A member's Stop discards the owner's waiting messages; Stop on one device moves another device's message into this box.

Verified against tmustier/cloud-agents commit `503c472`
