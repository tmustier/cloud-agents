# The 149 left on 28 December

These are recommendations, not changes to the [review verdicts](bug-triage.md). Some reports contain several requests: the grouping follows the part still worth acting on. The [original steps](raw/) and [evidence by ID](verdicts/) give the detail. `S4` is Slack; `S-4` is Settings. Two subsequent releases have already changed how Scheduled and Settings work.

## Fix next · 22

| IDs | What I would change, and how to tell it worked |
| --- | --- |
| AP-15, G-8 | Retry a failed first approval alert while the same call is pending. A decision, Stop or expiry ends retries. This is recovery, not extra reminders after a successful delivery. |
| G-24, INS-11 | Follow the particular question and recipient. A child answering a direct request from the owner can need the owner; a routine report to its parent cannot. An alert about A must not silence a later question about B. |
| INS-22 | Keep a progress sentence out of the final-answer slot when the last step failed or produced no text. Test the list, notifications and CLI together. |
| AP-14, AP-18 | In the existing approval record distinguish who requested work from who decided, with time and a link to the call. Preserve mixed or unknown authors rather than blaming the most recent writer. |
| S10 | Keep the private Slack message reference per posted card. Close the copies on decision, withdrawal and expiry. A stale press is already harmless but the card can still look live. |
| S18 | A reply to a cost or job alert can accidentally start a paid, unrelated agent. Identify those alert threads and explain how to start a task explicitly. |
| CO-11 | Test simultaneous edits on devices with skewed clocks. Detect competing revisions and keep a recoverable copy rather than silently losing the newer draft. |
| L28, W-12 | A failed refresh must still be apparent after scrolling. Invalidate stale repository status when newer webhook news contradicts it. Test disconnection and out-of-order arrivals. |
| PD-16, PD-25 | Measure actual hit areas and test the critical secondary text on touch. Expand missed targets without spreading out the list; make necessary hover-only information reachable. |
| TR-22 | Offer “Show all” only for the call with omitted content. Test a turn with two calls, only one clipped. |
| ST13, ST21 | Name the agents affected by project removal, distinguish active families from total agents and explain that existing grants survive. Avoid promising Undo. |
| S-20, S-23 | Give an actionable, safe connection failure reason when known. Stop offering Disable on the protected deployment owner, rather than waiting for the server to refuse it. |
| INS-13 | Use the actual execution location in the remaining runner descriptions and receipts. A runner is not the cloud sandbox. |
| PI-16, PI-29 | Give concurrent Pi approval cards independent busy states and show deadlines. Give watch and schedule removal the same chance to undo as the page. |

## Leave as they are for now · 121

| IDs | Why |
| --- | --- |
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

## Only Thomas can settle the trade-off · 6

| IDs | Choice | Recommendation |
| --- | --- | --- |
| G-3, S12 | If push accepts an important alert but nobody opens it, should Slack also interrupt? | Keep one successful route unless missed requests justify an additional private Slack alert. Push acceptance is not a read receipt. |
| SH-1, SH-2 | Who should be told when a shared writer, rather than the owner, asks for work? | Give each writer a personal unread mark for their answer. Keep approvals with the owner. Do not copy the owner’s private read state to members. |
| S-22, ST22 | Should workspace membership expose emails and disabled accounts, and should sharing an agent expose the owner’s project name? | Minimise disclosure: member names for collaboration, directory details for admins, project metadata only with project access. These are distinct permissions, not just hidden labels. |

The separate new finding **H-29** is not part of the 149. I would also fix it: if manual compaction fails after its start was acknowledged, leave a durable failure result.
