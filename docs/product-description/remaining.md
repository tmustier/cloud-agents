# The 149 reports reconsidered after the review

At [the first follow-up](https://github.com/tmustier/cloud-agents/commit/147320d), 149 of the 425 original reports had not been fixed, superseded or identified as duplicates. They are not 149 separate bugs. The [original steps](raw/) and [verdict by ID](verdicts/) explain each one. `S4` is Slack; `S-4` is Settings.

**Now:** 23 fixed, one partly fixed and 125 kept on purpose for now. The six initial questions about policy are settled: one successful alert route (G-3 and S12), no separate unread mark or notification route for other writers yet (SH-1 and SH-2), and less disclosure to members (S-22 and ST22). None now needs a decision.

## Fixed after the first follow-up · 23

| IDs | What to check |
| --- | --- |
| AP-15, G-8 | Fail both available delivery routes, then restart the Worker. Only an approval still pending can retry. No reminders after acceptance. |
| G-24, INS-11 | Ask a child directly. Its new question can reach the owner even after an unrelated alert. A matching question need not arrive twice. |
| INS-22 | An empty or failed last step cannot turn the previous progress sentence into the answer. |
| S10 | Decide elsewhere. The private approval notification and the card returned by `!approvals` both lose their buttons. |
| S18 | A reply to a job alert explains how to start a separate task. A cost-alert reply is for the agent investigating the cost, not a new agent. |
| CO-11 | Type in the same draft on two devices a day apart by their clocks. Both versions remain available; sending one does not consume the other. |
| L28, W-12 | A failed refresh stays visible on a long list. A fresh merge or close invalidates earlier repository status; a late old read cannot put it back. |
| AP-14, AP-18 | The owner can follow the [writer links](pictures/current/approval-writer.png) from an approval. Open the [finished step](pictures/current/approval-history.png) to read the exact decision and time. A queued message does not take credit for a call already waiting. |
| PD-25 | Tap a timestamp or watch label for the full detail. Slide over the Usage chart to inspect a day without selecting it. Long status text wraps in More, not the list. |
| TR-22 | In a turn with two calls, only the one whose visible text was cut offers “Show all of it”. Tapping “Show less” returns to the shorter view. |
| ST13, ST21 | Settings counts the same agent rows as the list. Changing access or removing a project shows the total affected, including children and archived agents. “Show them” lists the first ten and counts the rest. Removal leaves their current grants alone. |
| S-20, S-23 | A refused sign-in offers “Sign in again”. Only temporary failures offer “Try again”. The deployment owner’s row offers neither Disable nor a role change. Other administrators see a warning before demoting themselves. |
| INS-13 | A runner has local files, not a cloud sandbox. The tool list and file receipts say which machine is involved. The sandbox’s route and scheduled scripts aren’t offered on runners. |
| PI-16, PI-29 | Pi shows the letter or, for an ID alone, links to the chat instead of offering Approve. Cards have separate deadlines and pending states, even for identical requests. Ending a watch or schedule offers five seconds to undo it. |
| S-22, ST22 | Members see active names. Only admins get directory emails and disabled accounts. A shared conversation alone does not expose its owner’s project ID or name. |

The separate additional finding **H-29** is fixed too: a late manual compaction failure leaves a receipt that survives restart. It is outside the 149.

## Partly fixed · 1

| ID | Remaining limit |
| --- | --- |
| PD-16 | Thinking and Usage switches and portal Copy address have larger touch areas. The list does not move. A diff line responds across its width and the chart can be scrubbed, but each 19.5 px line or roughly 4 px day at 90 days still cannot offer its own 44 px target at this density. Counted as **left**, not fixed. |

## Kept on purpose for now · 125

These are continuing limits or product choices, not repairs. A report can remain reproducible even though it is not on the immediate work list.

| IDs | Why |
| --- | --- |
| G-3, S12 | A full push accepted by a signed-in device normally suppresses Slack. Keep one successful route rather than interrupt twice. Acceptance is not a read receipt. |
| SH-1, SH-2 | Keep approvals and notifications with the owner. Private read positions are not interchangeable. Revisit individual unread marks if shared writing becomes common. |
| AP-7, AP-8 | Pending requests need to remain findable; stacking more cards over the open phone chat would obscure the thing being read. Revisit with real many-card examples. |
| AP-19, CLI-13, W-27 | The button, shell command and tool name serve different audiences. Renaming working commands breaks scripts and does not resolve a delivery problem. |
| AR-4, AR-8, AR-9, AR-14 | Keep intentional archive as read, split live and archived trees, and retain history. Restoring an ancestor can revive unrelated work. The sensible destination depends on the open panes. |
| CLI-7, CLI-10, CLI-14, CLI-15, CLI-20, CLI-21 | Queue position is not delivery mode and script output is not a read. Keep exact IDs, diagnostic paths and explicit tree Stop. A stable output API and short IDs are separate compatibility projects. |
| CO-3, CO-4, CO-6, CO-7, CO-9, CO-10, CO-13, PD-8 | Chips can be deleted, file lookup needs a live machine, keyboard and comment conventions differ, and plain text preserves literal paths. Selection quoting and draft indicators need editor work. A removed attachment can still belong to another message. |
| G-7, G-9, G-10, G-11, G-12, G-25 | Do not equate an open tab with having read, reveal private content after expiry, or make every uncertain guess interrupt. Cross-device recall needs a delivery mechanism; Slack thread replies are not browser alerts. |
| G-15, G-16, G-17, G-18, G-19, G-20, G-27, TR-28 | Name matches and message hits lead to different places. Live indexing, stepping through full history and a visited list are new search features. Keep focus inside an open dialog. |
| G-23, H-28, L20 | A family count, other agents with news and the strongest mark in a group are different summaries. A new global badge would have to pick one. |
| H-21, H-23, SH-4, MC-3, MC-11 | Avoid repeating metadata, pin receipts and new icons across chat. Details, the menu and the list already carry much of it. No project on list rows was a deliberate choice. |
| INS-10, INS-16 | Failed alerts are reported to the agent. Another notification has the same delivery problem. A replaced sandbox cannot reliably identify all writes lost since its backup. |
| L14, L18, L30, TR-21 | Pin belongs to the individual. Reports can wake parents. A historical tool call, current agent and family summary have different lifetimes, and there may be no live ID to open. |
| MC-2, NS-2, NS-9 | Controls already reflect supported model settings. Immediate sends have an arrow. Hiding suggestions while typing preserves room and the draft. |
| PD-17, PD-19, PD-24, PD-26, PD-28 | Keep space for chat, let horizontally scrolled content handle its own gestures and preserve the tap paths. Extra gesture hints and installed-app controls need evidence they pay for the extra UI. |
| PI-05, PI-06, PI-09, PI-11, PI-15, PI-27, PI-28 | Pi owns visibility, inbox, pending bubbles, native controls, available models and location selection. Opening is not proof of reading. A second inbox or broader access does not supply the missing host events. |
| PI-07, PI-08, PI-10, PI-12, PI-13, PI-17, PI-18, PI-22, PI-24, PI-26 | Session identity, archive, pins, files and navigation are Pi integration work. Faster adoption risks duplicates; names and pins have independent meanings. Multi-installation routing and rich renderers deserve their own projects. |
| PI-20, PI-21, PI-25 | The archive check is throttled, other clients import the shared modules, and Stop is intentionally run-wide. Other writers’ withdrawn messages are now retained in the conversation. |
| S4, S7, S17, S21 | Respect the addressed Slack thread. Mirroring future wakes can disclose unrelated work; answering unlinked people or showing private bindings can expose account membership. Ordinary channel messages require different subscriptions. |
| S8, S20, S22 | Preserve the documented stop command, avoid one acknowledgement per turn, and keep linking in the CLI. Minor status wording can wait. |
| SE-9, SE-11, SE-14, SE-15 | The queue cannot predict a step’s end. Edited content needs a new key. Reconnection is not delivery and aborting a request cannot recall accepted work. |
| SH-9, SH-10, W-11 | A project move already names destination access. Some shared information is intentionally private; the remaining discovery and author-label issues do not justify exposing owner controls. |
| ST9, ST17, ST18, ST19 | Empty projects are in the picker. Names have a manual override, the wide root is useful for starting work, and more setup options would duplicate a technical CLI workflow. |
| S-12, S-25, S-26, S-28 | A selected day can fall outside the new range. Keep Usage a snapshot; allocation history and live billing need better source data. Additional administration screens are separate features. |
| S-13, S-14, S-16, S-17 | One scrolling Settings page now keeps sections mounted. Leaving the page or folding an edit can still lose it. Persisting sensitive fields, keeping sign-in tabs alive or adding a receipt to every edit would introduce other problems. |
| TR-7, TR-8, TR-14, TR-18, TR-19, TR-23, TR-24, TR-27 | Keep the answer anchor, visible evidence, literal human text and bounded history pages. New folding rules could hide work, move interactive content or load a very large turn. Rich Markdown is separate from sandboxed HTML. |
| W-4, W-15 | Scheduled now shows the latest receipt per job. A complete event ledger is separate. Ending future runs should not retract news already delivered. |
| W-16, W-17, W-23, W-24, W-25, W-26 | The remote computer needs space and keyboard focus. A visit may wake it. Pointer ownership, full touch emulation, always-visible costs and a portal browser are larger remote-desktop features. |
