# Approvals

## Summary

An approval belongs to **one call**, not to an agent, a draft or the idea of sending something. The difference from [a question](next-steps.md) is that here the call has already been prepared. “Approve” lets the service try it; “Don’t” refuses it. To change an email, write in it on its card, recipients, subject and text alike: what is approved then is that version. Or say what to change, [on the card](../pictures/current/email-change.png) or in the message box, and the agent makes a new one. The owner of the agent decides, even if another person wrote to it.

Source: `src/approvals.ts`, `src/agent.ts` (`approvalExtension`, `#callConnector`), `web/approvals.tsx`.

## The simple case

The agent has written an email. A step in the conversation shows the call, and immediately after the work comes “Send this email?” with “To”, the address, the body, “Approve”, “Don’t” and “Until Tue 29 Dec, 18:58” in local time. On the list this sits in Needs you, introduced by the agent’s name (a link) and, if there is one, its project. Open that chat and the card moves there. No duplicate in the list beside it.

Press Approve. The letter folds to “Approved · Send this email” with “Undo 10” counting down and a shrinking line. This is a local choice, **not** a delivery receipt. After the countdown the card goes away, the tool runs and its result appears in the conversation. The service can still say no. “Don’t” gives “Refused” and five seconds to undo instead. “Send back with this change” is a message like any other: it goes to the agent at once, with nothing to undo.

[While waiting](../pictures/current/while-approval.png) · [same chat after Stop](../pictures/current/after-stop.png), offline Worker at 402 × 780.

Source: `web/agent-list.tsx` (`cards`, `onCards`), `web/chat.tsx`, `web/approvals.tsx`, `web/held.tsx` (`HeldPress`).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Waiting: call needs the owner
    Waiting --> Held: Approve or Don’t on page
    Held --> Waiting: Undo
    Waiting --> Deciding: Send back with this change
    Held --> Deciding: countdown ends or tab hidden
    Waiting --> Deciding: Slack, CLI or Pi
    Deciding --> Waiting: no decision recorded
    Deciding --> Committed: decision recorded
    Committed --> Released: tool receives it
    Released --> Result: allowed, service tries it
    Released --> Refusal: not allowed
    Waiting --> Expired: a day
    Waiting --> Withdrawn: tool stopped
    Held --> Withdrawn: tool stopped before press reaches it
    Committed --> Undelivered: call ended before delivery
```

### Starting

The call itself is the request for permission; a preliminary Yes/No question is not needed. A gated call pauses before running. A connector can also pause by asking its own question. If it wants more than a yes the agent can supply, the call returns an explanation rather than a blank form. When an approval first opens, the owner is alerted; returning from a restart does not generate a second alert for the same call. The list has the pending count and the calls in one read. A fresh chat also requests the list when its set of parked calls changes. Ordinary polling is every five seconds while visible.

When a workspace member has written to the shared agent, [Asked by](../pictures/current/approval-writer.png) links to their first message in the run. If several people contributed, each name is a separate link. It shows which prompts the agent had taken up, not which person intended that particular action. A later queued message is not one of those prompts. An owner’s ordinary task, another agent or a schedule alone adds no such line. The owner’s Slack notification and the `!approvals` copy use the same “Asked by” attribution.

With “Asks first”, Gmail sends, replies and forwards and Superhuman sends wait for local approval before the service has a chance to send. With “Full access” there is no local approval, though Gmail’s own server can still ask. So far it has for every email to somebody else, and not for one only to the connected address, which goes out at once; Google doesn’t document when it asks. For a Gmail confirmation that means the same thing as the exact call already approved, one yes is enough. A server asking for a new decision can require a new card. An “allow once” choice is not permission to allow the tool always. A further question after the connector has been answered can mean the action did not run.

For a letter the card can show From, To, Cc, Bcc, Subject, Attached, other arguments and body. It renders the text with its bold, lists and links, not an email client’s layout. An attachment is listed by name and size when available. For a Gmail or Superhuman draft the agent reads the current version for the card, then again before sending. A changed version opens a new card. A missing draft or missing text stops the send. “Open the draft” is possible when there is a suitable link. A Gmail reply can take its address from the original message. For reply-all the agent looks up the visible recipients and the connected mailbox, leaves out that mailbox and duplicates, and sends to the displayed addresses explicitly. It does not copy an original Bcc. If the addresses are ambiguous, the agent gets the call to look them up and can supply them explicitly. For a signed send or reply, Gmail first saves a draft with the signature, so the card shows it. A refusal leaves that draft unsent. For forwards the agent can get the signature from a draft and use it in the forwarding note. A request to type a secret shows the intended use, not the secret. A list card shortens a body over 400 characters or eight lines. “Read all of it” expands it; “Show less” folds it. The deadline stays visible. In chat on a wide screen the whole body starts open.

Source: `src/ask-view.ts`, `src/mail.ts` (`mailSnapshot`), `src/agent.ts` (`#callConnector`), `src/control.ts` (`requestApproval`, `#notify`), `web/hooks.ts` (`useAgents`), `web/chat.tsx`, `web/approvals.tsx`.

