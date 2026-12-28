# State machines

Many screens combine facts held in different places. The list can already say a run ended while the judge is still working; a question can survive reading; a stopped tool can have an old card on another device. The important state transitions are below. These are descriptions, not claims of formal verification. [Checks and evidence](verification/README.md) lists the smaller models that can actually be run.

The 26 December inventory gave the core objects M1–13 and the page P1–22. The area notes added **44 numbered machine headings**. Some extend those, some name new ones, and two unrelated entries use P23. The crosswalk below preserves every source ID, including both P23s. They are not 44 additional defects.

## Worker and conversation

| ID | States and transitions | Where to follow them |
| --- | --- | --- |
| M1 | Idle → running → waiting for approval → running → idle or failed. Stop the agent → stopped. New input can restart. The square interrupts a run, not necessarily the agent. | `src/protocol.ts`, `src/agent.ts`, [agent states](foundations/agent-states.md) |
| M2 | Asked → ended → judged or uncertain → optionally awaiting an alert → told, seen or retry due. A new run supersedes judging. A silent wake can carry the old result forward. Direct alerts cover matching questions, not the whole run. | `src/outcome.ts`, `src/agent.ts`, [turns](foundations/turn-model.md) |
| M3 | Unseen or seen through entry N; independently no need, approval, explicit or inferred question, or failure. Reading ends an inference, not an explicit request. | `attentionOf`, `writeSeen`, `writeSeenBelow` |
| M4 | Active → self-archive requested or owner action → refused or archived. Restore target and below, or write just to one. A quiet sweep and removal of old backups have separate clocks. | `src/quiet.ts`, `src/agent-rows.ts`, [Archive](chat/archiving.md) |
| M5 | Call parked → pending → decided → delivered. A closed task can withdraw an undelivered request. Expiry is not refusal. A new call with identical arguments has another task identity. | `src/approvals.ts`, `src/control.ts`, `specs/ApprovalDelivery.tla` |
| M6 | Waiting → due → script or direct wake → woke, quiet, skipped or failed. Recurrences can pause, resume, run now or end. Already delivered news is separate. | [Schedules](chat/watches-schedules-portals.md), `src/schedules.ts` |
| M7 | Watching → progress, failure or finish → continue watching or end. An explicit end and stopping or archiving can also remove a registration. | `src/github-watches.ts`, `src/worker-watches.ts` |
| M8 | Unpushed → pushed → open → merged → released, or closed; progress and whether it has gone as far as it can are separate. Not the definition of the page’s Done section. | `src/landings.ts`, `clients/pi-roam/agent-landing.ts` |
| M9 | Absent, starting, live, dirty, saving, sleeping or replaced. Restoring a backup is not resuming every process. Runner files have a different owner and lifetime. | `src/sandbox.ts`, `specs/SandboxLifecycle.tla`, `specs/WorkspacePersistence.tla` |
| M10 | Accepted → running, steering or following up → taken. An ordinary pending message can be withdrawn on Stop. A retained wake can wait for another message. | `src/agent.ts`, `src/timeline-view.ts`, [Sending](chat/sending.md) |
| M11 | Request with return address → waiting or asynchronous → result, silence or failure → signal, message or retry. A later wake has a different delivery. | `src/agent.ts`, `specs/AgentOrchestration.tla` |
| M12 | Private, workspace read or prompt. Default at start, explicit change down a branch, or reset to destination on family move. Editing a disabled account does not enable it. | `src/sharing.ts`, `src/members.ts`, [Sharing](chat/sharing.md) |
| M13 | Permission not granted, subscription saved, full delivery, signed-out hint or expired endpoint. Push acceptance can suppress Slack. | `src/control.ts`, [Notifications](global/notifications.md) |
| M14 | Portal registered → session requested → authenticated access, login failure or app error. Sleep can leave the registration intact. Stop, Archive or closure ends it. | `src/portals.ts`, [Desktop and portals](chat/portal-and-desktop.md) |

## In one page

