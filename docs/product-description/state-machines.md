# State machines

Many screens combine facts held in different places. The list can already say a run ended while the judge is still working; a question can survive reading; a stopped tool can have an old card on another device. The important state transitions are below. These are behavioral descriptions; the runnable TLA+ models for sandbox lifecycle and agent orchestration live in [specs/README.md](../../specs/README.md).

## Worker and conversation

| ID | States and transitions | Where to follow them |
| --- | --- | --- |
| M1 | Idle → running → waiting for approval → running → idle or failed. Held up (provider retry) → Try now (aborts the wait while preserving queued inputs and continues immediately) or scheduled retry. Stop the agent → stopped. New input can restart. The square interrupts a run, not necessarily the agent. | `src/protocol.ts`, `src/agent.ts`, `src/agent-retry-now.ts`, [agent states](foundations/agent-states.md) |
| M2 | Asked → ended → judged or uncertain → optionally awaiting an alert → told, seen or retry due. A new run supersedes judging. A silent wake (`NO_REPLY` or a single-emoji reaction) can carry the old result forward. Direct alerts cover matching questions, not the whole run. | `src/outcome.ts`, `src/agent.ts`, [turns](foundations/turn-model.md) |
| M3 | Unseen or seen through entry N; independently no need, approval, explicit or inferred question, or failure. Reading ends an inference, not an explicit request or approval. | `src/outcome.ts` (`attentionOf`), `src/agent-rows.ts` (`writeSeen`, `writeSeenBelow`) |
| M4 | Active → self-archive requested or owner action → refused or archived. Restore target and below, or write just to one. A seven-day quiet sweep and removal of old sandbox backups have separate clocks. | `src/quiet.ts`, `src/agent-rows.ts`, [Archive](chat/archiving.md) |
| M5 | Call parked → pending → decided (approved, refused, or edited mail approved) → delivered. A closed task can withdraw an undelivered request. Expiry (24 h) is not refusal. A new call with identical arguments has another task identity. | `src/approvals.ts`, `src/control.ts`, `src/mail-edit.ts`, `test/approval-delivery.test.ts` |
| M6 | Waiting → due → script or direct wake → woke, quiet, skipped or failed. Recurrences can pause, resume, run now or end. Already delivered news is separate. | [Schedules](chat/watches-schedules-portals.md), `src/schedules.ts` |
| M7 | Watching → progress, failure or finish → continue watching or end. Covers GitHub targets, Cloudflare Workers and paired runners (which wake once when the runner connects). An explicit end, stopping or archiving removes the registration. | `src/github-watches.ts`, `src/worker-watches.ts`, `src/runner-watches.ts` |
| M8 | Unpushed → pushed → open → merged → released, or closed; progress and whether it has gone as far as it can are separate. Not the definition of the page’s Done section. | `src/landings.ts`, `clients/pi-roam/agent-landing.ts` |
| M9 | Absent, starting, live, dirty, saving, paused (E2B/Sailbox memory pause), sleeping, handed off to Cloudflare (when an E2B or Sailbox agent requests a full-image feature), or replaced. Adaptive sizing steps between 2/3/4/6 GiB RAM and 9/10/12/14 GB disk. Runner files have a different owner and lifetime. | `src/sandbox.ts`, `src/sandbox-size.ts`, `src/sandbox-trial.ts`, `specs/SandboxLifecycle.tla`, `test/sandbox.test.ts` |
| M10 | Accepted → running, steering or following up → taken. An ordinary pending human message is recorded as a withdrawal on Stop (`cloud.withdrawn`), unless protected by Try now (`onAbort: "keep"`). A retained system wake can wait for the next message. | `src/agent.ts`, `src/agent-stop.ts`, `src/agent-retry-now.ts`, `src/timeline-view.ts`, [Sending](chat/sending.md) |
| M11 | Request with return address → waiting or asynchronous → result, silence or failure → signal, message or retry. A later wake has a different delivery. | `src/agent.ts`, `specs/AgentOrchestration.tla` |
| M12 | Private, workspace read or prompt. Default at start, explicit change down a branch, or reset to destination on family move. Editing a disabled account does not enable it. | `src/sharing.ts`, `src/members.ts`, [Sharing](chat/sharing.md) |
| M13 | Permission not granted, subscription saved, full delivery, signed-out hint or expired endpoint. Push acceptance can suppress Slack. | `src/control.ts`, [Notifications](global/notifications.md) |
| M14 | Portal registered → session requested → authenticated access, login failure or app error. Sleep can leave the registration intact. Stop, Archive or closure ends it. | `src/portals.ts`, [Desktop and portals](chat/portal-and-desktop.md) |
| M15 | "Choose for me" (`say`): accepted → sorted into one or more parts → routed to existing threads, new threads, or answered directly → optional move elsewhere or close. Kept under its key so retries or changes of mind find it. | `src/say.ts`, `src/sorting.ts`, `web/just-sent.ts` |