### Ending at once

Reading the card, following its agent link or closing a draft window changes nothing. Undo before the countdown ends restores the question in this page. The field “Or say what to change” belongs to the card. Typing there replaces both decision buttons with “Send back with this change”. That refuses this version and sends the reason with it, at once. If it can’t be sent, the card is back with the words still in it. It does not edit the recipient or grant permission for a replacement. Clear the field to get the original buttons back. Typing “yes” as a chat message is not a decision: like any message of the owner’s, it puts the card aside.

The email on the card is its own editor. That goes for a connection with full access too, where only Gmail’s own question brings up a card; Gmail’s question repeats the email, and the card shows only what it adds, such as a warning or a recipient that isn’t on the card; there an email to be signed by Gmail shows as Gmail lays it out, and can’t be edited. On a phone the card shows it to look over: subject, from whom, to whom, files and the beginning of its text. A touch anywhere on it grows the card to the whole screen, to read all of it and to write in, with “Approve” at the top and the formatting above the keyboard. The arrow at the top, or Escape, goes back to the card with what was written. On a wide screen it is written in on the card itself, and the button with two arrows makes it larger. To, Cc, Bcc, Subject and the text are written in where they stand; “Cc” opens the rows for copies. While the cursor is in the text there is a bar for bold, italic, underline, a list and a link. It stays above the keyboard. An address pasted over chosen words makes them a link. With the cursor in a link, its whole address stands above the bar, with “Change” and “Remove”. Enter goes to the next line, and twice leaves the gap of a paragraph. Once something changed, the buttons say “Approve edits” and “Discard edits”, and Y no longer approves. An address that is none is refused on the card.

Formatting is kept: what an HTML email has that the card doesn’t show (colours, sizes, attributes, images, which stand there by name) goes out as it came, around what was changed. Where a link leads stands behind it once, by its site alone when the address is long, and not at all when its text is the address. Google’s Gmail server saves every link as one through `www.google.com/url`, which is also what the recipient gets; the card shows where it leads and says so in a line below the email. Links put into a draft in Gmail itself stay as they are, until its text is changed on the card. With a Send button of one’s own, set up under Settings → Connections → Gmail, the card has “Send” in place of “Approve” and that line is gone: the email goes out through its owner’s own sign-in to Gmail, with its links as written, and with its files, signature and thread. A forward of an email with files still goes the other way and keeps “Approve”. If Google has ended that sign-in, nothing is sent, and the agent says so. Nothing in it is loaded or run on the page. A plain email stays plain until its owner formats something in it. The Worker keeps what differs with the decision, checks that the email underneath is still the one shown, applies the edit and only then asks the service. The agent gets the changed parts with the result.

A reply or forward with another subject goes out as a new message, as Gmail’s own reply and forward take none; a reply stays in its thread. An edit of a saved draft is written into it first, and read back before it is sent. Gmail’s MCP server drops the files of a draft that is updated without them, and says neither which files a draft has nor what is in them. So the Worker keeps a copy of the files an agent puts in a Gmail draft, shows them on the card by name and size, and puts them back with the edit. The copy counts only while the draft is the version that agent left, which its message ID tells. It goes when the draft is sent, when the connection is ended, or after a month. For other files the card says that there are some.

What can’t be changed here: a saved draft with files there is no copy of, such as ones added in Gmail itself, or with images in its text, and any Superhuman draft with files (the card says so and links to the draft); and the subject of a forward whose original has files. Source: `src/mail-edit.ts`, `src/draft-files.ts`, `web/letter-editor.tsx`, `web/letter-html.ts`.

### Becoming a run