| ID | States and transitions | Main evidence |
| --- | --- | --- |
| P1 | Empty, saved chat, fresh stream, reconnecting or failed. Only a fresh stream can establish the settled end. | `web/hooks.ts`, `web/kept.ts` |
| P2 | Newest turn open or folded; following the end, reading away or jumping to a link. A finish can wait to fold until the reader returns. | `web/chat.tsx`, [Transcript](chat/transcript.md) |
| P3 | Unsettled → settled end visible in a visible document → optimistic read → acknowledged or retried. A later answer needs a new receipt. | `web/settled.ts`, `useEndSeen`, `useSeen` |
| P4 | Draft → Sending… → queued or in history. Failure returns words unless already observed. Identity is the submission id, not matching words. | `web/sending.ts`, `web/chat.tsx` |
| P5 | Send disabled, Send, Queue after this run, running Stop. Stop remains available while typing. | `web/message-box.tsx` |
| P6 | Edited → local, saving, held during delivery, acknowledged or recovered after failure. A recovered start is checked against the list. | `web/draft.ts`, `web/new-agent.tsx` |
| P7 | Uploading, ready, failed, removed, attached or withdrawn. Removing a chip is not deletion of a stored file. | `web/uploads.ts`, [Composing](chat/composing.md) |
| P8 | A suggestion is hidden, offered, inserted for editing or sent for a particular outcome. An ask is a separate object: open → chosen or written → held → answered, skipped or stale. | `web/questions.tsx`, `web/next-steps.tsx`, `src/asks.ts` |
| P9 | **Retired:** no one-press Yes or No in the list. The owner opens the chat. Approval decisions still exist in the list. | [Answers from the list](list/answers-from-the-list.md) |
| P10 | Closed, following the finger, revealing actions or marking read, settled or cancelled. The phone + leaves a swiped row clear. | `web/agent-list.tsx`, [Row actions](list/row-swipes.md) |
| P11 | Resting → peeking → return or leave. A pending start checks how the swipe finished before navigating. | `web/swipe-back.ts`, `web/new-agent.tsx` |
| P12 | Destination, history entry and slide are distinct. A panel can return to a named chat instead of the preceding panel. | `web/hooks.ts`, [Navigation](foundations/navigation.md) |
| P13 | Project filter, section, quiet and descendant folds, selected family and position held while reading. The current need can move without changing the other facts. | `web/sections.ts`, [List](list/list.md) |
| P14 | Unseen call → card, optional change text → held decision → Undo, dispatch or conflict. Reconciliation can remove a stale card. | `web/approvals.tsx`, `web/held.tsx`, [Approvals](chat/approvals.md) |
| P15 | Ordinary Archive or a consequence sheet → held → undone, accepted, partly accepted in a batch or refused. The old armed button has gone. | `web/later-dialog.tsx`, `web/away.ts` |
| P16 | Current model → choice in flight → saved or reverted. The measured context and selected model need not yet match. | `web/model-picker.tsx`, [Model and cost](chat/model-context-cost.md) |
| P17 | Signed in → loss detected → sign-in again; an expired portal may need a separate entrance. | `web/hooks.ts`, `web/portal.tsx` |
| P18 | Closed, commands, search or results. Focus in an editor, menu, dialog or Desktop affects shortcut dispatch. | `web/palette.tsx`, `web/shortcuts.ts` |
| P19 | Unsupported, permission denied, off, turning on, on here or subscribed elsewhere. | `web/notifications.tsx` |
| P20 | Chat alone, panel instead, or panel beside it. Changes can be live, saved, loading, empty or unavailable. | `web/panel.tsx`, `web/changes.tsx` |
| P21 | Start with defaults or a chosen place → pending → enter, fail, stay away after navigation or recover after reload. A tap and a hold can choose different projects. | `web/hold-new.tsx`, [New agent](start/new-agent.md) |
| P22 | Keyboard closed, held across navigation or open. The visual viewport can be much shorter than the layout. | `web/keyboard.ts`, [Phone and desktop](cross-cutting/phone-and-desktop.md) |
| P23, composing | Next opportunity or after this run; an approval can prevent either being read now. | `web/message-box.tsx`, M10 |
| P23, waking | Desktop unavailable, connecting, receiving frames, taking input or disconnected. | `web/desktop.tsx` |
| P24 | Portal opening, live, reloading, missing, unauthorised or app error. | `web/portal.tsx`, M14 |
| P25 | Watch or schedule chip → detail → held end, Undo or removal. A queued occurrence is a separate object. | `web/endings.ts`, `web/standing.tsx` |

## The 44 additions, by original note

| Source | Count | Correspondence |
| --- | ---: | --- |
| [Approvals](raw/approvals.md) | 3 | M5 call, P14 card, P8 suggestion. |
| [Composing](raw/composing.md) | 6 | P4 send, P5 button, P6 draft, P7 attachment, P23 steer or queue, M10 harness delivery. |
| [Sharing](raw/sharing.md) | 4 | M4 archive, P15 control, P16 picker, M12 sharing. |
| [Waking](raw/waking.md) | 8 | M6 schedule, M7 watch, M8 landing, M14 portal, P20 panel, P23 Desktop, P24 portal frame, P25 chips. |
| [List](raw/list.md) | 8 | LM1 placement and LM2 winning mark → M3/P13. LM3 fold and LM4 filter → P13. LM5 swipe → P10. LM6 bulk action → P15. LM7 known or missing child → M11/P13. LM8 family Stop and Archive → M1/M4/M5. |
| [Instructions](raw/instructions.md) | 6 | I1 prompt assembled for a turn, I2 per-input return address, I3 watchdog observe or nudge, I4 replacement notice awaiting a tool, I5 self-archive requested, I6 judge input limited to available text. [What the agent knows](interfaces/agent-instructions.md). |
| [CLI](raw/cli.md) | 9 | C1 wait or return, C2 operation pending or settled, C3 target and login selection, C4 flags or message text, C5 sign-in exchange, C6 terminal open or disconnected, C7 runner daemon connected or reconnecting, C8 runner status, C9 approval lookup and decision. [CLI](interfaces/cli.md). |

[Pi](interfaces/pi-plugin.md) also has its own session placement, cloud connection, streaming and local read status. [Slack](interfaces/slack.md) binds a thread to an agent, routes individual requests and updates tracked copies of approval cards when a call closes. Their states do not replace a Worker read receipt or tool identity. The [interrupt matrix](cross-cutting/interrupts.md) shows what crosses these boundaries.