## In one page

| ID | States and transitions | Where to follow them |
| --- | --- | --- |
| P1 | Empty, saved chat (up to 40 in memory, 12 recent on device), fresh stream, reconnecting or failed. Only a fresh stream can establish the settled end. | `web/hooks.ts`, `web/kept.ts` |
| P2 | Newest turn open or folded; following the end, reading away or jumping to a `#m<entry>` link. A finish can wait to fold until the reader returns. | `web/chat.tsx`, [Transcript](chat/transcript.md) |
| P3 | Unsettled → settled end visible in a visible document → optimistic read (via `listWrites`) → acknowledged or retried. A later answer needs a new receipt. | `web/settled.ts`, `web/list-writes.ts`, `web/hooks.ts` (`useEndSeen`, `useSeen`) |
| P4 | Draft → Sending… → Waiting for a connection (offline outbox retry with Edit to take back) → queued or in history. Failure returns words unless already observed. Identity is the submission id, not matching words. | `web/sending.ts`, `web/outbox.ts`, `web/chat.tsx` |
| P5 | Send disabled, Send, Queue after this run (380 ms hold), running Stop. Stop remains available while typing. | `web/message-box.tsx` |
| P6 | Edited → local, saving, held during delivery, acknowledged or recovered after failure. A recovered start is checked against the list. | `web/draft.ts`, `web/new-agent.tsx` |
| P7 | Uploading, ready, failed, removed, attached or withdrawn. Removing a chip is not deletion of a stored file. | `web/uploads.ts`, [Composing](chat/composing.md) |
| P8 | Suggestion: hidden, offered, inserted for editing or sent for a particular outcome. Explicit ask (`ask_owner`): open → chosen, filled (`fill`), connected (`connect`), saved (`secret`) or written → held (5 s Undo for choices/skips) → answered, skipped or stale. Unsent multi-question progress is kept per tab on device. | `web/questions.tsx`, `web/replies-kept.ts`, `web/fill-card.tsx`, `web/connect-card.tsx`, `web/secret-card.tsx`, `src/asks.ts` |
| P9 | Focus triage: queue of pinned/needs-you items (approvals, questions, inferred questions, failures, missed schedules) then pinned-unread/ready items, stepped one card at a time by swipe or action until a clear sky. | `web/focus.ts`, `web/focus-view.tsx`, [Places](list/places.md) |
| P10 | Row swipe: closed, following the finger, revealing actions or marking read, settled or cancelled (including when a second finger touches down). The phone `+` hides while a row is swiped. | `web/agent-list.tsx`, `web/swipe.ts`, [Row actions](list/row-swipes.md) |
| P11 | Swipe back: resting → peeking (revealing the underlying place) → return or leave. Cancels on a second finger or active text selection. A pending start checks how the swipe finished before navigating. | `web/swipe-back.ts`, `web/swipe.ts`, `web/new-agent.tsx` |
| P12 | Destination, history entry and slide are distinct. A panel can return to its own chat instead of the preceding panel. | `web/hooks.ts`, `web/places.ts`, [Navigation](foundations/navigation.md) |
| P13 | Project filter, section (`Just sent`, `Pinned`, `Needs you`, `Ready`, `Working`, `Done`, `Shared with you`), quiet and descendant folds, optimistic list writes, held-row placement (Archive/Later hidden immediately while in Undo), and kept section while reading. | `web/sections.ts`, `web/list-writes.ts`, `web/away.ts`, [List](list/list.md) |
| P14 | Unseen call → card (with optional mail editor or change text) → held decision (10 s Undo for approve, 5 s for refuse without change; no Undo for "Send back with this change") → Undo, dispatch or conflict. Reconciliation removes stale cards. | `web/approvals.tsx`, `web/held.tsx`, [Approvals](chat/approvals.md) |
| P15 | Ordinary Archive or a consequence sheet → held (5 s Undo, hidden immediately via `useWithoutAway`) → undone, accepted, partly accepted in a batch or refused. Restoring or clearing Later cancels a still-held press first. | `web/later-dialog.tsx`, `web/away.ts`, `web/held.tsx` |
| P16 | Current model, thinking (including `persistent`) and speed (`standard`, `fast`, `ultrafast`) → choice in flight → saved or reverted. The measured context and selected model need not yet match. | `web/model-picker.tsx`, `src/models.ts`, [Model and cost](chat/model-context-cost.md) |
| P17 | Signed in → loss detected → sign-in again; an expired portal may need a separate entrance. | `web/hooks.ts`, `web/owner.ts`, `web/portal.tsx` |
| P18 | Palette: closed, commands, search or results. Focus in an editor, menu, dialog or Desktop affects shortcut dispatch. | `web/palette.tsx`, `web/shortcuts.ts` |
| P19 | Notifications: unsupported, permission denied, off, turning on, on here or subscribed elsewhere. | `web/notifications.tsx` |
| P20 | Work panel: chat alone, panel instead (860–1199 px), or panel beside chat (≥ 1200 px). Covers `changes`, `desktop`, `agents`, `file/<id>` and `portal/<port>`. | `web/panel.tsx`, `web/changes.tsx`, `web/file-view.tsx` |
| P21 | Start with defaults or a chosen place → pending → enter, fail, stay away after navigation or recover after reload. On phone, tap `+`, hold/slide up for projects, or pull left to talk. | `web/hold-new.tsx`, `web/pull-to-talk.tsx`, [New agent](start/new-agent.md) |
| P22 | Keyboard closed, held across navigation or open. On iOS, `roomAbove` guards against misreported `visualViewport.height` after device rotation. | `web/keyboard.ts`, `web/keyboard-room.ts`, [Phone and desktop](cross-cutting/phone-and-desktop.md) |
| P23 | Desktop: unavailable, connecting, receiving frames, taking input or disconnected. | `web/desktop.tsx` |
| P24 | Portal: opening, live, reloading, missing, unauthorised or app error. | `web/portal.tsx`, M14 |
| P25 | Watch or schedule chip → detail → held end (5 s Undo) → Undo or removal. A queued occurrence is a separate object. | `web/endings.ts`, `web/standing.tsx` |
| P26 | Voice: pull-to-talk (pulled → arming 500 ms → listening → back or off) or live voice call (connecting → mic on / hearing / waiting / speaking → delegation → ended). | `web/pull-to-talk.tsx`, `web/voice-call.ts`, `web/live-call.ts` |

## Other interfaces

[Pi](interfaces/pi-plugin.md) has its own session placement, cloud connection, streaming and local read status. [Slack](interfaces/slack.md) binds a thread to an agent, routes individual requests and updates tracked copies of approval cards when a call closes. The [CLI](interfaces/cli.md) manages wait/return operations, terminals, runner daemons and approval lookups. Their states do not replace a Worker read receipt or tool identity. The [interrupt matrix](cross-cutting/interrupts.md) shows what crosses these boundaries.