The run is already there. When the held press leaves this device, the Worker checks the owner, agent, tool task and key. A second call with identical arguments has a different task or agent. The first recorded decision wins. A repeat can finish delivering that same decision; it cannot reverse it. If Pi took the decision but Control missed the acknowledgement, the agent keeps a receipt until Control confirms it. A press on an old card is rejected, even if the same email is waiting again. If the task ended before taking the signal, this is not reported as a successful delivery.

Source: `src/index.ts` (`deliverDecision`, approvals route, Slack interaction), `src/control.ts` (`decide`, `requestApproval`, `closeUndelivered`), `src/approvals.ts` (`approvalToDecide`, `onlyCall`), `test/approval-delivery.test.ts`.

### While the agent works

The tool stays parked until a decision, a stop or the deadline. Another tool can be working or waiting too. A message that its owner sends meanwhile puts the call aside: it is not run, its card goes, and the agent reads the message at once and can call again, which shows a new card. A yes that could still be taken back is sent first. A message queued on purpose, an answer to a question and what anyone else writes wait for the decision, as “Queued until you approve or decline”. A shared chat says which owner is being waited on instead. A decision is not a new message and does not itself settle an open question.

### When it ends

Open the [finished tool](../pictures/current/approval-history.png) to see who approved or refused it and the local date and time. A lapsed or withdrawn request says so instead. This is the decision on **that call**, not the newest decision with matching arguments. A nested call appears with the outer result. The time beside a folded tool still measures its duration, including any wait.

If allowed, the service’s answer, not the button, tells whether it worked. A refusal produces a tool error with the refusal and any reason. After a day without a decision the call doesn’t run and the agent is told that time ran out. Stopping the tool removes its card and its contribution to Needs you; a stopped step remains in the chat. Ending one call does not remove another call’s card. Once no approval is pending, the list can show an ordinary running, idle, failed or stopped agent again.

Source: `src/agent.ts` (`#report`, `abort`, `stop`, `decide`), `src/control.ts` (`withdrawApprovals`, `#syncAgentApprovalCount`), `src/approvals.ts`, `web/chat.tsx`.

## Variants

| | Set before | Changed during |
|---|---|---|
| Device | Phone: list or chat. Wide: both, each card in just one place. | Widening can reveal other calls. The pending press is shared across the page. |
| Agent state | Waiting for approval counts as busy, even without text streaming. | One decision can reveal another wait. A stopped task can no longer accept a press. |
| Whose agent | Owner gets controls. Readers and prompters do not. | A member’s message can cause a request to the owner. Access is checked at the Worker. |
| Kind of agent | Children ask their own owner, not their parent agent. A project adds context to the list card. | Moving or renaming doesn’t retarget the call. The decision does not depend on whether there is a sandbox. |
| Keys | Y approves, D declines the first open chat card when the page has the keys. | In a field these type. Z undoes the latest held press, which need not be this one. |

Source: `web/shortcuts.ts`, `web/approvals.tsx`, `web/held.tsx`, `src/sharing.ts`, `src/control.ts`.

## Cancel and interrupt

| Interrupt | Before the decision reaches the Worker | Once the decision is recorded |
|---|---|---|
| Stop | The call is withdrawn when its tool stops. A delayed press can’t revive it. | Can interrupt a run, not recall an email. A decision not yet taken by the tool can miss it. |
| Another message | The owner’s own puts the call aside and is read at once. Any other is queued behind the decision. A correction in the **card** refuses this call and tells the agent why. | The agent sees it as a steer or follow-up, not a change to the call. |
| Change chat, list, palette or Back | Same page: the countdown continues; a different card may now have the shortcut. | No need to keep the page open. |
| Agent finishes, asks, fails | A question may coexist with the card. Ended tasks lose their cards when reported. | The outcome follows the run, not the decision alone. |
| Another call or question | Independent cards, even for the same arguments. | A new call needs its own answer. |
| Another wake | Does not supply an approval. | A wake may recover an already recorded decision. |
| Reload | No durable local countdown. Hiding normally dispatches the press. Reload shows the Worker’s state. | The call is no longer in the pending list. |
| Lock, hide, close, return | Hiding sends held presses immediately, shortening Undo. A hard kill may lose an unsent choice. | Return refreshes the list. |
| Network or stream lost | A failed send can bring the card back with an error; a stale card is possible. | Losing the response need not mean losing the decision. Check the tool result. |
| Signed out | A rejected press isn’t a decision. Sign in and check what still waits. | Signing out doesn’t reverse the decision. |
| Second device or member | The timer isn’t shared. Another owner session can decide first. | The old card may linger until a refresh. A member can’t decide. |
| Archive, restore, rename, move, parent stop, replacement | Stop-and-archive ends the tool. Rename, move and sandbox replacement alone aren’t refusals. | Restore doesn’t re-open the old call. A new call has a new identity. |
| Resize, keyboard, cancelled touch | Presentation can change; no click means no decision. | No effect on the service. |

