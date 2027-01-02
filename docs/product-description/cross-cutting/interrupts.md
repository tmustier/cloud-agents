# What an interruption actually interrupts

There are four different moments behind a tap: **editing**, **held here with Undo**, **accepted by the Worker**, and **consumed by a tool or run**. The last two are not the same. A tap can leave a page without reaching the Worker; a failed response can arrive after the operation succeeded.

## Stop, Try now, Undo, Later and Archive

| Action | Current run | Already submitted input | Next wake | Family and machine |
| --- | --- | --- | --- | --- |
| Undo a held press | No effect | Prevents that press from being sent | No effect | Local to this page. Not available for ordinary sends, the square, or "Send back with this change". |
| Try now (while Held up) | Aborts the provider retry wait and continues immediately | Protects queued inputs (`onAbort: "keep"`) so nothing is withdrawn | No effect | No child Stop or machine shutdown. |
| Square Stop | Interrupt this run | Retains unconsumed human messages as `cloud.withdrawn`, including their original author and files; appends `cloud.stopped`. One’s own return to the message box. No replay. | Schedules and watches survive. An explicitly kept wake can wait for the next message. | No child Stop or machine shutdown implied. |
| Stop in More | Stop from this agent down | Stop tools, withdraw pending calls and record unconsumed human messages | End watches and schedules | Includes children, portals and the machines being stopped. A result line can carry warnings. |
| Hide until later | No change | No change | Still works. News or the chosen time can bring it back. | Applies to a family head. Hidden immediately during its 5-second Undo hold. |
| Archive | Ordinary Archive refuses live work; a separate choice can stop it first. | Deliberately marks the last answers read. Keeps entries. | Ends schedules, watches and portals | Takes descendants. Hidden immediately during its 5-second Undo hold. Archived sandbox backups become eligible for deletion after a week, a child’s three days after it last worked. |
| Restore / Show | No automatic new run | No replay | No resubscription | Cancels a still-held single Archive or Later press locally (or waits for a batch/in-flight send first). Restore brings the target and descendants back, not ancestors; writing restores just its recipient. |

An approval is not an email recall. Once the service has acted, neither Stop nor Undo can change that. A later approval of identical words belongs to another task. A read explicit question can still be open after an idle family member was stopped. A question from a run which actually aborted can be cleared. A change of wording or consequences gives a question a new identity.

## When screens and work get out of step

| Interruption | Before commitment | After commitment | Source or limit |
| --- | --- | --- | --- |
| Stop during a slow send | Send and Stop can be in flight together. | Stop goes first; a catch-up check is restricted to earlier submission ids still pending. | `web/sending.ts`, `src/agent-stop.ts`. No atomic cancellation across devices. |
| Send another message | Draft changes only; the same box can contain text and files. | Steer at the next opportunity, or queue after the run. Neither changes a parked approval. | [Sending](../chat/sending.md). |
| Back, list, palette or different chat | A box draft follows its conversation. Unsent multi-question replies are persisted on device and merged per tab (`web/replies-kept.ts`). Approval change text and open menus stay control-local. | Accepted work and page-wide holds continue. A background start cannot take over a later chat. | [New thread](../start/new-agent.md), [questions](../chat/next-steps.md). |
| Run finishes, asks or fails | Advice and available commands can change. A stale open menu disables a vanished action. | Cards, tool results and a judged summary can arrive separately. | [Header](../chat/header-and-menu.md), [turns](../foundations/turn-model.md). |
| Approval or another question | A change written on the card refuses this call. Ordinary text in the box cannot do that. | The first valid decision wins. A stale batch of answers cannot settle only a subset. | [Approvals](../chat/approvals.md), `test/approval-delivery.test.ts`. |
| Watch, schedule or child report | The owner has not answered by being woken. | A new event can queue. Ending its source does not erase already sent news. | [Waiting](../chat/watches-schedules-portals.md). |
| Sandbox pause or handoff | An idle E2B or Sailbox machine pauses in memory; a Cloudflare sandbox saves its backup and stops. | If an E2B or Sailbox trial agent requests a Cloudflare-only feature (Desktop/Chrome, browser sign-in/secret tools, portals, routing, Antigravity), concurrent coding tools finish on the old VM before handing off to Cloudflare (`TrialHandoff`). Shell commands and `/opt/skills` stay on the assigned guest. | `src/sandbox.ts`, `src/sandbox-trial.ts`. |
| Worker restarts during an answer | Nothing to do: the run starts the answer over by itself. | The part already written stays as an answer marked “Cut off before it was finished”, above the whole one, and is folded with the turn. After Stop, `cloud.stopped` says it instead. | `src/timeline-view.ts`, `web/chat-rows.tsx`, `test/timeline.test.ts`. |
| Reload | An interrupted send can be recovered by matching its id. A card change edit or open menu is not a draft. | A matching accepted submission is not inserted in the box again. A lost response is ambiguous until reread. | `web/draft.ts`, `web/new-agent.tsx`. |
| Lock, background or close | Hiding can flush holds before the displayed seconds run out. A hard kill need not. | Work can continue. On return the chat and list can refresh at different times. | A visible page is not proof of human attention. |
| Network, server or stream failure | A refused send returns before new writing unless already observed in the stream. One that gets no answer says “Waiting for a connection” and retries in order, also after the app is closed and reopened; **Edit** takes it back. | Saved text can remain visible with “Reconnecting…”. Answers to questions, approvals and other presses are not tried again by the outbox. | [Sending](../chat/sending.md), `web/outbox.ts`. |
| Sign-in expires | A refused request is not an accepted action. A locally held press can expire. | Sign back in and read the current result. Signing out does not cancel remote work. | A portal has a separate session. |
| Another device or writer | Drafts can compete; another tab does not share this page’s Undo. | Owner attention is not a member inbox. One owner device can decide while another still shows the card. | [Sharing](../chat/sharing.md). |
| Archive, restore, rename, move, replacement | Actions target ids, not names. The Archive sheet records what it would end. | A new resource can invalidate Archive. A lost machine does not erase the transcript. | [Archive](../chat/archiving.md). |
| Resize, keyboard, cancelled touch | A swipe cancels cleanly when a second finger touches down elsewhere or text is selected. A hold can open a different choice from a tap. | A completed press is not undone by rotating the phone. | `web/swipe.ts`, [Phone and desktop](phone-and-desktop.md). |

## One sequence to try

1. Let an agent propose sending a draft. Type a correction in the ordinary box. The card goes and the agent answers it.
2. Let it propose again and hold Send to queue something behind it, then stop the run. The waiting card disappears; the queued words are back in the box, and remain as a withdrawal. A stale press from another tab cannot send the draft.
3. Ask again with the same arguments. The new call is distinct. Type the change **on this card**. It replaces Approve and Decline with “Send back with this change”. It refuses the original call at once, with no Undo.
4. If this agent is also watching a pull request, the square did not end that watch. Archive now names the consequence. Hide until news keeps the subscription.

Source: `src/agent.ts`, `src/agent-stop.ts`, `src/agent-retry-now.ts`, `src/approvals.ts`, `src/sandbox-trial.ts`, `web/held.tsx`, `web/away.ts`, `web/outbox.ts`, `web/sending.ts`, `web/replies-kept.ts`, `web/swipe.ts`.