Source: `web/held.tsx` (`sendAll`, `press`), `web/api.ts` (`changeForSure`), `web/main.tsx`, `src/agent.ts`, `src/index.ts`.

## Interactions with other systems

**Access and sharing.** The owner’s card isn’t shown to the member who prompted the shared agent. The owner sees the participating writers. Readers can open the decision in the conversation but cannot open the owner’s pending card, service login or stored draft through the decision route. Older calls can lack prompt links or links from a nested decision; the page does not infer a writer from the last message.

**What is kept, and where.** The Worker keeps arguments, any draft snapshot, deadline, decision and delivery or withdrawal time. `src/agent.ts` associates placed inputs and the outer task with the approval when asked. `src/control.ts` (`approvalOutcomes`) reads that task’s history when a reader opens its result (`web/approval-details.tsx`). Undo is page memory. A service’s own history of what was sent is separate.

**Parents and children.** Stopping a family stops its tool tasks. A decision applies only to the named call, not to descendants.

**Archived agents.** An ended call does not block archive. A live one counts as work. See [Archive](archiving.md).

**Offline and reconnection.** List and conversation can be out of step. The current decision is checked server-side, not inferred from the last drawing of the card.

**Other devices and members.** The deadline belongs to the call. It isn’t reset by opening another page.

**Notifications and unread.** The owner can be notified immediately, without waiting for the end-of-run assessment. Full push delivery suppresses the Slack fallback. A transient failure of the available routes starts a retry after one minute. The wait doubles to an hour at most, only while that exact call is open. Acceptance stops retries; it isn’t a decision. The bot removes buttons from its tracked Slack copies on decision, withdrawal or expiry.

**Slack, the command line and Pi.** See [Slack](../interfaces/slack.md), [CLI](../interfaces/cli.md), [Pi](../interfaces/pi-plugin.md). A legacy button naming only the full key can’t decide a call when more than one has ever had that key. The CLI can provide a reason with `refuse`. [Pi shows the letter](../pictures/pi/approval-and-undo.png) when it has the details. For an ID-only draft it offers the chat and refusal, not “Approve”.

**Phone and desktop.** Other agents’ cards aren’t in the phone chat. The list scrolls when there are more than fit.

**Keyboard and assistive technology.** A card is a region named by the question. The held choice is a status with an Undo button and seconds left. The first eligible chat card offers the corresponding palette commands, unless it contains a requested change. A typed change is local to that card and can disappear on navigation or reload.

Source: `src/owner-message.ts`, `src/control.ts`, `src/approvals.ts`, `web/approvals.tsx`, `web/held.tsx`.

## Edge cases

- A draft can change between the final check and the service sending it. Neither connector offers an atomic send of a specific revision. The check covers the data the service returns, including attachment metadata, not unseen bytes.
- A 24-hour expiry is not a scheduled reminder. The card can outlive the notification or vice versa.
- A decision recorded but not delivered is not the same as a tool result. A tool may take the decision on recovery, before the original signal arrives.

## Open questions and verification

Exercised the phone layout with the offline Worker and a stand-in mail service: message behind an approval, Stop, card gone. Unconsumed messages stay in the conversation as withdrawals, and those of the person who pressed Stop come back to their message box. The earlier pictures show the lifetime of the card; they predate the change field. The integrated regressions also exercise Gmail’s matching and differing requests, the correction reason and simultaneous presses. The offline regression also stops, repeats identical arguments, tries the old card, stops the family member and archives it. `test/approvals.test.ts` checks old keys and delivery retries. `test/approval-delivery.test.ts` checks cancellation and a lost acknowledgement, not delivery by the outside service. Real mail, notification services and a 24-hour expiry were not exercised here. See [verdicts](../verdicts/approvals.md).
